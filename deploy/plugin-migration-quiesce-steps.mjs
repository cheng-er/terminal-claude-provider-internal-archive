import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {desiredProvider, encode, noLinks, stopBudgetMs, visitTree, withRegistryLock} from './engine.mjs';
import {fail, sha} from './platform.mjs';
import {migrationReviewHash} from './plugin-migration.mjs';
import {createLegacyFreezeStep} from './plugin-migration-steps.mjs';
import {
  casWrite, loadObject, maintenanceMarkerFile, MAINTENANCE_MARKER_KIND,
  readOrdinary, requireDaemon, reviewedInputs, storeObject
} from './plugin-migration-data.mjs';

const digest=bytes=>bytes===null?null:sha(bytes);
const success=()=>({ok:true,code:null});
const done=()=>({ok:true,journal:{}});
const plan=(summary,restore)=>({ok:true,summary,digest:migrationReviewHash(summary),restore});
const runtimeFile=spec=>path.join(spec.registry,'terminal-chat-runtime.json');
const providerDrift='PROVIDER_OVERRIDE_DRIFT', snapshotDrift='MAINTENANCE_SNAPSHOT_DRIFT';
const writersAlive='MIGRATION_WRITERS_ALIVE', lockMismatch='COORDINATOR_LOCK_MISMATCH';
const requestDrift='COORDINATOR_STOP_REQUEST_DRIFT';
const stepCodes=new Set([writersAlive,lockMismatch,snapshotDrift,providerDrift,requestDrift,'PROCESS_IDENTITY_CHANGED',
  'COORDINATOR_STOP_TIMEOUT','REGISTRY_ACTIVE_OR_UNSAFE','MAINTENANCE_DATA_BLOCKING','MIGRATION_LEGACY_HISTORY_MISSING',
  'MIGRATION_REVIEWED_INPUTS_MISSING','BACKUP_CORRUPT','BOM_FORBIDDEN','LINK_FORBIDDEN','NON_REGULAR_FILE',
  'WINDOWS_BOUNDARY_FAILED','PROCESS_IDENTITY_INCOMPLETE','STOP_TIMEOUT_INVALID']);

function json(file,code){
  try{return JSON.parse(readOrdinary(file));}
  catch(error){if(error instanceof SyntaxError)fail(code);throw error;}
}

async function inventory(spec,deps){
  const config=json(spec.config,providerDrift);
  if(!config||typeof config!=='object'||Array.isArray(config))fail(providerDrift);
  const plugin=config?.plugins?.['terminal-claude-provider']?.path;
  const roots=[spec.install];
  if(typeof plugin==='string'&&path.isAbsolute(plugin)){
    const rel=path.relative(path.join(spec.home,'plugins'),plugin);
    if(rel&&rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel)&&path.relative(plugin,spec.install)!=='')roots.push(plugin);
  }
  const kinds=['bridge','claude','unexpected','desktop','coordinator'];
  const distinct=Object.fromEntries(kinds.map(k=>[k,new Map()]));
  for(const install of roots){
    const observed=await deps.inventory({...spec,install});
    for(const kind of kinds)for(const row of observed[kind]){
      const previous=distinct[kind].get(row.pid);
      if(previous&&!equal(row,previous))fail('PROCESS_IDENTITY_CHANGED');
      distinct[kind].set(row.pid,row);
    }
  }
  const counts=Object.fromEntries(kinds.map(k=>[k,distinct[k].size]));
  if(kinds.some(k=>k!=='coordinator'&&counts[k])||counts.coordinator>1)fail(writersAlive);
  const [row]=distinct.coordinator.values();
  let coordinator=null;
  if(row){
    const commandSha256=row.commandSha256??(row.command&&sha(row.command));
    if(!Number.isSafeInteger(row.pid)||row.pid<=0||!row.createdAt||!/^[0-9a-f]{64}$/.test(commandSha256))fail('PROCESS_IDENTITY_CHANGED');
    coordinator={pid:row.pid,createdAt:row.createdAt,commandSha256};
  }
  return {counts,coordinator};
}

