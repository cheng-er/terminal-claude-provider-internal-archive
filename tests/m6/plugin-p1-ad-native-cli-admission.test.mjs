import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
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
  const result=await runObservedNativeCli(f.options);
  assert.equal(result.code,1);
  assert.equal(result.error.code,'NATIVE_SEND_RESULT_UNKNOWN');
  assert.equal(result.receipt.result,'not-started');
  await assert.rejects(()=>fs.stat(f.marker),{code:'ENOENT'});
});
