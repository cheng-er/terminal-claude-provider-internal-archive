import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual as equal,parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {inspectSwitchStart,noLinks,stopBudgetMs,tree,validate,visitTree} from './engine.mjs';
import {canonicalPath,fail,inventory,processIdentity,ps,sha} from './platform.mjs';
import {onlineProductChanges} from './rollback-product-paths.mjs';
import {awaitFirstBridgeRecord,checkCaptureEntry,isPendingBridgeLog,readCapturePrivate,readCapturePublication,retiredCaptureDirectory} from './active-capture-io.mjs';

const leaseName='coordinator.lock', requestName='stop-request.json';
const shutdownReceiptName='active-paseo-shutdown';
const b0Name='active-baseline-before-stop';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const digest=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const raw=file=>{
  try{return fs.readFileSync(file);}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
};
const hash=data=>data===null?null:sha(data);
const read=file=>{const data=raw(file);return data===null?null:JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''));};
const own=(map,file)=>Object.hasOwn(map,file)?map[file]:null;
const specHash=s=>sha(JSON.stringify(s));
const snapshot=s=>({
  config:hash(raw(s.config)),settings:hash(raw(s.settings)),install:tree(s.install),
  state:tree(s.state),registry:tree(s.registry),privateRoot:tree(s.privateRoot)
});
const record=(s,name)=>path.join(s.evidence,name+'.json');
const objects=s=>path.join(s.evidence,'archive-proof','active-baseline-objects');
const save=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2)+'\n',{flag:'wx',flush:true});
const writers=s=>inventory({...s,excludePids:[]},{includePaseoCommand:true,unresolvedProductWriters:true});
const processProof=row=>({pid:row.pid,createdAt:row.createdAt,commandSha256:sha(row.command)});

function changes(scope,before,after,allowed=()=>false){
  return [...new Set([...Object.keys(before),...Object.keys(after)])].sort().flatMap(file=>{
    const prior=own(before,file),next=own(after,file);
    return prior!==next&&!allowed(file,prior,next)?[{scope,path:file,expectedSha256:prior,currentSha256:next}]:[];
  });
}

function refuse(code,differences){
  if(differences.length)throw Object.assign(Error(code),{code,differences});
}

export function coordinatorIdentity(lock,process,now=Date.now()){
  if(!process||process.kind!=='coordinator'||lock?.tool||lock?.transactionId||
     lock?.pid!==process.pid||!uuid.test(lock?.token??'')||!process.command||
     !Number.isFinite(Date.parse(process.createdAt))||
     !(Date.parse(lock.startedAt)>=Date.parse(process.createdAt)&&Date.parse(lock.startedAt)<=now))fail('ACTIVE_COORDINATOR_IDENTITY');
  return {...processProof(process),tokenSha256:sha(lock.token)};
}

function identify(s){
  const lease=path.join(s.registry,leaseName);
  noLinks(lease);
  const active=writers(s).filter(row=>row.kind==='coordinator');
  if(active.length!==1)fail('ACTIVE_COORDINATOR_IDENTITY');
  return coordinatorIdentity(read(lease),active[0]);
}

function readStopRequest(file,ownerTokenSha){
  noLinks(file);
  const data=raw(file);
  if(data===null)return {data,proof:null};
  let row;
  try{row=JSON.parse(data.toString('utf8').replace(/^\uFEFF/,''));}
  catch{fail('ACTIVE_STOP_REQUEST_INVALID');}
  if(typeof row?.token!=='string'||row.token.length!==36||!uuid.test(row.token)||
     Object.keys(row).length!==1)fail('ACTIVE_STOP_REQUEST_INVALID');
  const tokenSha256=sha(row.token);
  if(tokenSha256===ownerTokenSha)fail('ACTIVE_STOP_REQUEST_IN_PROGRESS');
  return {data,proof:{sha256:sha(data),tokenSha256}};
}

function checkBaseline(s,baseline){
  if(baseline?.version!==1||baseline.fingerprint!==specHash(s)||baseline.start!=='active'||
     !baseline.snapshot?.registry)fail('ACTIVE_BASELINE_INVALID');
  return baseline;
}

function readBaseline(s,name){
  return checkBaseline(s,read(record(s,name)));
}

export function activeBaseline(s){
  const file=record(s,'active-baseline');
  if(!fs.existsSync(file))return null;
  if(fs.existsSync(record(s,'paused-baseline')))fail('SWITCH_BASELINE_AMBIGUOUS');
  return readBaseline(s,'active-baseline');
}

