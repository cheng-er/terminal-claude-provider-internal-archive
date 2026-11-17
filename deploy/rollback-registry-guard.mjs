import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual,parseArgs} from 'node:util';
import {stopBudgetMs,tree,validate,withRollbackLease} from './engine.mjs';
import {canonicalPath,fail,inventory,sha} from './platform.mjs';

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

const onlineDirectories=new Set([
  // managed-bridge, managed-owner, agent-launch-runtime, hook/register, registration
  'intents','intents-done','managed','launch','runs',
  // delivery, streaming, interactions, hook-interactions, hook/notify, terminal-lease
  'delivery','delivery-replay','streams','interactions','interaction-corrupt','interaction-owners','notifications','terminal-writes',
  // native-run-guard, native-mcp-observation, recovery-access
  'native-send-receipts','native-mcp-observations','recovery-access',
  // attachments, native-commands, local-command, title-sync
  'attachments','command-cache','local-command-output','titles',
  // takeover-state, takeover-worker, takeover-delivery
  'takeover','takeover-run-gates','takeover-effects','delivery-transfers'
]);
const onlineRootFiles=new Set([
  // coordinator, managed-owner, attachment-retention, native-mcp-context
  'bindings.json','managed-workspace.json','attachment-retention.json','native-mcp-context.json','native-mcp-status.json'
]);
function isOnlineProductPath(s,name,before,after){
  const slash=name.indexOf('/');
  if(slash>=0)return onlineDirectories.has(name.slice(0,slash));
  if(onlineRootFiles.has(name)||/^terminal-chat-(?:(?:bridge|register)-[a-zA-Z0-9_-]{1,8}-|coordinator-)\d+\.ndjson(?:\.1)?$/.test(name))return true;
  // registrationPath writes <terminal UUID>.json at the registry root.
  if(!name.endsWith('.json')||!uuid.test(name.slice(0,-5)))return false;
  const data=after===null?raw(path.join(s.backup,'objects',before+'.bin')):raw(path.join(s.registry,name));
  if(data===null||sha(data)!==(after??before))return false;
  try{
    const row=decode(data);
    return row.v===1&&row.terminalId===name.slice(0,-5);
  }catch{return false;}
}

function onlineBaseline(s,tx){
  const b=read(path.join(s.evidence,'online-registry-baseline.json'));
  if(b===null)return null;
  if(b.version!==1||b.specHash!==specHash(s)||b.transactionId!==tx.transactionId||
    !validMap(b.files)||!isDeepStrictEqual(clean(b.files),tx.appliedRegistry)||
    own(b.files,lockName)!==null||!Number.isFinite(Date.parse(b.recordedAt)))fail('REGISTRY_GUARD_ONLINE_BASELINE');
  return b;
}

function writers(s){
  // Expand the existing installation/command-line recognition to include
  // a standalone Node daemon whose script lives under the Paseo install.
  return inventory({...s,excludePids:[]},{includePaseoCommand:true});
}
function assertQuiescent(s){
  const running=writers(s);
  if(running.length)throw Object.assign(Error('ROLLBACK_WRITER_PRESENT'),{
    code:'ROLLBACK_WRITER_PRESENT',writers:running.map(({pid,kind,createdAt})=>({pid,kind,createdAt}))
  });
}

function saveOnline(s){
  assertQuiescent(s);
  if(raw(path.join(s.registry,lockName))!==null)fail('ROLLBACK_COORDINATOR_LOCK_HELD');
  const tx=deployment(s), result=read(path.join(s.evidence,'verify.json'));
  if(tx.status!=='applied'||result?.ok!==true||result.onlineVerified!==false||!validMap(tx.appliedRegistry))fail('REGISTRY_GUARD_OFFLINE_VERIFY');
  const proof=read(path.join(s.evidence,'pre-apply-registry.json'));
  if(proof?.specHash!==specHash(s)||!validMap(proof.files))fail('REGISTRY_GUARD_PRE_APPLY_BASELINE');
  const {expected}=journalState(s,proof.files,tx), files=tree(s.registry);
  const differences=comparison(expected,files);
  if(differences.length)return {ok:false,code:'REGISTRY_PRE_ONLINE_DIFFERENCE',differences};
  if(!isDeepStrictEqual(clean(files),tx.appliedRegistry))fail('REGISTRY_GUARD_APPLIED_SNAPSHOT');
  save(path.join(s.evidence,'online-registry-baseline.json'),{
    version:1,specHash:specHash(s),transactionId:tx.transactionId,recordedAt:new Date().toISOString(),files
  });
  return {ok:true,files:Object.keys(files).length};
}

