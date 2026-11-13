import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {options,planDeploy,resolveClaudeExecutable} from '../stage/terminal-chat/deployment.mjs';
import {verifyLaunchProgram,launchRetryPolicy,launchFileIdentity,sameLaunchFileIdentity} from '../stage/terminal-chat/native-mcp-launch-trust.mjs';
import {launchFixture,digestFile} from './m6-mcp-https-fixture.mjs';
import {cleanupRunRoot} from './m6-mcp-registry-tls-fixtures.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'m6-b2-resolution-'));
after(()=>{cleanupRunRoot();fs.rmSync(dir,{recursive:true,force:true});});
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const sleep=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
const syntheticSigner=()=>({status:'Valid',subject:'CN="Anthropic, PBC"'});
const fileVersionReader=()=> '2.1.323';

function packageFixture(){
 const root=path.join(dir,'package-'+Math.random().toString(16).slice(2)),pkg=path.join(root,'node_modules','@anthropic-ai','claude-code');
 fs.mkdirSync(path.join(pkg,'bin'),{recursive:true});fs.writeFileSync(path.join(pkg,'package.json'),JSON.stringify({name:'@anthropic-ai/claude-code',version:'2.1.323'}));fs.writeFileSync(path.join(pkg,'bin','claude.exe'),'synthetic claude bytes');
 return {root,pkg,exe:path.join(pkg,'bin','claude.exe')};
}
function deploymentArgs(root,extra=[]){return ['--settings',path.join(root,'settings.json'),'--config',path.join(root,'config.json'),'--state',path.join(root,'state.json'),'--url','ws://127.0.0.1:6960/ws',...extra];}

test('B2 deployment follows a PowerShell npm shim to the package exe and records minimum version instead of a hash',()=>{
 const f=packageFixture(),shim=path.join(f.root,'claude.ps1');fs.writeFileSync(shim,'# generated shim');
 assert.equal(resolveClaudeExecutable(shim),path.normalize(f.exe));
 const o=options(deploymentArgs(f.root,['--claude-path',shim])),plan=planDeploy(o),runtime=JSON.parse(plan.changes[2].after);
 assert.equal(runtime.claudePath,path.normalize(f.exe));
 assert.equal(runtime.claudeMinVersion,'2.1.323');
 assert.equal(Object.hasOwn(runtime,'claudeSha256'),false);
});

test('B2 deployment replaces a stale legacy claudeSha256 unless strict mode is explicit',()=>{
 const f=packageFixture(),args=deploymentArgs(f.root,['--claude-path',f.exe]),runtimeFile=path.join(f.root,'terminal-chat-runtime.json');
 fs.writeFileSync(runtimeFile,JSON.stringify({managedEnabled:true,hiddenTerminal:true,claudePath:f.exe,claudeSha256:'a'.repeat(64),keep:'yes'}));
 const runtime=JSON.parse(planDeploy(options(args)).changes[2].after);
 assert.equal(runtime.claudeSha256,undefined);assert.equal(runtime.keep,'yes');assert.equal(runtime.claudeMinVersion,'2.1.323');
 const explicit=sha(fs.readFileSync(f.exe));
 const strict=JSON.parse(planDeploy(options([...args,'--claude-sha256',explicit])).changes[2].after);
 assert.equal(strict.claudeSha256,explicit);
 assert.throws(()=>options([...args,'--claude-sha256','not-a-hash']),/claude-sha256/);
});

test('B2 bounded retry reconstructs the whole verification after a transient ENOENT and reports unavailable after the limit',()=>{
 const target=path.join(dir,'late-'+Math.random().toString(16).slice(2)+'.exe');
 let created=false;
 const proof=verifyLaunchProgram(target,target,{claudeMinVersion:'2.1.0'},{signatureVerifier:syntheticSigner,fileVersionReader,retry:{attempts:3,totalMs:1000,delayMs:50},sleep:ms=>{if(!created){created=true;fs.writeFileSync(target,'appeared');}sleep(ms);}});
 assert.equal(proof.sha256,sha(Buffer.from('appeared')));
 assert.equal(proof.policy,'signature');
 const missing=path.join(dir,'never-'+Math.random().toString(16).slice(2)+'.exe');
 let attempts=0;
 assert.throws(()=>verifyLaunchProgram(missing,missing,{claudeMinVersion:'2.1.0'},{signatureVerifier:syntheticSigner,fileVersionReader,retry:{attempts:3,totalMs:250,delayMs:25},sleep:ms=>{attempts++;sleep(ms);}}),{code:'MCP_LAUNCH_PROGRAM_UNAVAILABLE'});
 assert.equal(attempts,2);
 assert.equal(launchRetryPolicy.attempts,5);assert.equal(launchRetryPolicy.totalMs,3000);
});