function captureSnapshot(s,dir,readBytes){
  const registry={};
  const promoted=new Map(),warmedLogs=new Set();
  function keepRegistry(name,digest,data){
    registry[name]=digest;
    if(name===leaseName||name===requestName)return;
    const target=path.join(dir,digest);
    if(!fs.existsSync(target))fs.writeFileSync(target,data,{flag:'wx'});
  }
  function scan(root,registryPrefix=null,read=readBytes){
    const files={};
    const normalizedPrefix=registryPrefix?.toLowerCase();
    const registryOptions=registryPrefix===null?undefined:{
      checkEntry:(file,entry)=>checkCaptureEntry(s.registry,file,entry),
      retiredDirectory:file=>retiredCaptureDirectory(s.registry,file)
    };
    visitTree(root,(file,name)=>{
      const registered=normalizedPrefix!==undefined&&name.toLowerCase().startsWith(normalizedPrefix);
      const registryName=registered?name.slice(registryPrefix.length):null;
      let data=promoted.get(registryName)?.data;
      if(data!==undefined)noLinks(file);
      if(registered&&data===undefined){
        const publication=readCapturePublication(s.registry,registryName,file,read);
        if(publication===null)return;
        if(publication?.verify){
          promoted.set(publication.name,publication);
          return;
        }
        data=publication?.data;
      }
      data??=read(file);
      if(data===null)return;
      if(registered&&isPendingBridgeLog(registryName,data)){
        data=awaitFirstBridgeRecord(file,read);
        warmedLogs.add(registryName);
      }
      const digest=sha(data);
      files[name]=digest;
      if(registered)keepRegistry(registryName,digest,data);
    },registryOptions);
    return files;
  }
  const relative=path.relative(s.state,s.registry);
  const nested=!path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);
  const prefix=relative?relative.split(path.sep).join('/')+'/':'';
  // The state manifest and nested registry manifest share the same read.
  const state=scan(s.state,nested?prefix:null);
  if(!nested)scan(s.registry,'');
  for(const [name,{data}] of promoted){
    const digest=sha(data);
    keepRegistry(name,digest,data);
    if(nested)state[prefix+name]=digest;
  }
  const product=onlineProductChanges(s,{},registry,()=>null,(_,digest)=>raw(path.join(dir,digest)));
  for(const [name,{verify}] of promoted)if(!product(name,null,registry[name]))fail(verify);
  for(const name of warmedLogs)if(!product(name,null,registry[name]))fail('ACTIVE_CAPTURE_BRIDGE_PENDING');
  return {config:hash(readBytes(s.config)),settings:hash(readBytes(s.settings)),install:scan(s.install),
    state,registry,privateRoot:scan(s.privateRoot,null,file=>readCapturePrivate(file,readBytes))};
}

async function capture(s){
  const startInputs=new Map();
  if(await inspectSwitchStart(s,file=>{
    const data=raw(file);
    startInputs.set(canonicalPath(file),data);
    return data;
  })!=='active')fail('ACTIVE_START_CHANGED');
  const owner=identify(s),startedAt=Date.now(),dir=objects(s);
  const request=path.join(s.registry,requestName);
  const stale=readStopRequest(request,owner.tokenSha256);
  startInputs.set(canonicalPath(request),stale.data);
  const processCreated=ps('@{ticks=[Diagnostics.Process]::GetProcessById([int]$v.pid).StartTime.ToUniversalTime().Ticks.ToString()}|ConvertTo-Json -Compress',{pid:owner.pid}).ticks;
  if(!/^\d+$/.test(processCreated??''))fail('ACTIVE_COORDINATOR_IDENTITY');
  if(!fs.existsSync(path.join(path.dirname(dir),'capture.json')))fail('ACTIVE_ARCHIVE_PROOF_MISSING');
  fs.mkdirSync(dir);
  const before=captureSnapshot(s,dir,file=>{
    const key=canonicalPath(file);
    return startInputs.has(key)?startInputs.get(key):raw(file);
  });
  if(!equal(identify(s),owner))fail('ACTIVE_COORDINATOR_IDENTITY');
  if(!equal(readStopRequest(request,owner.tokenSha256).proof,stale.proof)||
     own(before.registry,requestName)!==(stale.proof?.sha256??null))fail('ACTIVE_STOP_CHANGED');
  save(record(s,b0Name),{version:1,fingerprint:specHash(s),start:'active',
    owner,startedAt,processCreated,snapshot:before,...(stale.proof?{staleStopRequest:stale.proof}:{})});
  return {ok:true,phase:'active-B0',owner};
}

