import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import syncFs from 'node:fs';
import {createHash} from 'node:crypto';
import {ChildProcess} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {wrapFakeCli} from '../m6-cli-admission-fixture.mjs';
import {captureNativeCliPin,runObservedNativeCli} from '../../stage/terminal-chat/native-cli-admission.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';

const modules=new URL('../../stage/terminal-chat/',import.meta.url);
async function fixture(t) {
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'ad-native-'));
  t.after(()=>fs.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:50}));
  const cliDir=path.join(directory,'cli'),clientDir=path.join(directory,'client');
  for(const dir of [cliDir,clientDir]){
    await fs.mkdir(path.join(dir,'dist'),{recursive:true});
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({version:'0.16.2'}));
  }
  const marker=path.join(directory,'wire'),backend=path.join(directory,'backend.mjs');
  await fs.writeFile(backend,"import fs from 'node:fs';fs.appendFileSync("+JSON.stringify(marker)+",'send\\n');");
  const cli=await wrapFakeCli({program:process.execPath,args:[backend]},path.join(cliDir,'dist'));
  const {hostModule,cliEntry,factorySpecifier}=cli.admissionPin;
  const clientModule=path.join(clientDir,'dist','fixture-client.mjs');
  await fs.rename(cli.admissionPin.clientModule,clientModule);
  await fs.writeFile(hostModule,"import {DaemonClient} from '../../client/dist/fixture-client.mjs';export function createHostClient(){return new DaemonClient();}");
  const pin=await captureNativeCliPin({program:cli.program,args:cli.args,clientModule,hostModule,factorySpecifier,files:[cliEntry]});
  const context={directory,sessionId:'terminal-ad'};
  const options={...context,pin,identity:{agentId:'test-agent',runId:'run-ad',epoch:1},assertCurrent:()=>{},
    command:{program:cli.program,prefixArgs:cli.args,userArgs:['send','target','--no-wait']},cwd:directory,
    env:{...process.env,NODE_OPTIONS:'',ELECTRON_RUN_AS_NODE:'1',PASEO_AGENT_ID:'test-agent'},stdio:'ignore'};
  return {directory,marker,options,context,cliDir,clientDir,clientModule,hostModule};
}

async function refused(f,code,invoke=runObservedNativeCli) {
  await assert.rejects(()=>invoke(f.options),{code});
  await assert.rejects(()=>fs.stat(f.marker),{code:'ENOENT'});
  const rows=nativeRunStatus(f.context);
  if(code==='NATIVE_CLI_OBSERVER_INVALID')assert.equal(rows.length,0);
  else {assert.equal(rows.length,1);assert.equal(rows[0].phase,'unknown');}
}

test('an in-place package upgrade sends once and reports the observed fingerprints',async t=>{
  const f=await fixture(t),pin=f.options.pin;
  await fs.writeFile(path.join(f.cliDir,'package.json'),'{"version":"0.16.3"}');
  await fs.writeFile(path.join(f.clientDir,'package.json'),'{"version":"0.16.4"}');
  const source=await fs.readFile(f.clientModule,'utf8');
  await fs.writeFile(f.clientModule,source.replace('async close(){}','async close(){ return; }'));
  pin.nodeVersion='previous-node';
  pin.electronVersion='previous-electron';
  const result=await runObservedNativeCli(f.options);
  assert.equal(result.code,0);
  assert.equal(result.receipt.result,'admitted');
  assert.ok(result.receipt.requestId&&result.receipt.clientMessageId);
  assert.equal(await fs.readFile(f.marker,'utf8'),'send\n');
  const {diagnostics}=result;
  assert.equal(diagnostics.cliVersion,'0.16.3');
  assert.equal(diagnostics.clientVersion,'0.16.4');
  assert.equal(diagnostics.nodeVersion,process.versions.node);
  assert.equal(diagnostics.electronVersion,null);
  assert.match(diagnostics.methods.close,/^[0-9a-f]{64}$/);
  assert.notEqual(diagnostics.methods.close,pin.methods.close);
  assert.equal(diagnostics.files.find(entry=>entry.path===f.clientModule).matches,false);
  assert.equal(Object.hasOwn(nativeRunStatus(f.context)[0],'diagnostics'),false);
});

for(const name of ['sendAgentMessage','sendRequest','sendSessionPayload','waitForFinish','close']){
  test('missing callable '+name+' fails before CLI startup',async t=>{
    const f=await fixture(t);
    await fs.appendFile(f.clientModule,'\nDaemonClient.prototype.'+name+' = null;');
    await refused(f,'NATIVE_CLI_START_FAILED');
  });
}

test('factory must return the exact pinned prototype',async t=>{
  const f=await fixture(t);
  const source=await fs.readFile(f.hostModule,'utf8');
  await fs.writeFile(f.hostModule,source.replace('new DaemonClient()','new (class extends DaemonClient {})()'));
  await refused(f,'NATIVE_CLI_START_FAILED');
});