async function stopOnline(s){
  const tx=deployment(s);
  const b=onlineBaseline(s,tx);
  if(!b)return {ok:true,coordinatorStopped:false};
  const running=writers(s);
  if(!running.length)return {ok:true,coordinatorStopped:false};
  if(running.length!==1||running[0].kind!=='coordinator'){
    throw Object.assign(Error('ROLLBACK_WRITER_PRESENT'),{code:'ROLLBACK_WRITER_PRESENT',
      writers:running.map(({pid,kind,createdAt})=>({pid,kind,createdAt}))});
  }
  const [owner]=running, leaseFile=path.join(s.registry,lockName), leaseRaw=raw(leaseFile);
  const lease=leaseRaw&&decode(leaseRaw);
  if(lease?.tool||lease?.pid!==owner.pid||!uuid.test(lease?.token??'')||
    !Number.isFinite(Date.parse(owner.createdAt))||Date.parse(owner.createdAt)<Date.parse(b.recordedAt)||
    !(Date.parse(lease.startedAt)>=Date.parse(owner.createdAt)))fail('ROLLBACK_COORDINATOR_IDENTITY');
  const file=path.join(s.registry,requestName), before=raw(file);
  if((before===null?null:sha(before))!==own(b.files,requestName))fail('ROLLBACK_STOP_REQUEST_CHANGED');
  const request=Buffer.from(JSON.stringify({token:lease.token}));
  const temp=file+'.r5-'+tx.transactionId;
  noLinks(temp);
  fs.writeFileSync(temp,request,{flag:'wx'});
  let published=false;
  try{
    if(!isDeepStrictEqual(raw(file),before)||!isDeepStrictEqual(raw(leaseFile),leaseRaw))fail('ROLLBACK_COORDINATOR_IDENTITY');
    fs.renameSync(temp,file);
    published=true;
    const end=Date.now()+stopBudgetMs(s);
    while(Date.now()<end){
      const current=writers(s);
      if(!current.length&&!fs.existsSync(leaseFile))return {ok:true,coordinatorStopped:true,pid:owner.pid};
      if(current.some(row=>row.kind!=='coordinator'||row.pid!==owner.pid||row.createdAt!==owner.createdAt))fail('ROLLBACK_WRITER_PRESENT');
      await new Promise(resolve=>setTimeout(resolve,500));
    }
    fail('COORDINATOR_STOP_TIMEOUT');
  }finally{
    if(!published)fs.unlinkSync(temp);
    else{
      if(!isDeepStrictEqual(raw(file),request))fail('ROLLBACK_STOP_REQUEST_CHANGED');
      if(before===null)fs.unlinkSync(file);
      else{
        fs.writeFileSync(temp,before,{flag:'wx'});
        try{fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}
      }
    }
  }
}

function check(s,preview){
  const proof=read(path.join(s.evidence,'pre-apply-registry.json')),tx=deployment(s);
  if(proof?.version!==1||proof.specHash!==specHash(s)||!validMap(proof.files))fail('REGISTRY_GUARD_PRE_APPLY_BASELINE');
  const {expected,transitions}=journalState(s,proof.files,tx);
  const actual=tree(s.registry), b2=onlineBaseline(s,tx);
  const differences=comparison(b2?.files??expected,actual,(name,before,after)=>
    name===lockName&&after!==null&&journalLock(s,tx)||
    (b2?isOnlineProductPath(s,name,before,after):transitions.has(name)&&transitions.get(name)===after));
  if(!differences.length&&preview){
    const reviewed=read(path.join(s.evidence,'rollback-preview.json'));
    if(reviewed?.phase!=='rollback-preview'||reviewed.reviewHash!==preview||!validMap(reviewed.state))fail('REGISTRY_GUARD_PREVIEW');
    differences.push(...comparison(reviewed.state,clean(actual)));
  }
  return differences.length?{ok:false,code:'UNEXPLAINED_REGISTRY_DIFFERENCE',transactionId:tx.transactionId,differences}:
    {ok:true,transactionId:tx.transactionId,files:Object.keys(actual).length};
}