function shutdownBaseline(s){
  const file=record(s,b0Name);
  noLinks(file);
  const data=raw(file);
  let row;
  try{row=JSON.parse(data);}catch{fail('ACTIVE_BASELINE_INVALID');}
  const baseline=checkBaseline(s,row);
  return {baseline,baselineSha256:hash(data)};
}

function shutdownReceipt(s,captured,requestedAt){
  return {version:1,fingerprint:specHash(s),baselineSha256:captured.baselineSha256,
    owner:captured.baseline.owner,requestedAt};
}

async function requestPaseoShutdown(s){
  const captured=shutdownBaseline(s);
  if(await inspectSwitchStart(s)!=='active')fail('ACTIVE_START_CHANGED');
  const owner=identify(s);
  if(!equal(owner,captured.baseline.owner))fail('ACTIVE_COORDINATOR_IDENTITY');
  const file=record(s,shutdownReceiptName);
  noLinks(file);
  const receipt=shutdownReceipt(s,captured,new Date().toISOString());
  try{save(file,receipt);}
  catch(error){if(error.code==='EEXIST')fail('ACTIVE_PASEO_SHUTDOWN_ALREADY_REQUESTED');throw error;}
  const shutdownSha256=sha(JSON.stringify(receipt,null,2)+'\n');
  return {ok:true,phase:'active-paseo-shutdown',owner,requestedAt:receipt.requestedAt,shutdownSha256};
}

function verifyPaseoShutdown(s,captured,expectedSha256){
  const file=record(s,shutdownReceiptName);
  noLinks(file);
  const data=raw(file);
  if(data===null)fail('ACTIVE_PASEO_SHUTDOWN_MISSING');
  if(!digest(expectedSha256)||sha(data)!==expectedSha256)fail('ACTIVE_PASEO_SHUTDOWN_INVALID');
  let receipt;
  try{receipt=JSON.parse(data);}catch{fail('ACTIVE_PASEO_SHUTDOWN_INVALID');}
  const requestedAt=productUtcTime(receipt?.requestedAt);
  if(!(requestedAt>=captured.baseline.startedAt&&requestedAt<=Date.now())||
     !equal(receipt,shutdownReceipt(s,captured,receipt.requestedAt)))fail('ACTIVE_PASEO_SHUTDOWN_INVALID');
  return requestedAt;
}

function productUtcTime(value){
  if(typeof value!=='string')return NaN;
  const time=Date.parse(value);
  return Number.isFinite(time)&&new Date(time).toISOString()===value?time:NaN;
}

const contextNonce=value=>typeof value==='string'&&value.length===36&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);

function shutdownRootRecord(s,file,before,after,proof){
  if(!proof||!before||!after||!Number.isFinite(proof.startedAt)||!Number.isFinite(proof.endedAt))return false;
  const inWindow=time=>Number.isFinite(time)&&time>=proof.startedAt&&time<=proof.endedAt;
  if(!inWindow(proof.modifiedAt(file)))return false;
  let prior,next;
  try{prior=JSON.parse(before);next=JSON.parse(after);}catch{return false;}
  if(prior?.version!==1||prior.pid!==proof.pid||next?.pid!==proof.pid)return false;
  let expected,keys;
  if(file==='native-mcp-status.json'){
    keys=['version','pid','token','state','code','at'];
    if(typeof prior.token!=='string'||!uuid.test(prior.token)||sha(prior.token)!==proof.tokenSha256||
       prior.state!=='available'||prior.code!==null||!Number.isFinite(productUtcTime(prior.at))||
       next.state!=='unavailable'||next.code!=='MCP_COORDINATOR_STOPPED'||!inWindow(productUtcTime(next.at)))return false;
    expected={...prior,state:'unavailable',code:'MCP_COORDINATOR_STOPPED',at:next.at};
  }else{
    keys=['version','directory','pid','processCreated','bootToken','targetHash','connectionNonce','ready'];
    if(typeof prior.directory!=='string'||canonicalPath(prior.directory)!==canonicalPath(s.registry)||
       typeof prior.processCreated!=='string'||!/^\d+$/.test(prior.processCreated)||prior.processCreated!==proof.processCreated||
       typeof prior.bootToken!=='string'||!uuid.test(prior.bootToken)||sha(prior.bootToken)!==proof.tokenSha256||
       typeof prior.targetHash!=='string'||prior.targetHash.length!==64||!/^[a-f0-9]{64}$/.test(prior.targetHash)||
       prior.ready!==true||!contextNonce(prior.connectionNonce)||
       next.ready!==false||next.connectionNonce!==null)return false;
    expected={...prior,ready:false,connectionNonce:null};
  }
  return Object.keys(prior).length===keys.length&&keys.every(key=>Object.hasOwn(prior,key))&&
    after.equals(Buffer.from(JSON.stringify(expected)+'\n'));
}

