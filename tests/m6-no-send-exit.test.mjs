import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {createRequire,syncBuiltinESMExports} from 'node:module';
import {getEventListeners,once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {root,cleanupRoot,fixture,until,barrier,pause,alive,ownCleanup,send} from './m6-cli-phases-fixture.mjs';
import {captureNativeCliPin,runObservedNativeCli} from '../stage/terminal-chat/native-cli-admission.mjs';
import {nativeRunStatus,assertNativeRunChangeAllowed} from '../stage/terminal-chat/native-run-guard.mjs';
import {nativeIdentity,prepareNativeCli} from '../stage/terminal-chat/native-identity.mjs';

const evidence=[],cp=createRequire(import.meta.url)('node:child_process'),usage='usage: paseo send 帮助\r\n尾行\n',errors='argument error 中文\n';
const check=(name,work)=>test(name,{timeout:12000},work);
async function cleanup(f){await pause(150);await ownCleanup(f);} // Let bounded library cleanup run before the Windows command-line identity check.
function tap(f,callback){const original=cp.spawn;let restored=false;const restore=()=>{if(!restored){cp.spawn=original;syncBuiltinESMExports();restored=true;}};cp.spawn=function(program,args,options){const child=Reflect.apply(original,this,[program,args,options]);if(args.includes(f.entry)){restore();callback(child);}return child;};syncBuiltinESMExports();return restore;}
async function repin(f){const source=fs.readFileSync(f.entry,'utf8');if(!source.includes('./fixture-host.mjs'))fs.writeFileSync(f.entry,"import {createHostClient} from './fixture-host.mjs';\n"+source);f.runtime.pin=await captureNativeCliPin({program:f.cli.program,args:f.cli.args,clientModule:f.runtime.pin.clientModule,hostModule:f.runtime.pin.hostModule,factorySpecifier:'./fixture-host.mjs'});f.cli.admissionPin=f.runtime.pin;}
async function noSend(body){const f=await fixture('no-send');fs.writeFileSync(f.entry,`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(f.entered)},JSON.stringify({pid:process.pid,at:Date.now()}));${body}`);await repin(f);return f;}
const observed=(f,extra={})=>runObservedNativeCli({...f.context,identity:f.identity,assertCurrent:()=>{},command:{...f.runtime.command,userArgs:['send','--help']},pin:f.runtime.pin,env:f.runtime.env,cwd:f.directory,stdio:f.runtime.stdio,timeoutMs:f.runtime.timeoutMs,...extra});
const sender=f=>send(f,['send','--help']);
async function parentResult(child,ms=6000){const stdout=[],stderr=[];child.stdout?.on('data',c=>stdout.push(c));child.stderr?.on('data',c=>stderr.push(c));const timer=setTimeout(()=>child.kill('SIGKILL'),ms);try{const [code,signal]=await once(child,'close');return {code,signal,stdout:Buffer.concat(stdout),stderr:Buffer.concat(stderr)};}finally{clearTimeout(timer);}}
function jobFor(f){const job={registry:f.directory,state:'running',agentId:f.identity.agentId,acpSessionId:f.identity.sessionId,runId:f.identity.runId,epoch:f.identity.epoch,workspaceId:'project',terminalWorkspaceId:'hidden',cwd:f.directory,url:'ws://127.0.0.1:9/ws',paseoCli:{program:f.cli.program,args:f.cli.args,admissionPin:f.runtime.pin},env:{NODE_OPTIONS:'',NATIVE_READY_MARKER:f.readySent}};job.nativeIdentity=nativeIdentity({binding:job,daemonEnv:{PASEO_AGENT_ID:job.agentId,PASEO_WORKSPACE_ID:job.workspaceId,PASEO_AGENT_CWD:job.cwd},url:job.url});return job;}

for(const code of [0,2])for(const mode of ['standalone','generated'])check(`${mode} OS parent preserves no-send exit ${code} and stdout/stderr bytes`,async()=>{
 const f=await noSend(`fs.writeSync(1,${JSON.stringify(usage)});fs.writeSync(2,${JSON.stringify(code?errors:'')});process.exitCode=${code};`);let command;
 if(mode==='generated'){const job=jobFor(f);fs.mkdirSync(f.file('managed'));fs.writeFileSync(path.join(f.file('managed'),f.identity.sessionId+'.json'),JSON.stringify(job));const file=f.file('job.json');fs.writeFileSync(file,JSON.stringify(job));command=JSON.parse(fs.readFileSync(path.join(prepareNativeCli(job,file),'paseo-command.json'),'utf8'));}
 else{const file=f.file('parent.mjs'),config=f.file('config.json');fs.writeFileSync(config,JSON.stringify({...f.context,identity:f.identity,command:{...f.runtime.command,userArgs:['send','--help']},pin:f.runtime.pin,cwd:f.directory,timeoutMs:2500}));fs.writeFileSync(file,`import fs from 'node:fs';import {runObservedNativeCli} from ${JSON.stringify(new URL('../stage/terminal-chat/native-cli-admission.mjs',import.meta.url).href)};const c=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));async function run(){try{const r=await runObservedNativeCli({...c,env:{...process.env,NODE_OPTIONS:'',PASEO_AGENT_ID:c.identity.agentId},assertCurrent:()=>{}});if(r.error)console.error(r.error.code);process.exitCode=r.code;}catch(e){console.error(e.code);process.exitCode=1;}}run();`);command={program:process.execPath,args:[file,config],env:{}};}
 const result=await parentResult(spawn(command.program,[...command.args,'send','--help'],{env:{...process.env,...command.env},stdio:['ignore','pipe','pipe']}));assert.equal(result.code,code,result.stderr.toString());assert.deepEqual(result.stdout,Buffer.from(usage));assert.deepEqual(result.stderr,Buffer.from(code?errors:''));const r=nativeRunStatus(f.context)[0];assert.equal(r.result,'not-started');assert.equal(r.errorCode,undefined);assert.equal(r.requestId,undefined);assert.equal(alive(r.childPid),false);assert.equal(fs.existsSync(f.wire),false);evidence.push({kind:mode,code:result.code,stdout:result.stdout.toString('base64'),stderr:result.stderr.toString('base64'),receipt:r,childAlive:false});
});

for(const order of ['exit','close'])check(`normal no-send code survives ${order} before delayed/duplicate disconnect callbacks`,async()=>{
 const f=await noSend(`fs.writeSync(1,${JSON.stringify(usage)});process.exitCode=2;`),out=f.file('ordered.stdout'),fd=fs.openSync(out,'w');let flushed=false;
 const restore=tap(f,c=>{const emit=c.emit;let pending;c.emit=function(type,...args){if(type==='disconnect'&&!flushed){pending=args;return true;}const result=Reflect.apply(emit,this,[type,...args]);if(type===order&&pending){flushed=true;Reflect.apply(emit,this,['disconnect',...pending]);Reflect.apply(emit,this,['disconnect',...pending]);}return result;};});
 try{const r=await observed(f,{stdio:['ignore',fd,'ignore']});assert.equal(r.code,2);assert.equal(r.error,undefined);assert.equal(r.receipt.errorCode,undefined);assert.equal(flushed,true);assert.equal(fs.readFileSync(out,'utf8'),usage);}finally{restore();fs.closeSync(fd);await cleanup(f);}
});

check('disconnect stops new go/ack immediately, revokes proof and fails a live zero-request child after the window',async()=>{
 const f=await noSend('process.disconnect();await new Promise(()=>setInterval(()=>{},100));'),disconnected=barrier();let child,ready,acks=0,gos=0;
 const restore=tap(f,c=>{child=c;const send=c.send;c.send=function(m,...rest){if(m.type==='go')gos++;if(m.type==='request-ack')acks++;return Reflect.apply(send,this,[m,...rest]);};c.on('message',m=>{if(m.type==='ready')ready=m;});c.on('disconnect',()=>disconnected.resolve());});const running=sender(f);
 try{await disconnected.promise;child.emit('message',ready);assert.throws(()=>assertNativeRunChangeAllowed(f.context),{code:'NATIVE_RUN_SEND_UNRESOLVED'});const r=await running;assert.equal(r.code,1);assert.equal(r.error.code,'NATIVE_CLI_IPC_LOST');assert.equal(gos,1);assert.equal(acks,0);assert.equal(fs.existsSync(f.wire),false);await until(()=>r.error.cleanup.status==='closed');assert.equal(getEventListeners(f.period.signal,'abort').length,0);evidence.push({kind:'live-disconnect',error:r.error.code,cleanup:r.error.cleanup});}finally{restore();await cleanup(f);}
});

for(const mode of ['cancel','deadline','late-request'])check(`${mode} in the zero-request confirmation window never becomes help success`,async()=>{
 const timeout=2000,f=await noSend(`while(!fs.existsSync(${JSON.stringify('PLACEHOLDER')}))await new Promise(r=>setTimeout(r,5));process.disconnect();await new Promise(()=>setInterval(()=>{},100));`);fs.writeFileSync(f.entry,fs.readFileSync(f.entry,'utf8').replace(JSON.stringify('PLACEHOLDER'),JSON.stringify(f.release)));await repin(f);f.runtime.timeoutMs=timeout;const disconnected=barrier();let child,ready,spawnedAt;
 const restore=tap(f,c=>{child=c;spawnedAt=Date.now();c.on('message',m=>{if(m.type==='ready')ready=m;});c.on('disconnect',()=>disconnected.resolve());});const running=sender(f);
 try{await until(()=>fs.existsSync(f.entered));if(mode==='deadline')await pause(Math.max(0,spawnedAt+timeout-100-Date.now()));fs.writeFileSync(f.release,'go');await disconnected.promise;if(mode==='cancel')f.period.abort();if(mode==='late-request')child.emit('message',{...ready,type:'request',requestId:'late-request',messageId:'late-message'});const r=await running;assert.equal(r.code,1);assert.equal(r.error.code,mode==='cancel'?'NATIVE_CLI_CANCELLED':mode==='deadline'?'NATIVE_CLI_ADMISSION_TIMEOUT':'NATIVE_CLI_IPC_LOST');assert.equal(r.receipt.result,'not-started');assert.equal(r.receipt.requestId,undefined);assert.equal(fs.existsSync(f.wire),false);}finally{restore();await cleanup(f);}
});

check('a shutdown outside the 250ms confirmation window is conservatively failed',async()=>{
 const f=await noSend('process.disconnect();await new Promise(r=>setTimeout(r,700));process.exitCode=0;'),r=await sender(f);assert.equal(r.code,1);assert.equal(r.error.code,'NATIVE_CLI_IPC_LOST');assert.equal(r.receipt.result,'not-started');await until(()=>r.error.cleanup.status==='closed');evidence.push({kind:'window-boundary',originalIntendedExit:0,observed:r.code,error:r.error.code});
});

for(const hangs of [false,true])check(`exit evidence ${hangs?'does not wait forever for held streams':'does not discard stdout/stderr tails before close'}`,async()=>{
 const f=await noSend("fs.writeSync(1,'head-outtail-out');fs.writeSync(2,'head-errtail-err');process.exitCode=0;"),out=[],err=[],exit=barrier();f.runtime.timeoutMs=1200;let child,closed=false,blocked=true,resume,exitAt,lastDataAt,closeAt;
 const restore=tap(f,c=>{child=c;resume=c.stdout.resume;c.stdout.on('data',x=>{out.push(x);lastDataAt=Date.now();});c.stderr.on('data',x=>err.push(x));c.stdout.pause();c.stdout.resume=function(){return blocked?this:Reflect.apply(resume,this,[]);};c.on('exit',()=>{exitAt=Date.now();exit.resolve();});c.on('close',()=>{closed=true;closeAt=Date.now();});});
 const running=observed(f,{stdio:['ignore','pipe','pipe']});running.catch(()=>{});
 try{await exit.promise;assert.equal(closed,false);assert.equal(Buffer.concat(out).length,0);if(!hangs){await pause(350);assert.equal(closed,false);blocked=false;child.stdout.resume();}const r=await running;
  if(hangs){assert.equal(r.code,1);assert.equal(r.error.code,'NATIVE_CLI_OUTPUT_DRAIN_TIMEOUT');await until(()=>closed);evidence.push({kind:'drain-timeout',error:r.error.code,cleanup:r.error.cleanup});}
  else{assert.equal(r.code,0);assert.equal(closed,true);assert.equal(Buffer.concat(out).toString(),'head-outtail-out');assert.equal(Buffer.concat(err).toString(),'head-errtail-err');assert.ok(lastDataAt>=exitAt&&closeAt>=lastDataAt);assert.equal(r.error,undefined);evidence.push({kind:'tail-drained',stdout:Buffer.concat(out).toString(),stderr:Buffer.concat(err).toString(),exitAt,lastDataAt,closeAt});}
 }finally{restore();blocked=false;if(child?.stdout){child.stdout.resume=resume;child.stdout.resume();}await cleanup(f);await running.catch(()=>{});}
});

for(const [label,args] of [['help',['send','--help']],['argument-error',['send','--definitely-invalid-option']]])check('real audited CLI '+label+' retains original output without a daemon connection',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-rework3-official-'));
 try{const resources='C:/Program Files/Paseo/resources',program=path.resolve(resources,'../Paseo.exe'),client=resources+'/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js',host=resources+'/app.asar/node_modules/@getpaseo/client/dist/node/index.js',block=path.join(dir,'no-connect.mjs'),marker=path.join(dir,'connection-attempt');fs.writeFileSync(block,`import fs from 'node:fs';import {DaemonClient} from ${JSON.stringify(pathToFileURL(client).href)};DaemonClient.prototype.connect=async function(){fs.appendFileSync(${JSON.stringify(marker)},'connect');throw Error('OFFLINE_NO_CONNECT');};`);const prefix=['--import',pathToFileURL(block).href,'--disable-warning=DEP0040',resources+'/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js','node-script',resources+'/app.asar/node_modules/@getpaseo/cli/dist/index.js'],env={...process.env};for(const k of Object.keys(env))if(/^(PASEO_|TERMINAL_CHAT_|NODE_OPTIONS$)/i.test(k))delete env[k];Object.assign(env,{ELECTRON_RUN_AS_NODE:'1',PASEO_NODE_ENV:'production',PASEO_HOME:path.join(dir,'empty-home'),PASEO_AGENT_ID:'nosend-agent'});const pin=await captureNativeCliPin({program,args:prefix,clientModule:client,hostModule:host},{env});
 const baseline=spawnSync(program,[...prefix,...args],{env,cwd:dir,timeout:6000});assert.ok(baseline.status!==null);assert.equal(fs.existsSync(marker),false);const d=path.join(dir,label);fs.mkdirSync(d);const stdout=path.join(d,'stdout'),stderr=path.join(d,'stderr'),out=fs.openSync(stdout,'w'),err=fs.openSync(stderr,'w'),events={},restore=tap({entry:resources+'/app.asar/node_modules/@getpaseo/cli/dist/index.js'},c=>{c.on('disconnect',()=>events.disconnect=Date.now());c.on('exit',()=>events.exit=Date.now());c.on('close',()=>events.close=Date.now());});try{const invoke=()=>runObservedNativeCli({directory:d,sessionId:'terminal-nosend-official',identity:{agentId:'nosend-agent',runId:'nosend-run',epoch:1},assertCurrent:()=>{},command:{program,prefixArgs:prefix,userArgs:args},pin,env,cwd:dir,stdio:['ignore',out,err],timeoutMs:4000});
 const r=label==='help'?await invoke():await invoke().then(()=>assert.fail('expected unknown'),error=>error);
 if(label==='help'){assert.equal(r.code,baseline.status);assert.equal(r.receipt.result,'not-started');assert.equal(r.receipt.errorCode,undefined);assert.equal(r.error,undefined);}
 else{assert.equal(r.code,'NATIVE_SEND_RESULT_UNKNOWN');assert.equal(r.receipt.result,'unknown');await assert.rejects(invoke,{code:'NATIVE_RUN_SEND_UNRESOLVED'});await until(()=>events.close);}
 assert.deepEqual(fs.readFileSync(stdout),baseline.stdout);assert.deepEqual(fs.readFileSync(stderr),baseline.stderr);assert.equal(r.receipt.requestId,undefined);assert.equal(fs.existsSync(marker),false);evidence.push({kind:'official-'+label,code:r.code,stdout:baseline.stdout.toString('base64'),stderr:baseline.stderr.toString('base64'),receipt:r.receipt,pin,events,exitAfterDisconnectMs:events.exit-events.disconnect});assert.ok(events.exit-events.disconnect<250);}finally{restore();fs.closeSync(out);fs.closeSync(err);}
 }finally{fs.rmSync(dir,{recursive:true,force:true,maxRetries:20,retryDelay:100});}
});

test.after(()=>{fs.writeFileSync(path.join(root,'rework3-no-send-evidence.json'),JSON.stringify(evidence,null,2));cleanupRoot();});