function refuse(result){
  if(!result.ok)throw Object.assign(Error(result.code),result);
}

function validatePreview(s,preview){
  const allowed=[s.config,s.settings,s.oldRuntime,s.legacyManifest,path.join(s.registry,'terminal-chat-runtime.json')].map(canonicalPath);
  const install=canonicalPath(s.install)+'\\';
  const outside=preview.changes.some(({file})=>!allowed.includes(canonicalPath(file))&&!canonicalPath(file).startsWith(install));
  if(preview.phase!=='rollback-preview'||preview.dryRun!==true||!digest.test(preview.reviewHash??'')||
    outside||preview.processes.length||preview.installDifferences.unownedExtras.length||
    preview.installDifferences.unownedChanges.length)fail('ROLLBACK_PACKAGE_PREVIEW_SCOPE');
}

async function guardedRollback(s,o){
  assertQuiescent(s);
  if(raw(path.join(s.registry,lockName))!==null)fail('ROLLBACK_COORDINATOR_LOCK_HELD');
  const tx=read(path.join(s.evidence,'transaction.json'));
  if(tx?.status==='manualRequired'){
    throw Object.assign(Error('ROLLBACK_REGISTRY_UNSNAPSHOTTED'),{
      code:'ROLLBACK_REGISTRY_UNSNAPSHOTTED',transactionId:tx.transactionId,differences:tx.rollbackBlocked?.differences
    });
  }
  refuse(check(s));
  try{
    return await withRollbackLease(s,o,async (execute,owner)=>{
      assertQuiescent(s);
      const preview=await execute({});
      validatePreview(s,preview);
      assertQuiescent(s);
      if(!await owner())fail('ROLLBACK_LEASE_LOST');
      refuse(check(s,preview.reviewHash));
      return execute({apply:true,reviewHash:preview.reviewHash});
    });
  }catch(error){
    if(error.code==='EEXIST')fail('ROLLBACK_COORDINATOR_LOCK_HELD');
    throw error;
  }
}

try{
  const {positionals,values:v}=parseArgs({allowPositionals:true,options:{
    spec:{type:'string'},names:{type:'string'},rehearsal:{type:'boolean'},preview:{type:'string'}
  }});
  if(positionals.length!==1||!path.isAbsolute(v.spec??'')||!path.isAbsolute(v.names??''))fail('REGISTRY_GUARD_USAGE');
  const s=read(v.spec);
  const opts={rehearsal:v.rehearsal,existingServerNames:read(v.names)};
  validate(s,opts);
  const mode=positionals[0];
  let result;
  try{
    if(mode==='save')result=saveBaseline(s);
    else if(mode==='check')result=check(s,v.preview);
    else if(mode==='save-online')result=saveOnline(s);
    else if(mode==='stop-online')result=await stopOnline(s);
    else if(mode==='rollback')result=await guardedRollback(s,opts);
    else if(mode==='quiescent'){assertQuiescent(s);result={ok:true};}
    else fail('REGISTRY_GUARD_USAGE');
  }catch(error){
    result={ok:false,code:/^[A-Z][A-Z_0-9]+$/.test(error.code??'')?error.code:'REGISTRY_GUARD_FAILED',transactionId:error.transactionId,differences:error.differences,writers:error.writers};
  }
  if(!result.ok&&['check','rollback','stop-online','quiescent','save-online'].includes(mode)){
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
