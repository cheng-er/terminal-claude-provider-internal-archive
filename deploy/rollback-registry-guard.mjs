import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {tree,validate} from './engine.mjs';
import {fail,inventory,sha} from './platform.mjs';

const digest=/^[a-f0-9]{64}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const lockName='coordinator.lock', requestName='stop-request.json';
const specHash=s=>sha(JSON.stringify(s,null,2)+'\n');
const pausedHash=s=>sha(JSON.stringify(s));
function noLinks(file){
  for(let current=path.resolve(file);;current=path.dirname(current)){
    const stat=fs.lstatSync(current,{throwIfNoEntry:false});
    if(stat&&(stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1))fail('REGISTRY_GUARD_LINK');
    if(path.dirname(current)===current)break;
  }
}
const raw=(file)=>{noLinks(file);try{return fs.readFileSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const decode=bytes=>JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/,''));
const read=file=>{const b=raw(file);return b===null?null:decode(b);};
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const own=(object,key)=>Object.hasOwn(object,key)?object[key]:null;
const clean=map=>Object.fromEntries(Object.entries(map).filter(([key])=>key!==lockName&&key!==requestName));
const keys=(...maps)=>[...new Set(maps.flatMap(Object.keys))].sort();
const validPath=name=>typeof name==='string'&&name.split('/').every(part=>part&&part!=='.'&&part!=='..'&&!/[\\:]/.test(part));
const validHash=value=>value===null||(typeof value==='string'&&digest.test(value));
const validMap=map=>map&&typeof map==='object'&&!Array.isArray(map)&&Object.entries(map).every(([name,value])=>validPath(name)&&digest.test(value));
const changed=(name,before,after)=>({path:name,change:before===null?'added':after===null?'deleted':'modified',expectedSha256:before,currentSha256:after});

function comparison(expected,current,allows=()=>false) {
  return keys(expected,current).flatMap(name=>{
    const before=own(expected,name),after=own(current,name);
    return before!==after&&!allows(name,before,after)?[changed(name,before,after)]:[];
  });
}

function applyRecord(map,name,before,after){
  if(!validPath(name)||!validHash(before)||!validHash(after)||own(map,name)!==before)fail('REGISTRY_GUARD_JOURNAL_MISMATCH');
  if(after===null)delete map[name];
  else Object.defineProperty(map,name,{value:after,writable:true,enumerable:true,configurable:true});
}

function saveBaseline(s){
  const paused=read(path.join(s.evidence,'paused-baseline.json'));
  if(paused?.version!==1||paused.fingerprint!==pausedHash(s)||!validMap(paused.snapshot?.registry))fail('REGISTRY_GUARD_PAUSED_BASELINE');
  const expected={...paused.snapshot.registry};
  const base=path.join(s.evidence,'archived-convergence');
  noLinks(base);
  if(fs.existsSync(base)){
    const manifests=Object.keys(tree(base)).filter(name=>name.endsWith('/transaction.json'));
    if(manifests.length!==1||manifests[0].split('/').length!==2)fail('REGISTRY_GUARD_CONVERGENCE_JOURNAL');
    const manifest=path.join(base,manifests[0]),tx=read(manifest);
    if(tx?.version!==1||tx.phase!=='archived-convergence'||tx.status!=='applied'||
      tx.specHash!==specHash({...s,evidence:path.dirname(manifest)})||!Array.isArray(tx.ops)||
      !isDeepStrictEqual(tx.registryBefore,expected))fail('REGISTRY_GUARD_CONVERGENCE_JOURNAL');
    for(const op of tx.ops)applyRecord(expected,op.file,op.before,op.after);
    if(tx.lockOp){
      const {file,to,before,after}=tx.lockOp;
      if(file!==lockName||!/^coordinator\.lock\.stale-[a-f0-9-]{36}$/.test(to)||before!==after||after===null)fail('REGISTRY_GUARD_CONVERGENCE_JOURNAL');
      applyRecord(expected,file,before,null);
      applyRecord(expected,to,null,after);
    }
  }
  const current=tree(s.registry);
  const differences=comparison(expected,current);
  if(differences.length)return {ok:false,code:'REGISTRY_PRE_APPLY_DIFFERENCE',differences};
  save(path.join(s.evidence,'pre-apply-registry.json'),{version:1,specHash:specHash(s),files:current});
  return {ok:true,files:Object.keys(current).length};
}