test('importer must resolve the pinned factory',async t=>{
  const f=await fixture(t),pin=f.options.pin;
  const other=path.join(path.dirname(f.hostModule),'other-host.mjs');
  await fs.copyFile(f.hostModule,other);
  const entry=await fs.readFile(pin.cliEntry,'utf8');
  await fs.writeFile(pin.cliEntry,entry.replace(pin.factorySpecifier,'./other-host.mjs'));
  pin.factorySpecifier='./other-host.mjs';
  await refused(f,'NATIVE_CLI_START_FAILED');
});

for(const file of ['native-cli-admission.mjs','native-run-guard.mjs','terminal-lease.mjs']){
  test('changed local bytes reject '+file,async t=>{
    const f=await fixture(t);
    for(const name of ['native-cli-admission.mjs','native-run-guard.mjs','terminal-lease.mjs']){
      await fs.copyFile(new URL(name,modules),path.join(f.directory,name));
    }
    await fs.appendFile(path.join(f.directory,file),'\n');
    const observer=await import(pathToFileURL(path.join(f.directory,'native-cli-admission.mjs')));
    await refused(f,'NATIVE_CLI_OBSERVER_INVALID',observer.runObservedNativeCli);
  });
}

for(const field of ['program','prefixArgs']){
  test('changed command '+field+' rejects before spawn',async t=>{
    const f=await fixture(t),command=f.options.command;
    if(field==='program')command.program=f.clientModule;
    else command.prefixArgs=[...command.prefixArgs].reverse();
    await refused(f,'NATIVE_CLI_OBSERVER_INVALID');
  });
}

test('a successful method return without an authorized wire cannot settle admission',async t=>{
  const f=await fixture(t);
  await fs.appendFile(f.clientModule,'\nDaemonClient.prototype.sendAgentMessage=async function(){return {deliveryStatus:"queued"};};');
  await unknownAndSealed(f,'调用了发送，但没观察到授权请求');
  await assert.rejects(()=>fs.stat(f.marker),{code:'ENOENT'});
});