function writersStep(spec,deps){
  const lock=path.join(spec.registry,'coordinator.lock'),request=path.join(spec.registry,'stop-request.json');
  function checkedLock(identity){
    const lease=json(lock,lockMismatch);
    if(!identity||lease?.pid!==identity.pid||typeof lease.token!=='string'||!lease.token)fail(lockMismatch);
    return lease.token;
  }
  return {
    async plan(){
      const {counts,coordinator}=await inventory(spec,deps);
      if(!coordinator&&readOrdinary(lock)!==null)fail(lockMismatch);
      const before=readOrdinary(request);
      const token=coordinator&&checkedLock(coordinator);
      return plan({counts,coordinator:coordinator&&{...coordinator,lockTokenSha256:sha(token)},
        requestSha256:token?sha(encode({token})):null},{stopRequest:{existed:before!==null,sha256:digest(before)}});
    },
    async apply({summary,restore}){
      const reviewed=summary.coordinator;
      const current=async()=>{
        const {coordinator}=await inventory(spec,deps);
        if(coordinator&&(!reviewed||coordinator.pid!==reviewed.pid||coordinator.createdAt!==reviewed.createdAt||
          coordinator.commandSha256!==reviewed.commandSha256))fail('PROCESS_IDENTITY_CHANGED');
        return coordinator;
      };
      let owner=await current();
      if(!owner&&readOrdinary(lock)===null)return done();
      if(!reviewed)fail(lockMismatch);
      if(owner){
        const token=checkedLock(owner);
        if(sha(token)!==reviewed.lockTokenSha256)fail(lockMismatch);
        const bytes=encode({token}),before=readOrdinary(request);
        if(digest(before)!==summary.requestSha256){
          if(digest(before)!==restore.stopRequest.sha256)fail(requestDrift);
          if(before!==null)storeObject(spec,before);
        }
        casWrite(request,bytes,{before:restore.stopRequest.sha256,after:summary.requestSha256,code:requestDrift});
      }
      const end=deps.now()+stopBudgetMs(spec);
      while(deps.now()<end){
        owner=await current();
        if(!owner&&readOrdinary(lock)===null)return done();
        if(owner&&readOrdinary(lock)!==null&&sha(checkedLock(owner))!==reviewed.lockTokenSha256)fail(lockMismatch);
        await deps.sleep(Math.min(500,end-deps.now()));
      }
      fail('COORDINATOR_STOP_TIMEOUT');
    },
    async verify(){
      const {coordinator}=await inventory(spec,deps);
      if(coordinator||readOrdinary(lock)!==null)fail(writersAlive);
      return success();
    },
    async rollback(journal,{summary,restore}){
      const current=digest(readOrdinary(request)),original=restore.stopRequest.sha256;
      if(!summary.coordinator||current===original)return success();
      if(current!==summary.requestSha256)fail(requestDrift);
      casWrite(request,original===null?null:loadObject(spec,original),{before:current,after:original,code:requestDrift});
      return success();
    }
  };
}

function collect(spec){
  const files=new Map(), roots={};
  for(const [prefix,root] of [['registry',spec.registry],['agents',path.join(spec.home,'agents')],
    ['plugin-settings/terminal-claude-provider',path.join(spec.home,'plugin-settings','terminal-claude-provider')]]){
    noLinks(root);
    roots[prefix]=fs.existsSync(root);
    if(roots[prefix])visitTree(root,(file,name)=>{
      if(prefix==='registry'&&['stop-request.json','coordinator.lock'].includes(name))return;
      files.set(prefix+'/'+name,fs.readFileSync(file));
    });
  }
  const config=readOrdinary(spec.config);
  if(!config||!files.has('registry/terminal-chat-runtime.json'))fail(snapshotDrift);
  files.set('config.json',config);
  return {files,roots,hashes:Object.fromEntries(Array.from(files,([name,bytes])=>[name,sha(bytes)]))};
}