const registrationId=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(value);
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const absolute=value=>typeof value==='string'&&path.isAbsolute(value);
const utf8=new TextDecoder('utf-8',{fatal:true});
function productJson(data,newline='\n'){
  if(data===null)return null;
  try{
    const value=JSON.parse(utf8.decode(data));
    return object(value)&&data.equals(Buffer.from(JSON.stringify(value)+newline))?value:null;
  }catch{return null;}
}

const inPaseoShutdown=(time,proof)=>time>proof?.requestedAt&&time<=proof.endedAt;

function frozenSession(prior,next){
  if(!object(prior)||!object(next)||!registrationId(prior.sessionId)||!absolute(prior.transcriptPath))return false;
  // Already frozen sessions keep their original snapshot, including older forms.
  if(Object.hasOwn(prior,'endOffset'))return equal(prior,next);
  if(!Number.isSafeInteger(next.endOffset)||next.endOffset<0||
     Object.hasOwn(prior,'snapshotIdentity')||typeof next.snapshotIdentity!=='string'||
     !/^-?\d+:\d+:-?\d+(?:\.\d+)?$/.test(next.snapshotIdentity))return false;
  return equal(next,{...prior,endOffset:next.endOffset,snapshotIdentity:next.snapshotIdentity});
}

function sessionEnd(prior,next,proof){
  if(!prior||!next||prior.v!==1||prior.event!=='SessionStart'||prior.ended!==false||
     prior.endReason!==null||prior.source!=='compact'||next.event!=='SessionEnd'||
     next.ended!==true||next.endReason!=='other'||next.source!==null||!absolute(next.hookCwd)||
     ![prior.terminalId,prior.runId,prior.sessionId,prior.startId].every(registrationId)||
     typeof prior.workspaceId!=='string'||!prior.workspaceId||
     !Number.isSafeInteger(prior.generation)||prior.generation<1||!absolute(prior.transcriptPath)||!absolute(prior.cwd))return false;
  const updatedAt=productUtcTime(next.updatedAt),previousAt=productUtcTime(prior.updatedAt);
  if(!(previousAt<=proof?.requestedAt&&inPaseoShutdown(updatedAt,proof)))return false;
  if(!Array.isArray(prior.sessions)||!Array.isArray(next.sessions)||
     prior.sessions.length!==next.sessions.length||!prior.sessions.every((row,index)=>frozenSession(row,next.sessions[index]))||
     !prior.sessions.some(row=>row.sessionId===prior.sessionId&&row.transcriptPath===prior.transcriptPath))return false;
  const {beforeStart,...preserved}=prior;
  return equal(next,{...preserved,event:'SessionEnd',ended:true,endReason:'other',source:null,
    updatedAt:next.updatedAt,hookCwd:next.hookCwd,sessions:next.sessions});
}

function stagedSessionEnd(file,original,current,proof){
  const prior=productJson(original),next=productJson(current);
  if(prior?.v!==1||!Number.isSafeInteger(prior.epoch)||prior.epoch<0||
     !sessionEnd(prior.record,next?.record,proof)||prior.runId!==prior.record.runId)return false;
  return file===`launch/${prior.runId}.${prior.record.terminalId}.start-registration.json`&&
    equal(next,{v:1,runId:prior.runId,epoch:prior.epoch,record:next.record});
}

function launcherProgram(s,program){
  if(!object(program)||!absolute(program.path)||!absolute(s.claudePath)||
     canonicalPath(program.path)!==canonicalPath(s.claudePath)||!digest(program.sha256)||
     !['sha256','signature'].includes(program.policy)||
     (program.signer!==null&&typeof program.signer!=='string')||
     (program.version===null?program.versionSource!==null:typeof program.version!=='string'||program.versionSource!=='file'))return false;
  const identity=program.identity;
  const keys=['dev','ino','size','mtimeNs','ctimeNs'];
  return Object.keys(program).length===7&&object(identity)&&identity.path===program.path&&
    Object.keys(identity).length===6&&keys.every(key=>typeof identity[key]==='string'&&/^-?\d+$/.test(identity[key]));
}