function deployment(s){
  const tx=read(path.join(s.evidence,'transaction.json'));
  if(tx?.version!==1||tx.phase!=='apply'||tx.specHash!==specHash(s)||!uuid.test(tx.transactionId)||!Array.isArray(tx.ops)||
    !['prepared','interrupted','applied'].includes(tx.status))fail('REGISTRY_GUARD_DEPLOY_JOURNAL');
  return tx;
}

function journalState(s,b,tx){
  const original={...b}, transitions=new Map();
  for(const stop of tx.coordinatorStops??[]){
    if(stop.phase!=='apply'||stop.status!=='accepted')continue;
    for(const op of stop.changes){
      const name=path.relative(s.registry,op.file).split(path.sep).join('/');
      applyRecord(original,name,op.before,op.after);
    }
  }
  if(tx.originalRegistry&&!isDeepStrictEqual(clean(original),tx.originalRegistry))fail('REGISTRY_GUARD_ORIGINAL_SNAPSHOT');
  const expected={...original};
  for(const op of tx.ops){
    const name=path.relative(s.registry,op.file).split(path.sep).join('/');
    if(name.startsWith('../')||path.isAbsolute(name))continue;
    if(!validPath(name)||!validHash(op.before)||!validHash(op.after))fail('REGISTRY_GUARD_DEPLOY_JOURNAL');
    if(op.status==='undone'){
      if(own(expected,name)!==op.before)fail('REGISTRY_GUARD_DEPLOY_JOURNAL');
    }else if(op.status==='prepared'){
      if(own(expected,name)!==op.before||transitions.has(name))fail('REGISTRY_GUARD_DEPLOY_JOURNAL');
      transitions.set(name,op.after);
    }else if(op.status==='applied')applyRecord(expected,name,op.before,op.after);
    else fail('REGISTRY_GUARD_DEPLOY_JOURNAL');
  }
  return {expected,transitions};
}

function journalLock(s,tx){
  const row=read(path.join(s.registry,lockName));
  return row?.tool==='m6-d1'&&row.transactionId===tx.transactionId&&typeof row.token==='string'&&sha(row.token)===row.tokenSha256&&
    tx.locks?.some(lock=>lock.tool===row.tool&&lock.transactionId===row.transactionId&&lock.pid===row.pid&&
      lock.createdAt===row.createdAt&&lock.commandSha256===row.commandSha256&&lock.tokenSha256===row.tokenSha256&&
      ['prepared','recovery-prepared'].includes(lock.state));
}

function observeSmoke(s,agentId){
  if(!uuid.test(agentId??''))fail('REGISTRY_GUARD_SMOKE_ID');
  const tx=deployment(s);
  if(tx.status!=='applied')fail('REGISTRY_GUARD_SMOKE_PHASE');
  const file=path.join(s.evidence,'rollback-smoke.json'),prior=read(file);
  if(prior){
    if(prior.transactionId!==tx.transactionId||prior.agentId!==agentId)fail('REGISTRY_GUARD_SMOKE_CONFLICT');
    return {ok:true,agentId};
  }
  const proof=read(path.join(s.evidence,'pre-apply-registry.json'));
  if(proof?.specHash!==specHash(s)||!validMap(proof.files))fail('REGISTRY_GUARD_PRE_APPLY_BASELINE');
  const lock=read(path.join(s.registry,lockName));
  const owner=liveCoordinator(s,tx,lock);
  const current=tree(s.registry);
  const discoveryLogs=Object.fromEntries(Object.entries(current).filter(([name])=>
    !Object.hasOwn(proof.files,name)&&discoveryLog(s,name,current,tx)));
  save(file,{version:1,transactionId:tx.transactionId,agentId,owner,discoveryLogs});
  return {ok:true,agentId,coordinatorPid:owner?.pid};
}

