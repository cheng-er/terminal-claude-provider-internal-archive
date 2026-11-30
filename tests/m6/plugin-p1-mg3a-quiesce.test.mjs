import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import test, {before, beforeEach, after} from 'node:test';
import {copyTree, fixture, options, reviewedHostOptions} from '../../deploy/test-support.mjs';
import * as engine from '../../deploy/engine.mjs';
import {migrationApply, migrationPreview, migrationReviewHash} from '../../deploy/plugin-migration.mjs';
import {cliStepFactory} from '../../deploy/plugin-migration-cli-steps.mjs';
import {sha} from '../../deploy/platform.mjs';
import {createLogger,processLogFile} from '../../stage/terminal-chat/logging.mjs';
import {gitInstallPath, withoutOwnedGlobalHooks} from './plugin-p1-mg3c-world.mjs';

const data = () => import('../../deploy/plugin-migration-data.mjs');
const factory = () => import('../../deploy/plugin-migration-quiesce-steps.mjs');
const writers = 'verify-writers-exited', snapshot = 'snapshot-and-mark-maintenance', clear = 'clear-provider-override';
const secret = 'MG3a-test-secret', id = 'terminal-claude-provider';
let spec, deps, cleanup, original, initial, state, token, clock, rows, lock, stop, marker, manifest, tx, readonlyCalls;
const read = file => JSON.parse(fs.readFileSync(file));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const roots = () => [...new Set([spec.registry,spec.home,spec.state,spec.stateRoot,spec.backup,spec.evidence])];
const hashes = () => roots().map(root => fs.existsSync(root) ? engine.tree(root) : null);
const blank = () => ({bridge:[],claude:[],desktop:[],unexpected:[],coordinator:[]});
const step = async name => (await factory()).quiesceStepFactory(name,{spec,deps});
const round = x => JSON.parse(JSON.stringify(x));
const rejectCode = async (fn, code) => {
  const result = await fn().catch(err => ({ok:false,code:err.code}));
  assert.deepEqual([result.ok,result.code],[false,code]);
};
before(async () => {
  spec = fixture({after:fn=>{cleanup=fn;}});
  const logFile=processLogFile(spec.registry,'coordinator'),log=createLogger(logFile);
  log('idle-exit',{idleMs:30000});
  await log.flush();
  assert.equal(read(logFile).event,'idle-exit');
  const config = read(spec.config);
  config.agents.providers.other = {env:{apiToken:secret}};
  write(spec.config,config);
  await copyTree(spec.source,spec.install);
  const preflight=await engine.preflight(spec,options);
  assert.equal(preflight.ok,true,JSON.stringify(preflight.blockers));
  const preview = await engine.preview(spec,options);
  assert.equal((await engine.apply(spec,{...options,reviewHash:preview.reviewHash})).ok,true);
  withoutOwnedGlobalHooks(spec);
  original = fs.readFileSync(spec.config);
  initial = fs.mkdtempSync(path.join(spec.rehearsalRoot,'seed-'));
  Object.assign(spec,{operation:'migrate-plugin',stateRoot:spec.state,protectedPaths:[spec.registry],commit:'a'.repeat(40),remote:'https://example.org/plugin.git',pluginPath:'stage/terminal-chat',liveDirectoryPlugin:path.join(spec.install,'provider')});
  spec.evidence = path.join(spec.rehearsalRoot,'migration');
  spec.backup = path.join(spec.rehearsalRoot,'objects-backup');
  fs.mkdirSync(spec.evidence);
  spec.rollbackArtifact = {path:path.join(spec.evidence,'rollback.bin'),sha256:sha('backup')};
  fs.writeFileSync(spec.rollbackArtifact.path,'backup');
  for(const root of roots()) if(fs.existsSync(root)) fs.cpSync(root,path.join(initial,path.basename(root)),{recursive:true});
  lock=path.join(spec.registry,'coordinator.lock');stop=path.join(spec.registry,'stop-request.json');
  marker=path.join(spec.stateRoot,'terminal-chat-maintenance.json');
  manifest=path.join(spec.evidence,'migration-snapshot.json');
  tx=path.join(spec.evidence,'migration-transaction.json');
});
after(()=>cleanup?.());
beforeEach(() => {
  for(const root of roots()){
    assert.equal(path.dirname(root),spec.rehearsalRoot);
    fs.rmSync(root,{recursive:true,force:true});
    const seed=path.join(initial,path.basename(root));
    if(fs.existsSync(seed))fs.cpSync(seed,root,{recursive:true});
  }
  const sourceRoot=path.join(spec.state,'history'),archiveParent=path.join(spec.state,'archives');
  fs.mkdirSync(sourceRoot);fs.mkdirSync(archiveParent);
  const source=JSON.stringify({v:1,entries:[]});fs.writeFileSync(path.join(sourceRoot,'manifest.json'),source);
  spec.legacyHistory={sourceRoot,archiveParent,sourceDigest:sha(source)};
  spec.operation='migrate-plugin';
  clock=150000;rows=blank();token=randomUUID();readonlyCalls=0;
  state={running:false,pid:43000,createdAt:'2026-11-21T00:00:00.000Z',seq:0,row:{id,path:spec.liveDirectoryPlugin,enabled:true,status:'running',installation:{identity:{kind:'directory',path:spec.liveDirectoryPlugin}}}};
  deps={reviewedHostOptions:reviewedHostOptions(spec),now:()=>clock,sleep:async ms=>{clock+=ms;},inventory:()=>rows,registryGate:()=>({active:[],safe:true}),classify:()=>({items:[],counts:{},blocking:false}),
    processIdentity:pid=>state.running&&pid===state.pid?{pid:state.pid,createdAt:state.createdAt,commandSha256:sha('paseo')}:null,
    pluginRevision:list=>({found:!!list.length,enabled:list[0]?.enabled??null,kind:list[0]?.installation.identity.kind??null,currentRevision:list[0]?.installation.currentRevision??null,status:list[0]?.status??null}),
    pluginCli:{daemonStatus:()=>({localDaemon:state.running?'running':'stopped',...(state.running?{pid:state.pid}:{})}),list:()=>state.row?[state.row]:[],
      configGet:key=>({path:key,set:true,value:read(spec.config).agents.providers}),
      daemonStart:()=>{readonlyCalls++;state.running=true;state.seq+=1;state.pid=43000+state.seq;state.createdAt='2026-11-21T00:00:'+String(state.seq).padStart(2,'0')+'.000Z';},daemonStop:()=>{readonlyCalls++;state.running=false;},
      disable:()=>{readonlyCalls++;state.row.enabled=false;},remove:()=>{readonlyCalls++;state.row=null;},
      install:({ref})=>{readonlyCalls++;state.row={id,path:gitInstallPath(spec,'u1'),enabled:false,status:'disabled',installation:{identity:{kind:'git'},currentRevision:ref}};}}};
});
async function coordinator(){
  const pid=31001;
  rows.coordinator=[{pid,createdAt:new Date(clock).toISOString(),command:'node coordinator.mjs'}];
  const lease=await fs.promises.open(lock,'wx');
  try{await lease.writeFile(JSON.stringify({pid,token,startedAt:new Date(clock).toISOString()}));}
  finally{await lease.close();}
}
async function review(){
  const inputs={providers:migrationReviewHash(read(spec.config).agents.providers)};
  const reviewHash=migrationReviewHash(inputs);
  write(path.join(spec.evidence,'migration-preview.json'),{inputs,reviewHash});write(tx,{reviewHash});
}
test('shared helpers reject unsafe inputs and guard CAS and backup bytes',async()=>{
  const d=await data(), file=path.join(spec.state,'cas-file'), b=Buffer.from('one'), h=sha(b);
  assert.equal(d.readOrdinary(file),null);
  assert.equal(d.casWrite(file,b,{before:null,after:h,code:'DRIFT'}),'written');
  assert.equal(d.casWrite(file,b,{before:null,after:h,code:'DRIFT'}),'already');
  assert.throws(()=>d.casWrite(file,null,{before:sha('two'),after:null,code:'DRIFT'}),{code:'DRIFT'});
  assert.deepEqual(fs.readFileSync(file),b);
  const link=file+'.link';fs.linkSync(file,link);assert.throws(()=>d.readOrdinary(file));fs.unlinkSync(link);
  fs.writeFileSync(file,'\ufeffone');assert.throws(()=>d.readOrdinary(file));
  assert.equal(d.storeObject(spec,b),h);assert.deepEqual(d.loadObject(spec,h),b);
  const object=path.join(spec.backup,'objects',h+'.bin');fs.writeFileSync(object,'tampered');
  assert.throws(()=>d.storeObject(spec,b),{code:'BACKUP_CORRUPT'});assert.throws(()=>d.loadObject(spec,h),{code:'BACKUP_CORRUPT'});
  assert.equal(fs.readFileSync(object,'utf8'),'tampered');
  await review();assert.equal(d.reviewedInputs(spec).providers,migrationReviewHash(read(spec.config).agents.providers));
  write(tx,{reviewHash:sha('bad')});assert.throws(()=>d.reviewedInputs(spec),{code:'MIGRATION_REVIEWED_INPUTS_MISSING'});
  await assert.rejects(d.requireDaemon(deps,'running'),e=>!('code' in e)&&e.pause==='MIGRATION_DAEMON_NOT_RUNNING');
  assert.equal(d.maintenanceMarkerFile(spec),marker);assert.equal(d.MAINTENANCE_MARKER_KIND,'terminal-chat-maintenance');
  assert.equal(await step('unknown'),null);
});
test('writer inventory checks both roots and rejects every non-coordinator',async()=>{
  const config=read(spec.config),second=path.join(spec.home,'plugins','uuid');config.plugins[id].path=second;write(spec.config,config);
  const calls=[];deps.inventory=s=>{calls.push(s.install);return s.install===second?rows:blank();};
  for(const kind of ['bridge','claude','unexpected','desktop']){
    rows=blank();rows[kind]=[{pid:123}];await rejectCode(async()=>(await step(writers)).plan(),'MIGRATION_WRITERS_ALIVE');
  }
  assert.deepEqual(calls,[spec.install,second,spec.install,second,spec.install,second,spec.install,second]);
});
for(const code of ['PROCESS_IDENTITY_CHANGED','COORDINATOR_LOCK_MISMATCH','COORDINATOR_STOP_TIMEOUT']){
  test('writer guard '+code,async t=>{
    t.mock.method(process,'kill',()=>true);
    await coordinator();const s=await step(writers),p=await s.plan();
    if(code==='PROCESS_IDENTITY_CHANGED')rows.coordinator[0].createdAt+='different';
    if(code==='COORDINATOR_LOCK_MISMATCH')write(lock,{...read(lock),pid:1234});
    deps.sleep=async()=>{clock+=120001;};
    await rejectCode(()=>s.apply(p),code);
    assert.equal(fs.existsSync(stop),code==='COORDINATOR_STOP_TIMEOUT');
  });
}
test('changed stop request reports drift without touching the replacement',async()=>{
  await coordinator();
  const s=await step(writers),p=await s.plan();
  write(stop,{token:'independent-request'});
  const before=hashes();
  await rejectCode(()=>s.apply(p),'COORDINATOR_STOP_REQUEST_DRIFT');
  await rejectCode(()=>s.rollback(null,p),'COORDINATOR_STOP_REQUEST_DRIFT');
  assert.deepEqual(hashes(),before);
});
test('writer timeout leaves the live coordinator running without termination calls',async t=>{
  const holdAfterLease=`import fsSync from 'node:fs';
    import fs from 'node:fs/promises';
    import path from 'node:path';
    const openSync=fsSync.openSync,closeSync=fsSync.closeSync,readFile=fs.readFile;
    let lockFd,leased=false;
    fsSync.openSync=(file,flags,...rest)=>{
      const fd=openSync(file,flags,...rest);
      if(path.basename(String(file))==='coordinator.lock'&&flags==='wx')lockFd=fd;
      return fd;
    };
    fsSync.closeSync=fd=>{
      const result=closeSync(fd);
      if(fd===lockFd){lockFd=undefined;leased=true;}
      return result;
    };
    fs.readFile=async(...args)=>{
      if(leased){
        leased=false;
        process.on('message',message=>{if(message==='close')process.exit(0);else process.send(message);});
        process.send('ready');
        await new Promise(()=>{});
      }
      return readFile(...args);
    };`;
  const args=['--import','data:text/javascript;base64,'+Buffer.from(holdAfterLease).toString('base64'),
    path.join(spec.install,'coordinator.mjs'),'--terminal-chat-direct-mcp','--registry',spec.registry,'--url','ws://127.0.0.1:0'];
  const child=spawn(process.execPath,args,{env:{...process.env,TERMINAL_CHAT_IDLE_EXIT_MS:'60000'},stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
  const closed=once(child,'close');
  t.after(async()=>{if(child.connected)child.send('close');await closed;});
  assert.equal((await Promise.race([once(child,'message'),closed]))[0],'ready');
  const lease=read(lock);
  assert.equal(lease.pid,child.pid);
  rows.coordinator=[{pid:child.pid,createdAt:lease.startedAt,command:args.slice(2).join(' ')}];
  deps.sleep=async()=>{clock+=120001;};
  const s=await step(writers),p=await s.plan();
  const attempts=t.mock.method(process,'kill',()=>true);
  assert.deepEqual(await s.apply(p),{ok:false,code:'COORDINATOR_STOP_TIMEOUT'});
  assert.equal(attempts.mock.callCount(),0);
  assert.equal(read(lock).pid,child.pid);
  assert.equal(read(stop).token,lease.token);
  const reply=once(child,'message');
  child.send('alive');
  assert.equal((await Promise.race([reply,closed]))[0],'alive');
});

test('snapshot rollback keeps its archive while daemon runs and writers rollback pauses',async()=>{
  const s=await step(snapshot),p=await s.plan(),w=await step(writers),wp=await w.plan();
  assert.equal((await s.apply(p)).ok,true);
  const before=hashes();
  state.running=true;
  let probes=0;
  deps.pluginCli.daemonStatus=()=>{probes++;return {localDaemon:'running'};};
  const result=await s.rollback(null,p);
  assert.deepEqual([result.ok,result.code,result.legacyFreeze.code],[true,'MAINTENANCE_SNAPSHOT_KEPT','LEGACY_FREEZE_KEPT']);
  assert.equal(probes,0);
  assert.deepEqual(hashes(),before);
  await assert.rejects(w.rollback(null,wp),e=>!('code' in e)&&e.pause==='MIGRATION_DAEMON_RUNNING');
  assert.equal(probes,1);
});
for(const code of ['REGISTRY_ACTIVE_OR_UNSAFE','MAINTENANCE_DATA_BLOCKING','MIGRATION_LEGACY_HISTORY_MISSING']){
  test('snapshot guard '+code,async()=>{
    if(code==='REGISTRY_ACTIVE_OR_UNSAFE')deps.registryGate=()=>({active:['x'],safe:true});
    if(code==='MAINTENANCE_DATA_BLOCKING')deps.classify=()=>({blocking:true,items:[]});
    if(code==='MIGRATION_LEGACY_HISTORY_MISSING')delete spec.legacyHistory;
    await rejectCode(async()=>(await step(snapshot)).plan(),code);
    if(code==='REGISTRY_ACTIVE_OR_UNSAFE'){
      for(const gate of [{active:[],safe:false},{safe:true}]){
        deps.registryGate=()=>gate;
        await rejectCode(async()=>(await step(snapshot)).plan(),code);
      }
    }
    if(code==='MAINTENANCE_DATA_BLOCKING'){
      deps.classify=()=>({items:[]});
      await rejectCode(async()=>(await step(snapshot)).plan(),code);
    }
  });
}
test('snapshot drift preserves evidence and marker',async()=>{
  const s=await step(snapshot),p=await s.plan();fs.appendFileSync(spec.config,' ');
  const before=hashes();await rejectCode(()=>s.apply(p),'MAINTENANCE_SNAPSHOT_DRIFT');assert.deepEqual(hashes(),before);
});
test('snapshot verifies objects and propagates freeze failures',async()=>{
  const s=await step(snapshot),p=await s.plan();fs.appendFileSync(path.join(spec.legacyHistory.sourceRoot,'manifest.json'),' ');
  await rejectCode(()=>s.apply(p),'SOURCE_DIGEST_MISMATCH');
  assert.equal(fs.existsSync(marker),true);
  fs.writeFileSync(path.join(spec.legacyHistory.sourceRoot,'manifest.json'),JSON.stringify({v:1,entries:[]}));
  assert.notEqual((await s.apply(p)).ok,false);
  assert.equal((await s.verify(p)).ok,true);
  fs.writeFileSync(path.join(spec.backup,'objects',sha(original)+'.bin'),'bad');
  assert.equal((await s.final(p)).ok,false);
  assert.equal((await s.verify(p)).ok,false);
});
test('provider requires reviewed semantics and desired bridge',async()=>{
  await review();const s=await step(clear),config=read(spec.config);config.agents.providers.other.extra=true;
  write(spec.config,config);await rejectCode(()=>s.plan(),'PROVIDER_OVERRIDE_DRIFT');
  config.agents.providers['terminal-claude'].command=[];write(spec.config,config);await review();await rejectCode(()=>s.plan(),'PROVIDER_OVERRIDE_DRIFT');
});
test('provider preserves sibling bytes, detects drift and requires stopped rollback',async()=>{
  await review();const s=await step(clear);fs.appendFileSync(spec.config,'\t');
  const p=await s.plan(), before=fs.readFileSync(spec.config,'utf8');
  assert.ok(!JSON.stringify(p).includes(secret));assert.equal(p.restore.configBeforeSha256,sha(before));
  await s.apply(p);const after=fs.readFileSync(spec.config,'utf8');
  assert.ok(after.includes(secret));assert.ok(!after.includes('[redacted]'));
  const from=before.indexOf('"terminal-claude"'),to=before.indexOf('"other"',from);
  assert.equal(after,before.slice(0,from)+before.slice(to));
  state.running=true;await rejectCode(()=>s.rollback(null,p),'ROLLBACK_DAEMON_RUNNING');state.running=false;
  fs.appendFileSync(spec.config,' ');const changed=hashes();
  await rejectCode(()=>s.rollback(null,p),'PROVIDER_OVERRIDE_DRIFT');await rejectCode(()=>s.apply(p),'PROVIDER_OVERRIDE_DRIFT');
  assert.deepEqual(hashes(),changed);assert.equal((await s.verify(p)).ok,false);
});
for(const target of [writers,snapshot,clear])for(const cut of ['before-apply','after-effect','before-verify']){
  test(target+' '+cut,async t=>{
    if(target===writers)await coordinator();
    deps.sleep=async ms=>{clock+=ms;assert.equal(read(stop).token,token);rows=blank();fs.unlinkSync(lock);};
    state.running=true;
    const {reviewHash}=await migrationPreview(spec,deps), effects=new Set(), writes=new Map();
    const rename=fs.renameSync;
    t.mock.method(fs,'renameSync',(a,b)=>{writes.set(b,(writes.get(b)??0)+1);return rename(a,b);});
    let pause=true;
    const apply=async()=>migrationApply(spec,deps,{reviewHash,stepFactory:(name,ctx)=>{
      const make=()=>({name,plan:()=>({summary:{name},digest:migrationReviewHash({name})}),apply:()=>{effects.add(name);return {journal:{name}};},verify:()=>({ok:effects.has(name)})});
      if(name!==target)return cliStepFactory(name,ctx)??make();
      const build=module.quiesceStepFactory(name,ctx);
      const call=(method,...args)=>build[method](...args.map(round));
      return {...build,async plan(){const before=hashes(),n=readonlyCalls;const p=await build.plan();assert.deepEqual(hashes(),before);assert.equal(readonlyCalls,n);return p;},
        async apply(p){if(pause&&cut==='before-apply')throw Error('cut');const r=await call('apply',p);if(pause&&cut==='after-effect')throw Error('cut');return r;},
        async verify(p){if(pause&&cut==='before-verify')throw Error('cut');const before=hashes(),n=readonlyCalls;const r=await call('verify',p);assert.deepEqual(hashes(),before);assert.equal(readonlyCalls,n);return r;}};
    }});
    const module=await factory();
    await assert.rejects(apply(),/cut/);
    assert.equal(read(tx).status,'interrupted');pause=false;
    const observedFiles=()=>{
      const files=[spec.config,stop,manifest,marker];
      for(const root of [spec.backup,spec.legacyHistory.archiveParent]){
        if(fs.existsSync(root))files.push(...Object.keys(engine.tree(root)).map(name=>path.join(root,name)));
      }
      return files.filter(file=>fs.existsSync(file)).map(file=>{
        const {ino,mtimeNs}=fs.statSync(file,{bigint:true});
        return [file,ino,mtimeNs,sha(fs.readFileSync(file))];
      });
    };
    const published=cut==='before-apply'?null:observedFiles();
    const result=await apply();assert.equal(result.status,'applied');
    if(published)assert.deepEqual(observedFiles(),published);
    const p=round(result.steps.find(r=>r.name===target).plan);assert.equal(p.digest,migrationReviewHash(p.summary));
    assert.ok(!JSON.stringify(result).includes(secret));assert.ok(!JSON.stringify(result).includes(token));
    const s=await step(target);
    for(const file of target===writers?[stop]:target===clear?[spec.config]:[manifest,marker])assert.equal(writes.get(file),1);
    if(s.final){const before=hashes(),n=readonlyCalls;assert.equal((await s.final(p)).ok,true);assert.deepEqual(hashes(),before);assert.equal(readonlyCalls,n);}
    const r=await s.rollback(null,p);assert.equal(r.ok,true);
    if(target===snapshot){assert.equal(r.code,'MAINTENANCE_SNAPSHOT_KEPT');assert.equal(fs.existsSync(marker),true);assert.equal(fs.existsSync(path.join(spec.legacyHistory.archiveParent,'legacy-history','index.json')),true);}
    if(target===writers)assert.equal(fs.existsSync(stop),false);
    if(target===clear)assert.deepEqual(fs.readFileSync(spec.config),original);
  });
}
test('daemon pause interrupts MG2 and resumes after manual stop',async()=>{
  state.running=true;const {reviewHash}=await migrationPreview(spec,deps), effects=new Set(),module=await factory();
  let wrong=true;
  const apply=()=>migrationApply(spec,deps,{reviewHash,stepFactory:(name,ctx)=>{
    if(name===writers){if(wrong)state.running=true;return module.quiesceStepFactory(name,ctx);}
    return cliStepFactory(name,ctx)??{name,plan:()=>({summary:{name},digest:migrationReviewHash({name})}),apply:()=>{effects.add(name);return {journal:{name}};},verify:()=>({ok:effects.has(name)})};
  }});
  await assert.rejects(apply(),e=>!('code' in e)&&e.pause==='MIGRATION_DAEMON_RUNNING');
  assert.equal(read(tx).status,'interrupted');wrong=false;state.running=false;assert.equal((await apply()).status,'applied');
});
test('update snapshot has no freeze and final accepts equivalent marker bytes',async()=>{
  spec.operation='update-plugin';delete spec.legacyHistory;
  assert.equal(await step(clear),null);
  const s=await step(snapshot),p=await s.plan();
  assert.equal(p.restore.legacyFreeze,null);
  assert.equal((await s.apply(p)).ok,true);
  fs.appendFileSync(marker,'\n');
  assert.equal((await s.verify(p)).ok,false);
  assert.equal((await s.final(p)).ok,true);
});
test('injected IO errors use a fixed outer code and discard the message',async()=>{
  deps.inventory=()=>{throw Object.assign(Error(secret),{code:'EXTERNAL_TEST_CODE'});};
  const result=await (await step(writers)).plan();
  assert.deepEqual(result,{ok:false,code:'MIGRATION_DATA_IO_ERROR',detail:'EXTERNAL_TEST_CODE'});
});
test('rollback restores an earlier stop request from its backup object',async()=>{
  await coordinator();
  const old=Buffer.from(JSON.stringify({token:'previous-owner'}));
  fs.writeFileSync(stop,old);
  const s=await step(writers),p=await s.plan();
  deps.sleep=async()=>{rows=blank();fs.unlinkSync(lock);};
  assert.equal((await s.apply(p)).ok,true);
  assert.deepEqual(p.restore.stopRequest,{existed:true,sha256:sha(old)});
  assert.ok(!JSON.stringify(p).includes('previous-owner'));
  assert.equal((await (await step(writers)).rollback(null,round(p))).ok,true);
  assert.deepEqual(fs.readFileSync(stop),old);
});
test('migrationApply runs all three quiesce steps in one transaction',async()=>{
  await coordinator();
  deps.sleep=async()=>{assert.equal(read(stop).token,token);rows=blank();fs.unlinkSync(lock);};
  state.running=true;
  const {reviewHash}=await migrationPreview(spec,deps),effects=new Set(),module=await factory();
  const result=await migrationApply(spec,deps,{reviewHash,stepFactory:(name,ctx)=>
    module.quiesceStepFactory(name,ctx)??cliStepFactory(name,ctx)??{
      name,plan:()=>({summary:{name},digest:migrationReviewHash({name})}),
      apply:()=>{effects.add(name);return {journal:{name}};},verify:()=>({ok:effects.has(name)})
    }});
  assert.equal(result.status,'applied');
  const d=await data();
  assert.deepEqual(d.loadObject(spec,read(manifest)['config.json']),original);
  assert.equal(read(marker).operation,spec.operation);
  assert.equal(Object.hasOwn(read(spec.config).agents.providers,'terminal-claude'),false);
  const rollback=async name=>(await step(name)).rollback(null,round(result.steps.find(s=>s.name===name).plan));
  assert.equal((await rollback(clear)).ok,true);
  const kept=await rollback(snapshot);
  assert.deepEqual([kept.code,kept.legacyFreeze.code],['MAINTENANCE_SNAPSHOT_KEPT','LEGACY_FREEZE_KEPT']);
  assert.equal((await rollback(writers)).ok,true);
  assert.equal(fs.existsSync(stop),false);
  assert.deepEqual(fs.readFileSync(spec.config),original);
  assert.equal((await (await step(snapshot)).final(result.steps.find(s=>s.name===snapshot).plan)).ok,true);
});