function launcherExit(s,file,original,current,proof,job){
  const receipt=productJson(current,'');
  if(original!==null||!receipt||!job||file!==`launch/${job.runId}.exit.json`||
     receipt.runId!==job.runId||receipt.agentId!==job.agentId||
     !Number.isSafeInteger(receipt.pid)||receipt.pid<1||
     !(receipt.code===null||Number.isSafeInteger(receipt.code))||
     !inPaseoShutdown(productUtcTime(receipt.exitedAt),proof)||
     (Object.hasOwn(receipt,'program')&&!launcherProgram(s,receipt.program)))return false;
  return equal(receipt,{runId:job.runId,agentId:job.agentId,code:receipt.code,pid:receipt.pid,exitedAt:receipt.exitedAt,
    ...(receipt.program?{program:receipt.program}:{})});
}

function closedInteractionOwner(file,original,current,proof){
  const owner=productJson(original,'');
  return current===null&&owner!==null&&owner.pid===proof?.pid&&uuid.test(owner.token??'')&&
    file==='interaction-owners/'+owner.token+'.json'&&Number.isSafeInteger(owner.startedAt)&&
    owner.startedAt<=proof.requestedAt&&
    equal(owner,{pid:owner.pid,token:owner.token,startedAt:owner.startedAt,processCreated:null});
}

function archiveMove(sessionFile,before,after){
  const active='intents/'+sessionFile,archived='intents-done/'+sessionFile;
  const digest=own(before,active);
  return digest!==null&&own(before,archived)===null&&own(after,active)===null&&own(after,archived)===digest?digest:null;
}

function archivedManagedRecord(sessionFile,original,current,intent,proof){
  const prior=productJson(original),next=productJson(current);
  if(!prior||!next||!intent||prior.agentId!==intent.agentId||prior.acpSessionId!==intent.acpSessionId||
     sessionFile!==prior.acpSessionId+'.json'||!['recovery-missing','stopped','start-failed'].includes(prior.state)||
     next.state!=='archived'||next.nativeArchived!==true||typeof intent.activateRequest!=='string'||
     next.lastActivation!==intent.activateRequest)return false;
  const terminalAt=productUtcTime(next.terminalAt);
  return terminalAt>=proof?.startedAt&&terminalAt<=proof.endedAt&&
    equal(next,{...prior,state:'archived',nativeArchived:true,lastActivation:intent.activateRequest,terminalAt:next.terminalAt});
}

function mappingProgress(original,current){
  const prior=productJson(original,''),next=productJson(current,'');
  if(!next||next.v!==2||!object(next.mapping)||!Number.isSafeInteger(next.checkpoint)||
     !Number.isSafeInteger(next.pendingStart)||next.pendingStart<0||next.pendingStart>next.checkpoint||
     !Object.keys(next).every(key=>['v','mapping','checkpoint','pendingStart','identity'].includes(key))||
     (Object.hasOwn(next,'identity')&&typeof next.identity!=='string')||
     !Object.values(next.mapping).every(value=>typeof value==='string'))return false;
  if(original===null)return true;
  if(!prior||prior.v!==2||!object(prior.mapping)||!(next.checkpoint>=prior.checkpoint)||
     (prior.identity!==undefined&&next.identity!==prior.identity))return false;
  // Streaming resumes at pendingStart, with checkpoint as the fallback in older maps.
  const resume=Object.hasOwn(prior,'pendingStart')?prior.pendingStart:prior.checkpoint;
  if(!Number.isSafeInteger(resume)||resume<0||resume>prior.checkpoint||next.pendingStart<resume)return false;
  const retained=Object.entries(prior.mapping);
  const missing=retained.filter(([key])=>!Object.hasOwn(next.mapping,key)).length;
  // Streaming.save prunes the oldest entries once the map reaches its cap.
  if(missing&&(Object.keys(next.mapping).length!==2000||retained.slice(0,missing).some(([key])=>Object.hasOwn(next.mapping,key))))return false;
  return retained.slice(missing).every(([key,value])=>next.mapping[key]===value);
}

