import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomBytes} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {withNativeAdmissionRecord,withNativeCliAdmission} from './native-run-guard.mjs';
const SELF=pathToFileURL(fileURLToPath(import.meta.url)).href,ENV='TERMINAL_CHAT_CLI_ADMISSION',PROTOCOL='paseo-native-admission-v1';
const methods=['sendAgentMessage','sendRequest','sendSessionPayload','waitForFinish','close'];
const adapterFiles={runGuard:fileURLToPath(new URL('./native-run-guard.mjs',import.meta.url)),lease:fileURLToPath(new URL('./terminal-lease.mjs',import.meta.url))};
const digest=value=>createHash('sha256').update(value).digest('hex');
function fileHash(file){
 // Electron normally interprets an .asar path as its virtual directory. Hash
 // the physical archive bytes, then restore the process-local reader mode.
 const previous=process.noAsar;try{if(/\.asar$/i.test(file))process.noAsar=true;return digest(fs.readFileSync(file));}
 finally{if(previous===undefined)delete process.noAsar;else process.noAsar=previous;}
}
function fail(code,message){throw Object.assign(new Error(message),{code});}
function check(ok,message){if(!ok)fail('NATIVE_CLI_OBSERVER_INVALID',message);}
function validatePin(command,pin){
 check(pin?.version===1&&path.isAbsolute(pin.clientModule??'')&&path.isAbsolute(pin.hostModule??''),'Pinned CLI observer descriptor required');
 check(fs.realpathSync(command.program)===pin.program&&JSON.stringify(command.prefixArgs??command.args)===JSON.stringify(pin.prefixArgs),'CLI executable/prefix differs from pin');
 check(pin.observerSha256===fileHash(fileURLToPath(SELF)),'Observer implementation differs from pin');
 for(const [name,file] of Object.entries(adapterFiles))check(pin.adapterSha256?.[name]===fileHash(file),'Admission adapter implementation differs from pin');
 for(const entry of pin.files)check(fileHash(entry.path)===entry.sha256,'CLI code hash differs from pin');
}
const expectedProof=pin=>Object.fromEntries(['moduleURL','factoryURL','clientImporterURL','nodeVersion','electronVersion','clientVersion','cliVersion','methods'].map(k=>[k,pin[k]]));
async function inspectModules(config){
 const moduleURL=pathToFileURL(fs.realpathSync(config.clientModule)).href;
 const importer=fs.realpathSync(config.cliClientModule),specifier=config.factorySpecifier;
 check(typeof specifier==='string'&&fs.readFileSync(importer,'utf8').includes(specifier),'CLI factory importer differs from pin');
 const factoryPath=createRequire(pathToFileURL(importer)).resolve(specifier);
 check(fs.realpathSync(factoryPath)===fs.realpathSync(config.hostModule),'Actual CLI importer resolves a different client factory');
 const {DaemonClient}=await import(moduleURL),{createHostClient}=await import(pathToFileURL(config.hostModule).href);
 check(typeof DaemonClient==='function'&&typeof createHostClient==='function','Pinned client exports missing');
 const sample=createHostClient('ws://127.0.0.1:9/ws',{clientId:'native-admission-preflight',transportFactory:()=>{throw Error('Preflight must not connect');}});
 check(Object.getPrototypeOf(sample)===DaemonClient.prototype,'CLI factory does not use the pinned client class');
 await sample.close();
 const hashes=Object.fromEntries(methods.map(name=>{check(typeof DaemonClient.prototype[name]==='function','Pinned method missing');return [name,digest(DaemonClient.prototype[name].toString())];}));
 const version=file=>{try{return JSON.parse(fs.readFileSync(path.resolve(path.dirname(file),'../package.json'),'utf8')).version??null;}catch{return null;}};
 return {DaemonClient,proof:{moduleURL,factoryURL:pathToFileURL(fs.realpathSync(factoryPath)).href,clientImporterURL:pathToFileURL(importer).href,nodeVersion:process.versions.node,electronVersion:process.versions.electron??null,clientVersion:version(config.clientModule),cliVersion:version(config.cliEntry),methods:hashes}};
}
export async function captureNativeCliPin({program,args,clientModule,hostModule,factorySpecifier='@getpaseo/client/node',files=[]},{env=process.env,timeoutMs=10000}={}){
 if(process.versions.electron)fail('NATIVE_CLI_CAPTURE_REQUIRES_SYSTEM_NODE','CLI deployment pin capture requires a system Node parent; the factory probe and actual CLI may still run in Electron Node mode');
 check(!env.NODE_OPTIONS,'Unpinned NODE_OPTIONS are not permitted during CLI pin capture');
 if(/^paseo(?:\.exe)?$/i.test(path.basename(program)))check(env.ELECTRON_RUN_AS_NODE==='1','Paseo executable requires explicit Electron Node mode');
 const marker=args.indexOf('node-script'),cliEntry=marker>=0?args[marker+1]:args.find(a=>path.isAbsolute(a));
 check(path.isAbsolute(cliEntry??''),'Pinned CLI entry script required');
 const cliClientModule=/[\\/]@getpaseo[\\/]cli[\\/]dist[\\/]index\.js$/.test(cliEntry)?path.join(path.dirname(cliEntry),'utils/client.js'):cliEntry;
 const targets=new Set([fs.realpathSync(program),...files,clientModule,hostModule,cliClientModule]);
 for(const arg of args){let value=arg;try{if(value.startsWith('file:'))value=fileURLToPath(value);}catch{}if(path.isAbsolute(value))targets.add(value);}
 const ordinary=new Set();for(const target of targets){const match=target.match(/^(.*?\.asar)(?:[\\/]|$)/);ordinary.add(match?match[1]:target);}
 const hashes=[...ordinary].map(p=>{
  let stat;try{stat=fs.statSync(p);}catch{fail('NATIVE_CLI_PIN_FILE_INVALID','Every declared CLI pin input must be an existing physical file');}
  if(!stat.isFile())fail('NATIVE_CLI_PIN_FILE_INVALID','Every declared CLI pin input must be a physical file; directories cannot be silently omitted');
  return {path:fs.realpathSync(p),sha256:fileHash(p)};
 });
 const config={clientModule,hostModule,cliEntry,cliClientModule,factorySpecifier};
 const proof=await new Promise((resolve,reject)=>{
  const code=`import {probeNativeCliPin} from ${JSON.stringify(SELF)};await probeNativeCliPin(${JSON.stringify(config)});`;
  const child=spawn(program,['--input-type=module','--eval',code],{env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});let stderr='',received=false;child.stderr.on('data',d=>stderr+=d);
  const timer=setTimeout(()=>{child.kill();reject(Error('CLI pin probe timed out'));},timeoutMs);
  child.once('error',e=>{clearTimeout(timer);reject(e);});
  child.on('message',m=>{if(m?.protocol===PROTOCOL&&m.type==='pin'&&m.pid===child.pid){received=true;clearTimeout(timer);resolve(m.proof);}});
  child.once('close',code=>{clearTimeout(timer);if(code!==0||!received)reject(Error('CLI pin probe failed: '+stderr));});
 });
 for(const entry of hashes)check(fileHash(entry.path)===entry.sha256,'CLI code changed during pin capture');
 return {version:1,observerSha256:fileHash(fileURLToPath(SELF)),adapterSha256:Object.fromEntries(Object.entries(adapterFiles).map(([name,file])=>[name,fileHash(file)])),program:fs.realpathSync(program),prefixArgs:[...args],...config,files:hashes,...proof};
}
export async function probeNativeCliPin(config){
 const {proof}=await inspectModules(config);check(!!process.send,'Pin probe requires private IPC');
 await new Promise((resolve,reject)=>process.send({protocol:PROTOCOL,type:'pin',pid:process.pid,proof},e=>e?reject(e):resolve()));process.disconnect();
}
function spawnObserver({command,pin,env,cwd,attemptId,agentId,update,prepareRequest,assertRequest,signal,timeoutMs,stdio}){
 const nonce=randomBytes(32).toString('hex'),config={pin,attemptId,nonce,parentPid:process.pid,agentId};
 let child,ready=false,authorized=false,requestIdentity=null,terminal=null,acknowledged=false,failed=false,timer,admitResolve,admitReject,exitResolve;
 let requestClaimed=false,requestTask=null,pendingOutcome=null;
 const admission=new Promise((r,j)=>{admitResolve=r;admitReject=j;}),completion=new Promise(r=>exitResolve=r);
 const deliver=(kind,value)=>{if(requestTask){pendingOutcome??={kind,value};return;}if(kind==='resolve')admitResolve(value);else admitReject(value);};
 const send=type=>{if(child.connected)try{child.send({protocol:PROTOCOL,type,attemptId,nonce},e=>{if(e&&!terminal&&!failed)abort('NATIVE_CLI_IPC_LOST');});}catch{if(!terminal&&!failed)abort('NATIVE_CLI_IPC_LOST');}};
 const abort=code=>{if(failed)return;failed=true;clearTimeout(timer);send('abort');child?.unref();child?.channel?.unref();
  // Only a verified ready observer plus an unpublished request-ack proves no
  // business writer was authorized. A PID/parent exit is never that proof.
  if(ready&&!authorized){terminal={kind:'not-started',errorCode:code};deliver('resolve',terminal);}
  else deliver('reject',Object.assign(new Error(code+'; CLI admission unknown; do not retry automatically'),{code}));
 };
 const confirm=()=>{check(terminal,'No terminal admission evidence');acknowledged=true;send('settled');};
 child=spawn(command.program,['--import',SELF,...command.prefixArgs,...command.userArgs],{cwd,env:{...env,[ENV]:JSON.stringify(config)},stdio:[...(typeof stdio==='string'?[stdio,stdio,stdio]:stdio??['inherit','inherit','inherit']),'ipc'],windowsHide:true,detached:true});
 timer=setTimeout(()=>abort('NATIVE_CLI_ADMISSION_TIMEOUT'),timeoutMs);
 child.once('error',e=>{clearTimeout(timer);if(child.pid===undefined&&!authorized&&!terminal){terminal={kind:'not-started'};deliver('resolve',terminal);}else abort('NATIVE_CLI_START_FAILED');exitResolve({code:1,error:e});});
 child.on('message',m=>{
  if(failed)return;
  try{
   check(m?.protocol===PROTOCOL&&m.attemptId===attemptId&&m.nonce===nonce&&m.pid===child.pid,'Unexpected private CLI IPC identity');
   if(m.type==='ready'){
    check(!ready&&m.parentPid===process.pid&&JSON.stringify(m.proof)===JSON.stringify(expectedProof(pin)),'CLI hook preflight failed');ready=true;send('go');return;
   }
   check(ready,'CLI action before hook readiness');
   if(m.type==='request'){
    check(!requestClaimed&&!authorized&&!terminal&&typeof m.requestId==='string'&&typeof m.messageId==='string','Invalid/duplicate CLI request');
    requestClaimed=true;requestIdentity={requestId:m.requestId,messageId:m.messageId};
    const commit=()=>{if(failed||terminal)return;validatePin(command,pin);assertRequest?.();update({requestId:m.requestId,clientMessageId:m.messageId});authorized=true;send('request-ack');};
    if(!prepareRequest){commit();return;}
    // Claim synchronously before any await. Keep the recovery lease until local
    // preparation drains, including timeout/cancel/child-close failure paths.
    const task=Promise.resolve().then(()=>prepareRequest()).then(commit).catch(e=>abort(e.code??'NATIVE_CLI_REQUEST_REJECTED'));requestTask=task;
    void task.finally(()=>{if(requestTask===task){requestTask=null;const outcome=pendingOutcome;pendingOutcome=null;if(outcome)deliver(outcome.kind,outcome.value);}});return;
   }
   if(m.type==='admitted'||m.type==='rejected'){
    check(authorized&&m.requestId===requestIdentity.requestId&&m.messageId===requestIdentity.messageId,'Admission without the authorized request');
    const value={kind:m.type,requestId:m.requestId,messageId:m.messageId,status:m.status??null};
    if(terminal){check(JSON.stringify(terminal)===JSON.stringify(value),'Conflicting duplicate admission IPC');if(acknowledged)send('settled');return;}
    terminal=value;clearTimeout(timer);deliver('resolve',value);return;
   }
   if(m.type==='unknown'){abort('NATIVE_SEND_RESULT_UNKNOWN');return;}
   fail('NATIVE_CLI_OBSERVER_INVALID','Unexpected CLI observer event');
  }catch(e){abort(e.code??'NATIVE_CLI_OBSERVER_INVALID');}
 });
 child.once('disconnect',()=>{if(!terminal&&authorized)abort('NATIVE_CLI_IPC_LOST');});
 child.once('close',(code,signal)=>{
  cancel?.removeEventListener('abort',onAbort);clearTimeout(timer);if(!terminal&&!failed){if(ready&&!authorized){terminal={kind:'not-started'};deliver('resolve',terminal);}else abort(authorized?'NATIVE_SEND_RESULT_UNKNOWN':'NATIVE_CLI_START_FAILED');}
  exitResolve({code:terminal?.errorCode?(code||1):(code??1),signal});
 });
 const cancel=signal,onAbort=()=>{if(!terminal)abort('NATIVE_CLI_CANCELLED');};cancel?.addEventListener('abort',onAbort,{once:true});if(cancel?.aborted)onAbort();
 try{update({childPid:child.pid??null});}catch{abort('NATIVE_RUN_RECEIPT_WRITE_FAILED');}
 return {admission,completion,confirm,abort};
}
export async function runObservedNativeCli({directory,sessionId,identity,assertCurrent,command,pin,env,cwd,timeoutMs=30000,waitMs=12000,stdio,signal,admission}){
 check(Number.isFinite(timeoutMs)&&timeoutMs>0,'A positive admission deadline is required');
 if(env.NODE_OPTIONS)fail('NATIVE_CLI_OBSERVER_INVALID','NODE_OPTIONS must be explicitly cleared for the pinned CLI subprocess');
 if(pin?.electronVersion||/^paseo(?:\.exe)?$/i.test(path.basename(command.program)))check(env.ELECTRON_RUN_AS_NODE==='1','Pinned Electron CLI requires explicit Node mode');
 validatePin(command,pin);let execution;
 try{
  const observe=async({attemptId,update,prepareRequest,assertRequest})=>{execution=spawnObserver({command,pin,env,cwd,attemptId,agentId:identity.agentId,update,prepareRequest,assertRequest,signal,timeoutMs,stdio});return execution.admission;};
  const result=await (admission?withNativeCliAdmission(admission,observe):withNativeAdmissionRecord({directory,sessionId,identity,assertCurrent,waitMs},observe));
  if(result.evidence.kind!=='not-started')execution.confirm();
  const exit=await execution.completion;return {...exit,receipt:result.receipt};
 }catch(e){execution?.abort('NATIVE_RUN_RECEIPT_WRITE_FAILED');throw e;}
}
async function installObserver(config){
 check(process.send&&process.connected&&process.ppid===config.parentPid,'Private CLI parent IPC required');
 const {pin,attemptId,nonce}=config;validatePin({program:process.execPath,args:pin.prefixArgs},pin);
 const {DaemonClient,proof}=await inspectModules(pin);check(JSON.stringify(proof)===JSON.stringify(expectedProof(pin)),'CLI method/module identity differs from pin');
 let stage='startup',used=false,request=null,wireSent=false,goResolve,ackResolve,settleResolve;
 const go=new Promise(r=>goResolve=r);
 const transmit=message=>new Promise((resolve,reject)=>{if(!process.connected)return reject(Error('CLI parent IPC disconnected'));process.send({protocol:PROTOCOL,attemptId,nonce,pid:process.pid,...message},e=>e?reject(e):resolve());});
 const waiting=new Set();
 const stopped=()=>{stage='stopped';for(const reject of waiting)reject(Error('CLI parent IPC disconnected; no additional writes permitted'));waiting.clear();process.channel?.unref();goResolve();};
 process.on('disconnect',stopped);
 process.on('message',m=>{
  if(m?.protocol!==PROTOCOL||m.attemptId!==attemptId||m.nonce!==nonce)return stopped();
  if(m.type==='go'&&stage==='startup'){stage='ready';process.channel?.unref();goResolve();}
  else if(m.type==='request-ack'&&stage==='request'){stage='sending';ackResolve?.();}
  else if(m.type==='settled'&&['admitted','rejected'].includes(stage)){settleResolve?.();}
  else if(m.type==='abort')stopped();
 });
 const awaitAck=(slot,event)=>new Promise((resolve,reject)=>{process.channel?.ref();waiting.add(reject);const done=()=>{waiting.delete(reject);process.channel?.unref();resolve();};if(slot==='request')ackResolve=done;else settleResolve=done;transmit(event).catch(e=>{waiting.delete(reject);process.channel?.unref();reject(e);});});
 const originals=Object.fromEntries(methods.map(name=>[name,DaemonClient.prototype[name]]));
 const replace=(name,value)=>Object.defineProperty(DaemonClient.prototype,name,{value,writable:false,configurable:false});
 replace('sendRequest',async function(params){
  if(params.message.type==='send_agent_message_request'){
   check(stage==='invoking'&&!request,'Additional native CLI writes are forbidden');
   const m=params.message;check(m.sourceAgentId===config.agentId&&typeof m.messageId==='string','CLI source identity/request ID mismatch');request={requestId:m.requestId,messageId:m.messageId};stage='request';
   await awaitAck('request',{type:'request',...request});check(stage==='sending'&&process.connected,'CLI send was not authorized');
   try{const response=await Reflect.apply(originals.sendRequest,this,[params]);if(response.accepted===false){stage='rejected';await awaitAck('settled',{type:'rejected',...request});}return response;}
   catch(e){if(stage!=='rejected')await transmit({type:'unknown'}).catch(()=>{});throw e;}
  }
  check(stage==='admitted'&&params.message.type==='wait_for_finish_request','Only the original post-admission wait is permitted');
  return Reflect.apply(originals.sendRequest,this,[params]);
 });
 replace('sendSessionPayload',function(message){
  if(message.type==='send_agent_message_request'){check(stage==='sending'&&process.connected&&!wireSent&&message.requestId===request?.requestId&&message.messageId===request?.messageId,'CLI write outside authorized request');wireSent=true;}
  else check(stage==='admitted'&&message.type==='wait_for_finish_request','Post-admission native CLI write blocked');
  return Reflect.apply(originals.sendSessionPayload,this,[message]);
 });
 replace('sendAgentMessage',async function(...args){
  check(stage==='ready'&&!used&&process.connected,'Repeated CLI send forbidden');used=true;stage='invoking';
  try{const receipt=await Reflect.apply(originals.sendAgentMessage,this,args);check(stage==='sending'&&wireSent&&request,'Original send did not produce a verified admission');stage='admitted';await awaitAck('settled',{type:'admitted',...request,status:receipt.deliveryStatus??null});check(stage==='admitted','CLI parent lost before admission acknowledgement');return receipt;}
  catch(e){if(!['rejected','admitted'].includes(stage))await transmit({type:'unknown'}).catch(()=>{});throw e;}
 });
 await transmit({type:'ready',parentPid:process.ppid,proof});await go;check(stage==='ready','CLI hook was not enabled by parent');
}
if(process.env[ENV]){const config=JSON.parse(process.env[ENV]);delete process.env[ENV];await installObserver(config);}