function snapshotStep(spec,deps){
  const marker=maintenanceMarkerFile(spec),manifest=path.join(spec.evidence,'migration-snapshot.json');
  const migrating=spec.operation==='migrate-plugin';
  const freeze=()=>createLegacyFreezeStep(spec.legacyHistory);
  const markerBytes=startedAt=>encode({v:1,kind:MAINTENANCE_MARKER_KIND,home:spec.home,operation:spec.operation,evidence:spec.evidence,registry:spec.registry,startedAt});
  function checkObjects({summary}){
    const bytes=readOrdinary(manifest);
    if(digest(bytes)!==summary.manifestSha256||!equal(JSON.parse(bytes),summary.files))fail(snapshotDrift);
    for(const hash of new Set(Object.values(summary.files)))loadObject(spec,hash);
  }
  return {
    async plan(){
      if((await inventory(spec,deps)).coordinator||readOrdinary(path.join(spec.registry,'coordinator.lock'))!==null)fail(writersAlive);
      const {active,safe}=await deps.registryGate(spec);
      const idle=Array.isArray(active)?active.length===0:active===false||active===0;
      if(!idle||safe!==true)fail('REGISTRY_ACTIVE_OR_UNSAFE');
      if((await deps.classify(spec)).blocking!==false)fail('MAINTENANCE_DATA_BLOCKING');
      let legacyFreeze=null;
      if(migrating){
        if(!['sourceRoot','archiveParent','sourceDigest'].every(k=>spec.legacyHistory?.[k]))fail('MIGRATION_LEGACY_HISTORY_MISSING');
        legacyFreeze=await freeze().plan();
        if(!legacyFreeze.ok)return legacyFreeze;
      }
      return withRegistryLock(spec,async owner=>{
        const {hashes,roots}=collect(spec),before=readOrdinary(marker),startedAt=deps.now();
        if(!await owner())fail(snapshotDrift);
        return plan({files:hashes,roots,manifestSha256:sha(encode(hashes)),markerSha256:sha(markerBytes(startedAt)),startedAt},
          {marker:{existed:before!==null,base64:before?.toString('base64')??null},legacyFreeze});
      });
    },
    async apply({summary,restore}){
      await withRegistryLock(spec,async owner=>{
        const {hashes,roots,files}=collect(spec);
        if(!equal(summary.files,hashes)||!equal(summary.roots,roots))fail(snapshotDrift);
        const before=restore.marker.existed?sha(Buffer.from(restore.marker.base64,'base64')):null;
        if(![before,summary.markerSha256].includes(digest(readOrdinary(marker)))||
          ![null,summary.manifestSha256].includes(digest(readOrdinary(manifest))))fail(snapshotDrift);
        if(!await owner())fail(snapshotDrift);
        for(const bytes of files.values())storeObject(spec,bytes);
        if(!await owner())fail(snapshotDrift);
        casWrite(manifest,encode(summary.files),{before:null,after:summary.manifestSha256,code:snapshotDrift});
        casWrite(marker,markerBytes(summary.startedAt),{before,after:summary.markerSha256,code:snapshotDrift});
      });
      if(migrating)return freeze().apply(restore.legacyFreeze);
      return done();
    },
    async verify(p){
      checkObjects(p);
      if(digest(readOrdinary(marker))!==p.summary.markerSha256)fail(snapshotDrift);
      return migrating?freeze().verify(p.restore.legacyFreeze):success();
    },
    async final(p){
      checkObjects(p);
      if(!equal(json(marker,snapshotDrift),JSON.parse(markerBytes(p.summary.startedAt))))fail(snapshotDrift);
      return success();
    },
    async rollback(journal,p){
      if(migrating){
        const kept=await freeze().rollback(journal,p.restore.legacyFreeze);
        if(!kept.ok)return kept;
        return {ok:true,code:'MAINTENANCE_SNAPSHOT_KEPT',legacyFreeze:kept};
      }
      return {ok:true,code:'MAINTENANCE_SNAPSHOT_KEPT'};
    }
  };
}

function removeProvider(bytes){
  const source=bytes.toString('utf8');
  if(!Buffer.from(source).equals(bytes))fail(providerDrift);
  const tokens=Array.from(source.matchAll(/"(?:\\[\s\S]|[^"\\])*"|[{}[\],:]|[^\s{}[\],:"]+/g),m=>({text:m[0],start:m.index,end:m.index+m[0].length}));
  function valueEnd(i){
    if(!['{','['].includes(tokens[i].text))return i+1;
    let depth=1;
    while(depth){
      const token=tokens[++i].text;
      if(token==='{'||token==='[')depth++;
      if(token==='}'||token===']')depth--;
    }
    return i+1;
  }
  let object=0;
  for(const key of ['agents','providers','terminal-claude']){
    if(tokens[object].text!=='{')fail(providerDrift);
    let found=null;
    for(let i=object+1;tokens[i].text!=='}';){
      const end=valueEnd(i+2),next=tokens[end].text===',';
      if(JSON.parse(tokens[i].text)===key){
        if(found)fail(providerDrift);
        const start=i===object+1?tokens[i].start:tokens[i-1].start;
        const stop=i===object+1&&next?tokens[end+1].start:tokens[end-1].end;
        found={start,stop,value:i+2};
      }
      i=end+(next?1:0);
    }
    if(!found)fail(providerDrift);
    if(key==='terminal-claude')return Buffer.from(source.slice(0,found.start)+source.slice(found.stop));
    object=found.value;
  }
}