export function shutdownChanges(s,before,after,readBefore,readAfter,proof){
  const product=onlineProductChanges(s,before,after,readBefore,readAfter);
  const registrations=new Map();
  const transition=file=>{
    if(!registrations.has(file)){
      const oldDigest=own(before,file),newDigest=own(after,file);
      let result=null;
      if(oldDigest&&newDigest&&oldDigest!==newDigest){
        const original=readBefore(file,oldDigest),current=readAfter(file);
        if(hash(original)===oldDigest&&hash(current)===newDigest){
          const prior=productJson(original),next=productJson(current);
          if(sessionEnd(prior,next,proof))result=next;
        }
      }
      registrations.set(file,result);
    }
    return registrations.get(file);
  };
  return changes('registry',before,after,(file,prior,next)=>{
    if(file===leaseName)return next===null;
    if(file===requestName)return next===null&&prior===proof?.retiredStopRequestSha256;
    if(file==='native-mcp-status.json'||file==='native-mcp-context.json'){
      if(prior===null||next===null)return false;
      const original=readBefore(file,prior),current=readAfter(file);
      return hash(original)===prior&&hash(current)===next&&shutdownRootRecord(s,file,original,current,proof);
    }
    if(/^runs\/[a-zA-Z0-9_-]{1,128}\.json$/.test(file)||/^[a-zA-Z0-9_-]{1,128}\.json$/.test(file)){
      const row=transition(file);
      if(!row)return false;
      const terminal=row.terminalId+'.json',mirror='runs/'+row.runId+'.json';
      return (file===terminal||file===mirror)&&own(after,terminal)===own(after,mirror)&&
        equal(row,transition(file===terminal?mirror:terminal));
    }
    if(/^(?:intents|intents-done)\/terminal-[a-zA-Z0-9-]+\.json$/.test(file)){
      return product(file,prior,next)&&archiveMove(file.split('/')[1],before,after)!==null;
    }
    if(file.startsWith('interaction-owners/')||/^managed\/terminal-[a-zA-Z0-9-]+\.json$/.test(file)||
       /^streams\/mapping-[a-zA-Z0-9_-]+\.json$/.test(file)||
       /^launch\/[a-zA-Z0-9_.-]+\.(?:start-registration|exit)\.json$/.test(file)){
      if(!product(file,prior,next))return false;
      const original=prior===null?null:readBefore(file,prior),current=next===null?null:readAfter(file);
      if(hash(original)!==prior||hash(current)!==next)return false;
      if(file.startsWith('interaction-owners/'))return closedInteractionOwner(file,original,current,proof);
      if(file.startsWith('streams/'))return mappingProgress(original,current);
      if(file.startsWith('managed/')){
        const sessionFile=file.split('/')[1],intentSha=archiveMove(sessionFile,before,after);
        if(intentSha===null)return false;
        const intent=readBefore('intents/'+sessionFile,intentSha);
        return hash(intent)===intentSha&&archivedManagedRecord(sessionFile,original,current,productJson(intent),proof);
      }
      if(file.endsWith('.start-registration.json'))return stagedSessionEnd(file,original,current,proof);
      const jobName=file.replace(/\.exit\.json$/,'.json'),jobDigest=own(before,jobName);
      if(jobDigest===null||jobDigest!==own(after,jobName)||!product(jobName,jobDigest,jobDigest))return false;
      const job=readBefore(jobName,jobDigest);
      return hash(job)===jobDigest&&launcherExit(s,file,original,current,proof,productJson(job));
    }
    if(!file.includes('/')&&!/\.ndjson(?:\.1)?$/.test(file))return false;
    if(!product(file,prior,next))return false;
    if(!file.endsWith('.ndjson')&&!file.endsWith('.ndjson.1'))return true;
    if(next===null)return false;
    if(prior===null)return true;
    const prefix=readBefore(file,prior),current=readAfter(file);
    return hash(prefix)===prior&&hash(current)===next&&current.length>prefix.length&&current.subarray(0,prefix.length).equals(prefix);
  });
}

function retireStopRequest(s,request,stale,checkInputs){
  const dir=path.join(s.evidence,'active-stop-request');
  noLinks(dir);
  fs.mkdirSync(dir);
  const moved=path.join(dir,requestName);
  const journal={version:1,fingerprint:specHash(s),...stale.proof};
  save(path.join(dir,'prepared.json'),journal);
  checkInputs();
  fs.renameSync(request,moved);
  noLinks(moved);
  if(fs.lstatSync(request,{throwIfNoEntry:false})||hash(raw(moved))!==stale.proof.sha256)fail('ACTIVE_STOP_CHANGED');
  const receipt=path.join(dir,'moved.json');
  save(receipt,journal);
  return ()=>{
    noLinks(moved);
    noLinks(receipt);
    if(hash(raw(moved))!==stale.proof.sha256||!equal(read(receipt),journal))fail('ACTIVE_STOP_CHANGED');
    return stale.proof.sha256;
  };
}