async function unknownAndSealed(f,message){
  await assert.rejects(()=>runObservedNativeCli(f.options),error=>{
    assert.equal(error.code,'NATIVE_SEND_RESULT_UNKNOWN');
    assert.ok(error.message.includes(message),error.message);
    assert.doesNotMatch(error.message,/CLI not started/);
    assert.equal(error.receipt.phase,'unknown');
    return true;
  });
  await assert.rejects(()=>runObservedNativeCli(f.options),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  assert.equal(nativeRunStatus(f.context).length,1);
}

for(const mode of ['invoked','no-request','argument-error']){
  test('an unconfirmed '+mode+' delivery seals the first attempt',async t=>{
    const f=await fixture(t),{pin}=f.options;
    const marker=JSON.stringify(f.marker);
    const stub="import fs from 'node:fs';import {createHostClient} from './fixture-host.mjs';fs.appendFileSync("+marker+",'one\\n');";
    const call="await createHostClient().sendAgentMessage('target','local');";
    await fs.writeFile(pin.cliEntry,stub+(mode==='invoked'?call:mode==='argument-error'?"throw Error('invalid local argument');":''));
    if(mode==='invoked')await fs.appendFile(f.clientModule,'\nDaemonClient.prototype.sendAgentMessage=async function(){return {};};');
    await unknownAndSealed(f,mode==='invoked'?'调用了发送，但没观察到授权请求':'go 以后根本没调用被挂钩的发送方法');
    assert.equal(await fs.readFile(f.marker,'utf8'),'one\n');
  });
}

test('non-callable methods fail with the structural reason',async t=>{
  const f=await fixture(t),file=path.join(f.directory,'stderr');
  const log=await fs.open(file,'w');
  try{
    f.options.stdio=['ignore','ignore',log.fd];
    await fs.appendFile(f.clientModule,'\nDaemonClient.prototype.waitForFinish=null;');
    await refused(f,'NATIVE_CLI_START_FAILED');
    assert.match(await fs.readFile(file,'utf8'),/Pinned method missing/);
  }finally{await log.close();}
});

test('diagnostic capture returns null when a sampled method is no longer callable',async t=>{
  const f=await fixture(t),{pin}=f.options;
  await fs.appendFile(f.clientModule,'\nDaemonClient.prototype.close=function(){DaemonClient.prototype.waitForFinish=null;};');
  const fresh=await captureNativeCliPin({...pin,args:pin.prefixArgs,files:[pin.cliEntry]});
  assert.equal(fresh.methods.waitForFinish,null);
});

test('one pin enforces additional owned bytes while reporting official changes',async t=>{
  const f=await fixture(t),own=path.join(f.directory,'plugin');
  await fs.mkdir(own);
  for(const file of ['native-cli-admission.mjs','native-run-guard.mjs','terminal-lease.mjs']){
    await fs.copyFile(new URL(file,modules),path.join(own,file));
  }
  const {runObservedNativeCli:run}=await import(pathToFileURL(path.join(own,'native-cli-admission.mjs')));
  const extra=path.join(own,'owned.mjs'),bytes='export {};';
  await fs.writeFile(extra,bytes);
  f.options.pin.files.push({path:extra,sha256:createHash('sha256').update(bytes).digest('hex')});
  await fs.writeFile(extra,bytes+'\n');
  await refused(f,'NATIVE_CLI_OBSERVER_INVALID',run);
  await fs.writeFile(extra,bytes);
  await fs.appendFile(f.clientModule,'\n');
  const result=await run(f.options);
  assert.equal(result.receipt.result,'admitted');
  assert.equal(result.diagnostics.files.find(item=>item.path===f.clientModule).matches,false);
  assert.equal(await fs.readFile(f.marker,'utf8'),'send\n');
});

test('official diagnostic reads reuse path size and mtime only',async t=>{
  const f=await fixture(t),file=f.clientModule;
  let reads=0;
  const original=syncFs.createReadStream;
  t.mock.method(syncFs,'createReadStream',function(name,...args){
    if(name===file)reads++;
    return Reflect.apply(original,this,[name,...args]);
  });
  const send=async()=>{const result=await runObservedNativeCli(f.options);assert.equal(result.code,0);};
  await send();assert.equal(reads,1);
  await send();assert.equal(reads,1);
  const later=new Date(Date.now()+60000);
  await fs.utimes(file,later,later);await send();assert.equal(reads,2);
  await fs.appendFile(file,'\n');await fs.utimes(file,later,later);await send();assert.equal(reads,3);
});

test('verified ready with a closed channel before go remains not-started',async t=>{
  const f=await fixture(t),emit=ChildProcess.prototype.emit;
  t.mock.method(ChildProcess.prototype,'emit',function(event,...args){
    if(event==='message'&&args[0]?.type==='ready'&&this.spawnargs.includes(f.options.pin.cliEntry))this.disconnect();
    return Reflect.apply(emit,this,[event,...args]);
  });
  const result=await runObservedNativeCli(f.options);
  assert.equal(result.receipt.result,'not-started');
  assert.equal(result.error.code,'NATIVE_CLI_IPC_LOST');
  await assert.rejects(()=>fs.stat(f.marker),{code:'ENOENT'});
});

test('a changed owned pin at request authorization keeps the identity error and seals the attempt',async t=>{
  const f=await fixture(t),own=path.join(f.directory,'plugin'),emit=ChildProcess.prototype.emit;
  await fs.mkdir(own);
  for(const file of ['native-cli-admission.mjs','native-run-guard.mjs','terminal-lease.mjs']){
    await fs.copyFile(new URL(file,modules),path.join(own,file));
  }
  const {runObservedNativeCli:run}=await import(pathToFileURL(path.join(own,'native-cli-admission.mjs')));
  const extra=path.join(own,'owned.mjs');
  await fs.writeFile(extra,'');
  f.options.pin.files.push({path:extra,sha256:createHash('sha256').digest('hex')});
  t.mock.method(ChildProcess.prototype,'emit',function(event,...args){
    if(event==='message'&&args[0]?.type==='request'&&this.spawnargs.includes(f.options.pin.cliEntry))syncFs.appendFileSync(extra,'changed');
    return Reflect.apply(emit,this,[event,...args]);
  });
  await assert.rejects(()=>run(f.options),error=>{
    assert.equal(error.code,'NATIVE_CLI_OBSERVER_INVALID');
    assert.equal(error.receipt.phase,'unknown');
    return true;
  });
  await fs.writeFile(extra,'');
  await assert.rejects(()=>run(f.options),{code:'NATIVE_RUN_SEND_UNRESOLVED'});
  await assert.rejects(()=>fs.stat(f.marker),{code:'ENOENT'});
});

test('send help accepts positional arguments and global options',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.options.pin.cliEntry,"import {createHostClient} from './fixture-host.mjs';");
  for(const args of [['send','target','--help'],['--json','agent','send','--help'],['send','--prompt','text','--help']]){
    f.options.command.userArgs=args;
    const result=await runObservedNativeCli(f.options);
    assert.equal(result.code,0);
    assert.equal(result.receipt.result,'not-started');
  }
  await assert.rejects(()=>fs.stat(f.marker),{code:'ENOENT'});
});

for(const flag of ['--prompt','--'])test('help used as message data after '+flag+' seals the attempt',async t=>{
  const f=await fixture(t);
  await fs.writeFile(f.options.pin.cliEntry,"import {createHostClient} from './fixture-host.mjs';");
  f.options.command.userArgs=['send','target',flag,'--help'];
  await unknownAndSealed(f,'go 以后根本没调用被挂钩的发送方法');
});