function liveCoordinator(s,tx,lock){
  if(!lock||lock.tool||!uuid.test(lock.token??''))return null;
  const owner=inventory(s).find(row=>row.kind==='coordinator'&&row.pid===lock.pid);
  if(!owner||Date.parse(owner.createdAt)<=Date.parse(tx.appliedAt)||
    !(Date.parse(lock.startedAt)>=Date.parse(owner.createdAt)))return null;
  return {pid:owner.pid,createdAt:owner.createdAt,tokenSha256:sha(lock.token)};
}

function snapshotJson(s,expected){
  if(!digest.test(expected??''))return null;
  const data=raw(path.join(s.backup,'objects',expected+'.bin'));
  if(data===null||sha(data)!==expected)fail('REGISTRY_GUARD_BACKUP_CHANGED');
  return decode(data);
}
function parsedRegistry(s,name,current){
  const data=raw(path.join(s.registry,name));
  if(data===null||sha(data)!==own(current,name))return null;
  try{return decode(data);}catch{return null;}
}

function logRows(s,name,actual,tx,pid){
  const data=raw(path.join(s.registry,name));
  if(!data||sha(data)!==own(actual,name))return [];
  try{
    const rows=data.toString('utf8').trimEnd().split('\n').map(line=>JSON.parse(line));
    return rows.every(row=>row.pid===pid&&typeof row.event==='string'&&
      row.direction===row.event&&Date.parse(row.at)>=Date.parse(tx.appliedAt))?rows:[];
  }catch{return [];}
}

function discoveryLog(s,name,actual,tx){
  const match=/^terminal-chat-bridge-unbound-(\d+)\.ndjson$/.exec(name);
  if(!match)return false;
  const events=logRows(s,name,actual,tx,Number(match[1])).map(row=>
    row.event==='in'?'in:'+row.message?.method:row.event);
  const handshake=['process','model-catalog','in:initialize','out'];
  return isDeepStrictEqual(events,handshake)||
    isDeepStrictEqual(events,[...handshake,'in:session/new','out','in:session/close','out']);
}

function smokePaths(s,expected,actual,agentId){
  const smoke=Object.keys(actual).filter(name=>/^managed\/terminal-[a-f0-9-]{36}\.json$/.test(name)&&!Object.hasOwn(expected,name))
    .map(name=>[name,parsedRegistry(s,name,actual)]).filter(([,row])=>row?.agentId===agentId);
  if(smoke.length!==1)return {paths:new Set()};
  const [name,b]=smoke[0],{acpSessionId:sid,runId:run,terminalId:terminal}=b;
  if(b.v!==1||name!=='managed/'+sid+'.json'||typeof sid!=='string'||!uuid.test(sid.slice(9))||b.state!=='archived'||b.nativeArchived!==true)return {paths:new Set()};
  const paths=new Set([name]);
  const row=name=>parsedRegistry(s,name,actual);
  const add=(name,yes)=>{if(yes&&own(expected,name)===null&&own(actual,name)!==null)paths.add(name);};
  for(const dir of ['intents','intents-done']){
    const key=dir+'/'+sid+'.json', value=row(key);
    add(key,value?.agentId===agentId&&value.acpSessionId===sid);
  }
  if(!uuid.test(run??''))return {paths};
  const launch='launch/'+run;
  const launchRow=row(launch+'.json');
  if(launchRow?.agentId===agentId&&launchRow.acpSessionId===sid&&launchRow.runId===run&&
    path.resolve(launchRow.registry??'.')===path.resolve(s.registry)){
    for(const suffix of ['.json','.settings.json','.bin/paseo-command.json','.bin/paseo-hidden-hook.cmd','.bin/paseo-runner.mjs','.bin/paseo.cmd'])add(launch+suffix,true);
  }
  const exit=row(launch+'.exit.json');
  add(launch+'.exit.json',exit?.agentId===agentId&&exit.runId===run);
  const recovery='recovery-access/'+sid+'.json';
  add(recovery,row(recovery)?.issuedOpen?.agentId===agentId);
  for(const key of Object.keys(actual)){
    if(!['native-send-receipts/'+sid+'/','native-mcp-observations/'+sid+'/'].some(prefix=>key.startsWith(prefix)&&
      /^[a-f0-9-]{36}\.json$/.test(key.slice(prefix.length))))continue;
    const record=row(key);
    add(key,record?.agentId===agentId&&record.sessionId===sid&&record.runId===run);
  }
  if(!uuid.test(terminal??''))return {paths,run};
  for(const key of [terminal+'.json','runs/'+run+'.json']){
    const reg=row(key);
    add(key,reg?.managedAgentId===agentId&&reg.managedSessionId===sid&&reg.terminalId===terminal&&reg.runId===run);
  }
  for(const delivery of [run,run+'-exit']){
    const key='delivery/'+delivery+'.json',queue=row(key);
    add(key,queue?.terminalId===terminal&&queue.runId===delivery);
  }
  add('terminal-writes/'+terminal+'.archive',row('terminal-writes/'+terminal+'.archive')?.runId===run);
  if(paths.has('runs/'+run+'.json')){
    add('streams/'+terminal+'.'+run+'.ndjson',true);
    add('streams/'+terminal+'.'+run+'.ndjson.1',true);
    add('streams/mapping-'+run+'.json',true);
  }
  return {paths,terminal,run};
}