async function stop(s,expectedShutdownSha){
  const captured=shutdownBaseline(s),{baseline,baselineSha256}=captured,before=baseline.snapshot;
  const requestedAt=verifyPaseoShutdown(s,captured,expectedShutdownSha);
  const lease=path.join(s.registry,leaseName),request=path.join(s.registry,requestName);
  const running=writers(s);
  let verifyRetirement;
  if(running.length){
    if(running.length!==1||running[0].kind!=='coordinator')fail('ACTIVE_WRITER_PRESENT');
    noLinks(lease);
    const leaseBytes=raw(lease),lock=leaseBytes===null?null:JSON.parse(leaseBytes.toString('utf8').replace(/^\uFEFF/,''));
    const owner=coordinatorIdentity(lock,running[0]);
    if(!equal(owner,baseline.owner)||!equal(processIdentity(owner.pid),{pid:owner.pid,createdAt:owner.createdAt,commandSha256:owner.commandSha256})||
       hash(leaseBytes)!==own(before.registry,leaseName))fail('ACTIVE_COORDINATOR_IDENTITY');
    const stale=readStopRequest(request,owner.tokenSha256);
    if(!equal(stale.proof,baseline.staleStopRequest??null)||
       own(before.registry,requestName)!==(stale.proof?.sha256??null))fail('ACTIVE_STOP_CHANGED');
    const checkLease=()=>{
      noLinks(lease);
      if(!equal(raw(lease),leaseBytes))fail('ACTIVE_STOP_CHANGED');
    };
    const checkInputs=()=>{
      checkLease();
      if(!equal(readStopRequest(request,owner.tokenSha256).proof,stale.proof))fail('ACTIVE_STOP_CHANGED');
    };
    const data=Buffer.from(JSON.stringify({token:lock.token}));
    const temp=path.join(s.registry,'.active-stop-'+randomUUID());
    fs.writeFileSync(temp,data,{flag:'wx'});
    let published=false;
    try{
      if(stale.proof){
        verifyRetirement=retireStopRequest(s,request,stale,checkInputs);
        checkLease();
      }else checkInputs();
      fs.linkSync(temp,request);
      published=true;
      fs.unlinkSync(temp);
      const until=Date.now()+stopBudgetMs(s);
      while(Date.now()<until){
        const current=writers(s);
        if(!current.length&&!fs.existsSync(lease))break;
        if(current.some(row=>row.kind!=='coordinator'||!equal(processProof(row),processProof(running[0]))))fail('ACTIVE_WRITER_PRESENT');
        await new Promise(resolve=>setTimeout(resolve,500));
      }
      if(writers(s).length||processIdentity(owner.pid)?.createdAt===owner.createdAt||fs.existsSync(lease))fail('ACTIVE_STOP_TIMEOUT');
    }finally{
      if(fs.existsSync(temp))fs.unlinkSync(temp);
      if(published){
        noLinks(request);
        if(!equal(raw(request),data))fail('ACTIVE_STOP_CHANGED');
        fs.unlinkSync(request);
      }
    }
  }
  if(writers(s).length||fs.lstatSync(lease,{throwIfNoEntry:false})||
     fs.lstatSync(request,{throwIfNoEntry:false}))fail('ACTIVE_WRITER_PRESENT');
  const after=snapshot(s);
  const differences=[
    ...outsideRegistry(s,before,after),
    ...changes('privateRoot',before.privateRoot,after.privateRoot),
    ...shutdownChanges(s,before.registry,after.registry,(_,digest)=>raw(path.join(objects(s),digest)),name=>raw(path.join(s.registry,name)),
      {...baseline.owner,processCreated:baseline.processCreated,startedAt:baseline.startedAt,requestedAt,endedAt:Date.now(),
        retiredStopRequestSha256:verifyRetirement?.(),
        modifiedAt:name=>fs.lstatSync(path.join(s.registry,name)).mtimeMs})
  ];
  refuse('ACTIVE_SHUTDOWN_DIFFERENCE',differences);
  if(writers(s).length||!equal(after,snapshot(s)))fail('ACTIVE_BASELINE_CHANGED');
  const currentB0=shutdownBaseline(s);
  if(currentB0.baselineSha256!==baselineSha256)fail('ACTIVE_BASELINE_CHANGED');
  verifyPaseoShutdown(s,currentB0,expectedShutdownSha);
  save(record(s,'active-baseline'),{version:1,fingerprint:specHash(s),start:'active',snapshot:after});
  return {ok:true,phase:'active-B'};
}

function externalState(s,files){
  const prefix=path.relative(s.state,s.registry).split(path.sep).join('/')+'/';
  return Object.fromEntries(Object.entries(files).filter(([name])=>!name.startsWith(prefix)));
}

function outsideRegistry(s,before,after,allow=()=>false){
  return [
    ...changes('install',before.install,after.install,(name,prior,next)=>allow(path.join(s.install,name),prior,next)),
    ...changes('state',externalState(s,before.state),externalState(s,after.state),(name,prior,next)=>allow(path.join(s.state,name),prior,next)),
    ...changes('config',{config:before.config},{config:after.config},(_,prior,next)=>allow(s.config,prior,next)),
    ...changes('settings',{settings:before.settings},{settings:after.settings},(_,prior,next)=>allow(s.settings,prior,next))
  ];
}