function providerStep(spec){
  function providers(bytes){
    try{
      const value=JSON.parse(bytes)?.agents?.providers;
      if(value&&typeof value==='object'&&!Array.isArray(value))return value;
    }catch(error){if(!(error instanceof SyntaxError))throw error;}
    fail(providerDrift);
  }
  return {
    async plan(){
      const bytes=readOrdinary(spec.config),all=providers(bytes);
      if(migrationReviewHash(all)!==reviewedInputs(spec).providers||
        !equal(all['terminal-claude'],desiredProvider(spec,json(runtimeFile(spec),providerDrift))))fail(providerDrift);
      const target=removeProvider(bytes);
      delete all['terminal-claude'];
      if(!equal(providers(target),all))fail(providerDrift);
      return plan({after:sha(target),remaining:migrationReviewHash(all)},{configBeforeSha256:sha(bytes)});
    },
    async apply({summary,restore}){
      const bytes=readOrdinary(spec.config),current=digest(bytes);
      if(current===summary.after){loadObject(spec,restore.configBeforeSha256);return done();}
      if(current!==restore.configBeforeSha256)fail(providerDrift);
      const target=removeProvider(bytes);
      if(sha(target)!==summary.after)fail(providerDrift);
      storeObject(spec,bytes);
      casWrite(spec.config,target,{before:current,after:summary.after,code:providerDrift});
      return done();
    },
    async verify({summary,restore}){
      const bytes=readOrdinary(spec.config);
      if(digest(bytes)!==summary.after)fail(providerDrift);
      const rest=providers(bytes);
      if(Object.hasOwn(rest,'terminal-claude')||migrationReviewHash(rest)!==summary.remaining)fail(providerDrift);
      loadObject(spec,restore.configBeforeSha256);
      return success();
    },
    async rollback(journal,{summary,restore}){
      const current=digest(readOrdinary(spec.config)),original=restore.configBeforeSha256;
      if(current===original)return success();
      if(current!==summary.after)fail(providerDrift);
      casWrite(spec.config,loadObject(spec,original),{before:summary.after,after:original,code:providerDrift});
      return success();
    }
  };
}

export function quiesceStepFactory(name,{spec,deps}){
  let methods;
  if(name==='verify-writers-exited')methods=writersStep(spec,deps);
  else if(name==='snapshot-and-mark-maintenance')methods=snapshotStep(spec,deps);
  else if(name==='clear-provider-override'&&spec.operation==='migrate-plugin')methods=providerStep(spec);
  else return null;
  const step={name};
  for(const [method,run] of Object.entries(methods)){
    const invoke=async(...args)=>{
      try{
        const keepsSnapshot=method==='rollback'&&name==='snapshot-and-mark-maintenance';
        if(method!=='final'&&!keepsSnapshot)await requireDaemon(deps,'stopped');
        return await run(...args);
      }catch(error){
        if(error?.message==='MIGRATION_DAEMON_STATE'&&['MIGRATION_DAEMON_RUNNING','MIGRATION_DAEMON_NOT_RUNNING'].includes(error.pause)){
          if(method==='rollback'&&name==='clear-provider-override')return {ok:false,code:'ROLLBACK_DAEMON_RUNNING'};
          throw error;
        }
        if(stepCodes.has(error?.code)&&error.errno===undefined&&!error.syscall)return {ok:false,code:error.code};
        return {ok:false,code:'MIGRATION_DATA_IO_ERROR',detail:typeof error?.code==='string'?error.code:null};
      }
    };
    step[method]=method==='rollback'?function rollback(journal,planResult){return invoke(journal,planResult);}:invoke;
  }
  return step;
}