function onlineProof(s,tx,expected,actual){
  const witness=read(path.join(s.evidence,'rollback-smoke.json'));
  if(!witness)return new Set();
  const {agentId}=witness;
  if(witness.version!==1||witness.transactionId!==tx.transactionId||!uuid.test(agentId))fail('REGISTRY_GUARD_SMOKE_WITNESS');
  const {paths,terminal,run}=smokePaths(s,expected,actual,agentId);
  const add=(name,yes)=>{if(yes&&own(actual,name)!==null)paths.add(name);};
  const json=name=>parsedRegistry(s,name,actual);
  const lock=json(lockName);
  const owner=witness.owner;
  if(owner&&Number.isSafeInteger(owner.pid)&&Date.parse(owner.createdAt)>Date.parse(tx.appliedAt)&&digest.test(owner.tokenSha256??'')){
    const authentic=token=>typeof token==='string'&&sha(token)===owner.tokenSha256;
    add(lockName,lock&&!lock.tool&&lock.pid===owner.pid&&authentic(lock.token));
    const status=json('native-mcp-status.json'), context=json('native-mcp-context.json');
    add('native-mcp-status.json',status?.version===1&&status.pid===owner.pid&&authentic(status.token)&&
      ['starting','available','unavailable','disabled'].includes(status.state)&&Date.parse(status.at)>=Date.parse(owner.createdAt));
    add('native-mcp-context.json',context?.version===1&&context.pid===owner.pid&&authentic(context.bootToken)&&
      typeof context.directory==='string'&&path.resolve(context.directory)===path.resolve(s.registry));
    const log='terminal-chat-coordinator-'+owner.pid+'.ndjson';
    add(log,own(expected,log)===null&&logRows(s,log,actual,tx,owner.pid).length>0);
    for(const name of Object.keys(actual).filter(name=>/^interaction-owners\/[a-f0-9-]{36}\.json$/.test(name)&&!Object.hasOwn(expected,name))){
      const entry=json(name);
      add(name,entry?.pid===owner.pid&&entry.token===path.basename(name,'.json')&&entry.startedAt>=Date.parse(owner.createdAt));
    }
  }
  if(terminal&&own(actual,'bindings.json')!==own(expected,'bindings.json')){
    const old=snapshotJson(s,own(expected,'bindings.json')),next=json('bindings.json');
    const binding=next?.bindings?.[terminal];
    if(old?.bindings&&!Object.hasOwn(old.bindings,terminal)&&binding?.agentId===agentId&&binding.runId===run&&binding.managed===true){
      const rest={...next.bindings};
      delete rest[terminal];
      add('bindings.json',isDeepStrictEqual({...next,bindings:rest},old));
    }
  }
  if(own(actual,'attachment-retention.json')!==own(expected,'attachment-retention.json')){
    const name='attachment-retention.json';
    const old=snapshotJson(s,own(expected,name)),next=json(name);
    if(next?.v===1&&next.agents&&old?.v===1&&old.agents){
      const rest={...next.agents};
      if(!Object.hasOwn(old.agents,agentId))delete rest[agentId];
      add(name,isDeepStrictEqual({...next,agents:rest},old));
    }
  }
  for(const name of Object.keys(actual).filter(name=>!Object.hasOwn(expected,name))){
    const match=/^terminal-chat-(bridge|register)-([a-z0-9-]+)-(\d+)\.ndjson$/.exec(name);
    if(!match)continue;
    const [,role,id,pid]=match;
    if(role==='register'&&id===terminal?.slice(0,8)||role==='bridge'&&id===agentId.slice(0,8)){
      add(name,logRows(s,name,actual,tx,Number(pid)).length>0);
    }
  }
  // Discovery has no agent ID. Admit only the complete probe transcripts
  // identified and hashed while recording this smoke run.
  for(const [name,hash] of Object.entries(witness.discoveryLogs??{})){
    add(name,own(expected,name)===null&&hash===own(actual,name)&&discoveryLog(s,name,actual,tx));
  }
  return paths;
}