function tlsAddition(s,tx,current){
  const ref=tx?.tls?.nativeMcpTlsRef;
  if(!tx?.tls)return {};
  if(!uuid.test(ref?.id??'')||ref.kind!=='registry-tls'||ref.version!==1)fail('ACTIVE_TLS_JOURNAL_INVALID');
  const prefix=ref.id+'/', file=prefix+'record.json';
  if(own(current,file)!==ref.sha256||hash(raw(path.join(s.privateRoot,file)))!==ref.sha256)fail('ACTIVE_TLS_JOURNAL_MISMATCH');
  const row=read(path.join(s.privateRoot,file));
  if(row?.version!==1||row.kind!==ref.kind||row.id!==ref.id)fail('ACTIVE_TLS_JOURNAL_MISMATCH');
  const files={[file]:ref.sha256,[prefix+'key.pem']:row.materials?.keySha256,
    [prefix+'cert.pem']:row.materials?.certSha256,[prefix+'ca.pem']:row.materials?.caSha256};
  if(Object.entries(files).some(([name,digest])=>!digest||own(current,name)!==digest))fail('ACTIVE_TLS_JOURNAL_MISMATCH');
  return files;
}

export function verifyActiveScope(s,{restored=false,initial=false,isolatingPrivate={}}={}){
  const baseline=activeBaseline(s);
  if(!baseline)fail('ACTIVE_BASELINE_INVALID');
  const tx=read(record(s,'transaction')),before=baseline.snapshot,current=snapshot(s);
  if(tx&&(tx.specHash!==sha(JSON.stringify(s,null,2)+'\n')||!Array.isArray(tx.ops)))fail('ACTIVE_JOURNAL_INVALID');
  if(initial&&tx)fail('ACTIVE_TRANSACTION_EXISTS');
  const privateFiles=tlsAddition(s,tx,current.privateRoot), journal=new Map();
  if(!restored&&!initial&&tx){
    for(const op of tx.ops){
      const key=canonicalPath(op.file), previous=journal.get(key);
      if(!['applied','prepared','undone'].includes(op.status))fail('ACTIVE_JOURNAL_STATUS');
      if(op.status==='undone')continue;
      if(previous&&!previous.includes(op.before))fail('ACTIVE_JOURNAL_SEQUENCE');
      journal.set(key,op.status==='applied'?[op.after]:[op.before,op.after]);
    }
  }
  const differences=[
    ...outsideRegistry(s,before,current,(file,_,next)=>journal.get(canonicalPath(file))?.includes(next)),
    ...changes('privateRoot',before.privateRoot,current.privateRoot,(file,prior,next)=>prior===null&&next!==null&&
      (own(privateFiles,file)===next||own(isolatingPrivate,file)===next)),
    ...(restored||initial?changes('registry',before.registry,current.registry):[])
  ];
  refuse('ACTIVE_BASELINE_DIFFERENCE',differences);
  if((restored||initial)&&(writers(s).length||!equal(current,snapshot(s))))fail('ACTIVE_BASELINE_CHANGED');
  return {ok:true,phase:restored?'active-restored':initial?'active-B-checked':'active-rollback-scope'};
}

async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{spec:{type:'string'},names:{type:'string'},
    rehearsal:{type:'boolean'},'shutdown-sha256':{type:'string'}}});
  if(positionals.length!==1||!path.isAbsolute(values.spec??'')||!path.isAbsolute(values.names??''))fail('ACTIVE_BASELINE_USAGE');
  const s=read(values.spec);
  validate(s,{rehearsal:values.rehearsal,existingServerNames:read(values.names)});
  switch(positionals[0]){
    case 'identify':{
      const start=await inspectSwitchStart(s);
      return {ok:true,start,...(start==='active'?{owner:identify(s)}:{})};
    }
    case 'capture':return capture(s);
    case 'request-paseo-shutdown':return requestPaseoShutdown(s);
    case 'stop':return stop(s,values['shutdown-sha256']);
    case 'initial':return verifyActiveScope(s,{initial:true});
    case 'check':return verifyActiveScope(s);
    case 'verify':return verifyActiveScope(s,{restored:true});
    default:fail('ACTIVE_BASELINE_USAGE');
  }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(await main()));}
  catch(error){
    console.log(JSON.stringify({ok:false,code:error.code??'ACTIVE_BASELINE_FAILED',differences:error.differences}));
    process.exitCode=1;
  }
}