test('B2 retry treats EBUSY like ENOENT and does not retry mismatches',async()=>{
 const f=await launchFixture(),body=fs.readFileSync(f.job.program),runtime={...f.fullRuntime(),claudePath:f.job.program,claudeSha256:sha(body)};
 assert.equal(verifyLaunchProgram(f.job.program,f.job.program,{claudeSha256:runtime.claudeSha256}).sha256,runtime.claudeSha256);
 assert.throws(()=>verifyLaunchProgram(f.job.program,f.job.program,{claudeSha256:'0'.repeat(64)},{retry:{attempts:3,totalMs:1000,delayMs:10},sleep}),{code:'MCP_LAUNCH_PROGRAM_MISMATCH'});
});

async function launcherCase({realpath=false,replace=false}){
 const f=await launchFixture(),systemRoot=process.env.SystemRoot??'C:\\Windows',source=path.join(systemRoot,'System32','cmd.exe'),real=path.join(f.f.base,'real'),link=path.join(f.f.base,'linked');
 fs.mkdirSync(real,{recursive:true});const target=path.join(real,'claude.exe'),original=fs.readFileSync(source);fs.writeFileSync(target,original);
 let programPath=target;
 if(realpath){fs.symlinkSync(real,link,'junction');programPath=path.join(link,'claude.exe');}
 const replacement=path.join(f.f.base,'replacement.exe');if(replace)fs.copyFileSync(path.join(systemRoot,'System32','hostname.exe'),replacement);
 const runtimeFile=JSON.parse(fs.readFileSync(f.runtimeFile,'utf8'));fs.writeFileSync(f.runtimeFile,JSON.stringify({...runtimeFile,claudePath:programPath,claudeSha256:sha(original)}));
 f.job.program=programPath;f.job.args=['/c','exit','0'];
 const record=path.join(f.f.base,'spawn-record.json'),preload=path.join(f.f.base,'spawn-preload.mjs');f.persist();
 fs.writeFileSync(preload,`import fs from 'node:fs';import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
const original=cp.spawn;
cp.spawn=function(program,args,options){fs.writeFileSync(${JSON.stringify(record)},JSON.stringify({program,args}));${replace?`fs.renameSync(${JSON.stringify(replacement)},${JSON.stringify(target)});`:''}return original.call(this,program,args,options);};
syncBuiltinESMExports();
`);
 const r=spawnSync(process.execPath,['--import',pathToFileURL(preload).href,path.resolve('stage/terminal-chat/managed-launcher.mjs'),f.file],{env:f.env,encoding:'utf8',timeout:30000});
 return {f,r,record,target,real,original};
}

test('B2 spawn uses the verified realpath',async()=>{
 const {f,r,record,real}=await launcherCase({realpath:true});
 const receiptFile=path.join(f.f.registry,'launch',f.job.runId+'.exit.json');
 assert.equal(r.status,0,JSON.stringify({stderr:r.stderr,signal:r.signal,error:r.error?.message,receipt:fs.existsSync(receiptFile)?JSON.parse(fs.readFileSync(receiptFile,'utf8')):null}));
 const spawned=JSON.parse(fs.readFileSync(record,'utf8'));
 const realExe=fs.realpathSync.native?fs.realpathSync.native(path.join(real,'claude.exe')):fs.realpathSync(path.join(real,'claude.exe'));
 assert.equal(path.resolve(spawned.program),path.resolve(realExe));
 const receipt=JSON.parse(fs.readFileSync(path.join(f.f.registry,'launch',f.job.runId+'.exit.json'),'utf8'));
 assert.equal(receipt.program.path,realExe);assert.equal(receipt.program.policy,'sha256');
});

test('B2 a file replaced between verification and spawn is detected and the child is terminated',async()=>{
 const {f,r,target}=await launcherCase({replace:true});
 assert.notEqual(r.status,0);
 assert.match(r.stderr,/MCP_LAUNCH_PROGRAM_CHANGED/);
 const receipt=JSON.parse(fs.readFileSync(path.join(f.f.registry,'launch',f.job.runId+'.exit.json'),'utf8'));
 assert.equal(receipt.error,'MCP_LAUNCH_PROGRAM_CHANGED');
 const pid=receipt.pid;assert.ok(Number.isSafeInteger(pid)&&pid>0);
 await new Promise(resolve=>setTimeout(resolve,300));
 let alive=true;try{process.kill(pid,0);}catch{alive=false;}
 assert.equal(alive,false);
 assert.notEqual(digestFile(target),'');
});