function check(s,preview){
  const proof=read(path.join(s.evidence,'pre-apply-registry.json')),tx=deployment(s);
  if(proof?.version!==1||proof.specHash!==specHash(s)||!validMap(proof.files))fail('REGISTRY_GUARD_PRE_APPLY_BASELINE');
  const {expected,transitions}=journalState(s,proof.files,tx);
  const actual=tree(s.registry);
  const allowed=onlineProof(s,tx,expected,actual);
  const differences=comparison(expected,actual,(name,before,after)=>
    transitions.has(name)&&transitions.get(name)===after||
    name===lockName&&after!==null&&journalLock(s,tx)||
    allowed.has(name));
  if(!differences.length&&preview){
    const reviewed=read(path.join(s.evidence,'rollback-preview.json'));
    if(reviewed?.phase!=='rollback-preview'||reviewed.reviewHash!==preview||!validMap(reviewed.state))fail('REGISTRY_GUARD_PREVIEW');
    differences.push(...comparison(reviewed.state,clean(actual)));
  }
  return differences.length?{ok:false,code:'UNEXPLAINED_REGISTRY_DIFFERENCE',transactionId:tx.transactionId,differences}:
    {ok:true,transactionId:tx.transactionId,files:Object.keys(actual).length};
}

try{
  const {positionals,values:v}=parseArgs({allowPositionals:true,options:{
    spec:{type:'string'},names:{type:'string'},rehearsal:{type:'boolean'},preview:{type:'string'},agent:{type:'string'}
  }});
  if(positionals.length!==1||!path.isAbsolute(v.spec??'')||!path.isAbsolute(v.names??''))fail('REGISTRY_GUARD_USAGE');
  const s=read(v.spec);
  validate(s,{rehearsal:v.rehearsal,existingServerNames:read(v.names)});
  const mode=positionals[0];
  let result;
  try{
    if(mode==='save')result=saveBaseline(s);
    else if(mode==='check')result=check(s,v.preview);
    else if(mode==='observe-smoke')result=observeSmoke(s,v.agent);
    else fail('REGISTRY_GUARD_USAGE');
  }catch(error){
    result={ok:false,code:/^[A-Z][A-Z_0-9]+$/.test(error.code??'')?error.code:'REGISTRY_GUARD_FAILED'};
  }
  if(!result.ok&&mode==='check'){
    const file=path.join(s.evidence,'rollback-registry-diff.json');
    noLinks(file);
    fs.writeFileSync(file,JSON.stringify(result,null,2)+'\n');
  }
  console.log(JSON.stringify(result));
  if(!result.ok)process.exitCode=72;
}catch(error){
  console.log(JSON.stringify({ok:false,code:/^[A-Z][A-Z_0-9]+$/.test(error.code??'')?error.code:'REGISTRY_GUARD_FAILED'}));
  process.exitCode=72;
}
