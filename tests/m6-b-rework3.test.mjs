import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {verifyLaunchProgram} from '../stage/terminal-chat/native-mcp-launch-trust.mjs';
import {createNativeMcpPrivateStore} from '../stage/terminal-chat/native-mcp-private-config.mjs';
import {launchFixture} from './m6-mcp-https-fixture.mjs';
import {cleanupRunRoot} from './m6-mcp-registry-tls-fixtures.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b-r3-'));
after(()=>{cleanupRunRoot();fs.rmSync(dir,{recursive:true,force:true});});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

async function slowStoreLaunch(operation){
 const f=await launchFixture();f.persist();
 const record=path.join(f.f.base,'slow-store-'+operation+'.json'),preload=path.join(f.f.base,'slow-store-'+operation+'.mjs');
 fs.writeFileSync(preload,`import cp from 'node:child_process';import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';
const original=cp.execFileSync;let once=false;
cp.execFileSync=function(exe,args,options){if(!once&&args?.includes('-EncodedCommand')&&typeof options?.input==='string'){let input;try{input=JSON.parse(options.input);}catch{}if(input?.operation===${JSON.stringify(operation)}){once=true;const delay=11000,timeout=options.timeout;fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({operation:input.operation,configuredTimeoutMs:timeout,simulatedWorkMs:delay}));Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,Math.min(delay,timeout));if(timeout<delay)throw Object.assign(Error('simulated bounded store timeout'),{code:'ETIMEDOUT',signal:'SIGTERM'});return JSON.stringify({sid:'S-1-5-21-1',rootSddl:'audit',folderSddl:'audit',files:[]});}}return original.call(this,exe,args,options);};
syncBuiltinESMExports();
`);
 const started=Date.now(),run=cp.spawnSync(process.execPath,['--import',pathToFileURL(preload).href,path.resolve('stage/terminal-chat/managed-launcher.mjs'),f.file],{env:f.env,encoding:'utf8',timeout:25000,windowsHide:true});
 const receiptFile=path.join(f.f.registry,'launch',f.job.runId+'.exit.json');
 return {f,run,started,elapsed:Date.now()-started,recorded:fs.existsSync(record)?JSON.parse(fs.readFileSync(record,'utf8')):null,receipt:fs.existsSync(receiptFile)?JSON.parse(fs.readFileSync(receiptFile,'utf8')):null};
}

for(const operation of ['init','read'])test(`R3-I1 slow private-store ${operation} obeys the launch deadline`,async()=>{
 const out=await slowStoreLaunch(operation);
 console.log(JSON.stringify({case:'store-deadline-'+operation,elapsed:out.elapsed,recorded:out.recorded,receipt:out.receipt,modelChildStarted:fs.existsSync(out.f.marker)}));
 assert.ok(out.elapsed<=10500,'elapsed '+out.elapsed);
 assert.equal(fs.existsSync(out.f.marker),false);
 assert.ok(out.recorded.configuredTimeoutMs<15000,'store call kept the old 15000ms timeout');
 assert.match(String(out.receipt?.error),/MCP_LAUNCH_LEASE_TIMEOUT|MCP_LAUNCH_PROGRAM_UNAVAILABLE/);
});

test('R3-I1 non-launch private store calls keep the original 15000ms timeout',async()=>{
 const root=path.join(dir,'plain-store'),privateRoot=path.join(root,'private');fs.mkdirSync(root,{recursive:true});
 const original=cp.execFileSync;let timeout;
 try{
  cp.execFileSync=function(exe,args,options){timeout=options?.timeout;return JSON.stringify({sid:'S-1-5-21-1',rootSddl:'audit',folderSddl:'audit',files:[]});};syncBuiltinESMExports();
  await createNativeMcpPrivateStore({directory:dir,privateRoot});
  assert.equal(timeout,15000);
 }finally{cp.execFileSync=original;syncBuiltinESMExports();}
});

test('R3-M1 fstat failure during hash closes the opened handle before retry',()=>{
 const file=path.join(dir,'fstat-'+Math.random().toString(16).slice(2)+'.exe');fs.writeFileSync(file,'synthetic');const real=fs.realpathSync.native?fs.realpathSync.native(file):fs.realpathSync(file);
 const original={open:fs.openSync,fstat:fs.fstatSync,close:fs.closeSync},opened=[],closed=[];let thrown=false,proof=null,error=null;
 try{
  fs.openSync=function(p,...args){const fd=original.open.call(fs,p,...args);if(p===real)opened.push(fd);return fd;};
  fs.fstatSync=function(fd,...args){if(opened.includes(fd)&&!thrown){thrown=true;throw Object.assign(Error('transient fstat EBUSY'),{code:'EBUSY'});}return original.fstat.call(fs,fd,...args);};
  fs.closeSync=function(fd){if(opened.includes(fd))closed.push(fd);return original.close.call(fs,fd);};
  try{proof=verifyLaunchProgram(real,real,sha('synthetic'),{sleep:()=>{}});}catch(e){error=e;}
 }finally{fs.openSync=original.open;fs.fstatSync=original.fstat;fs.closeSync=original.close;}
 const leaked=opened.filter(fd=>!closed.includes(fd)),live=[];
 for(const fd of leaked){try{original.fstat(fd);live.push(fd);}catch{}finally{try{original.close(fd);}catch{}}}
 assert.equal(error,null,error?.code);assert.ok(proof);assert.equal(opened.length,2);assert.equal(closed.length,2);assert.equal(live.length,0);
});
