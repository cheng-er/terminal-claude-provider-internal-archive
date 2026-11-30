import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createHash,randomUUID} from 'node:crypto';
import {registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {withTerminalLease,archived} from '../../stage/terminal-chat/terminal-lease.mjs';
import {registrationPath,withRegistrationLock} from '../../stage/terminal-chat/registration.mjs';
import {confirmOwnerProcessAlive,createProcessIdentity,processCreated,systemPowerShell} from '../../stage/terminal-chat/process-created.mjs';
import {handoffCoordinatorIfNeeded,resolveCoordinatorNodePath} from '../../stage/terminal-chat/server/coordinator-handoff.mjs';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {directProcessAlive,prepareDirectOpen,requestDirectExit,sweepDirectKeysOnStartup} from '../../stage/terminal-chat/direct-mcp.mjs';
import {disposeApply,disposePreview,readServiceState} from '../../stage/terminal-chat/maintenance/dispose-core.mjs';
import {activeUpgradeWork,hotUpdate} from '../../deploy/hot-update.mjs';
import {onlineProductChanges} from '../../deploy/rollback-product-paths.mjs';
import {hookSettings} from '../../stage/terminal-chat/hook-settings.mjs';

const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const rev1='1'.repeat(40),rev2='2'.repeat(40), denied=()=>Object.assign(Error('permission denied'),{code:'EPERM'});
const pty={id:'pty',workspaceId:'workspace',name:'launch-run'};
const sid='terminal-m3',agentId='agent',runId='run';
const get=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const write=(file,value)=>{
 fs.mkdirSync(path.dirname(file),{recursive:true});
 fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value));
};
const old=file=>{const at=new Date(Date.now()-60000);fs.utimesSync(file,at,at);};
const temporary=t=>{
 const base=fs.existsSync('D:/CCSwitch/tmp')?'D:/CCSwitch/tmp':os.tmpdir();
 const root=fs.mkdtempSync(path.join(base,'v104-m3-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return root;
};
async function until(check,timeout=8000){
 const end=Date.now()+timeout;
 do{const value=check();if(value)return value;await wait(20);}while(Date.now()<end);
 assert.fail('fixture did not reach the expected state');
}
function permissionProbe(t,pid){
 const kill=process.kill;
 return t.mock.method(process,'kill',(candidate,signal)=>{
  if(candidate===pid&&signal===0)throw denied();
  return kill.call(process,candidate,signal);
 });
}
function failOwnerWrite(t,code){
 const writeFile=fs.writeFileSync;
 let failureFd;
 const mock=t.mock.method(fs,'writeFileSync',(file,...args)=>{
  if(typeof file==='number'){failureFd=file;throw Object.assign(Error(code),{code});}
  return writeFile(file,...args);
 });
 return {restore:()=>mock.mock.restore(),closed:()=>assert.throws(()=>fs.fstatSync(failureFd),{code:'EBADF'})};
}

test('process probes compare fresh identity, preserve EPERM and normalize legacy Windows creation times',async t=>{
 const created=await processCreated(process.pid);
 assert.match(created,/^\d+$/);
 assert.equal(await confirmOwnerProcessAlive({pid:process.pid,processCreated:String(BigInt(created)-1n)}),false);
 if(process.platform==='win32'){
  assert(path.isAbsolute(systemPowerShell()));
  const root=process.env.SystemRoot;
  try{process.env.SystemRoot='relative';assert.throws(systemPowerShell);}
  finally{if(root===undefined)delete process.env.SystemRoot;else process.env.SystemRoot=root;}
  const ticks=BigInt(created),filetime=String(ticks-504911232000000000n);
  const iso=new Date(Number((ticks-621355968000000000n)/10000n)).toISOString();
  assert.equal(await confirmOwnerProcessAlive({pid:process.pid,createdAt:filetime}),true);
  assert.equal(await confirmOwnerProcessAlive({pid:process.pid,createdAt:iso}),true);
  assert.equal(await confirmOwnerProcessAlive({pid:process.pid,createdAt:String(BigInt(filetime)-1n)}),false);
  assert.equal(await confirmOwnerProcessAlive({pid:process.pid,createdAt:'2000-01-01T00:00:00Z'}),false);
 }
 const access=createProcessIdentity({kill(){throw denied();},query(){assert.fail('EPERM must short circuit identity');},log(){}});
 assert.equal(await access.confirm({pid:42,processCreated:'1'}),true);
 const unreadable=createProcessIdentity({kill(){},query(){throw denied();},log(){}});
 assert.equal(await unreadable.confirm({pid:42,processCreated:'1'}),true);
});

function handoffFixture(t){
 const registry=temporary(t),lock=path.join(registry,'coordinator.lock'),ticket=path.join(registry,'stop-request.json');
 const owner={pid:process.pid,token:'previous',pluginCommit:rev1,directMcpReady:true,pluginRoot:path.join(registry,'old')};
 const options={registry,stateRoot:registry,pluginRoot:path.join(registry,'new'),pluginCommit:rev2,timeoutMs:250,
  runtimeFile:path.join(registry,'runtime.json'),url:'ws://127.0.0.1:1/ws',nodePath:process.execPath};
 return {registry,lock,ticket,owner,options};
}

test('handoff ignores reused PIDs under both identity formats and keeps a live draining ticket on timeout',async t=>{
 const f=handoffFixture(t),created=await processCreated(process.pid);
 const identities=[{processCreated:String(BigInt(created)+1n)}];
 if(process.platform==='win32')identities.push({createdAt:'2001-02-03T04:05:06.1234567Z'});
 for(const identity of identities){
  write(f.lock,{...f.owner,...identity});
  assert.deepEqual(await handoffCoordinatorIfNeeded(f.options),{status:'none'});
  assert.equal(fs.existsSync(f.ticket),false);
 }
 write(f.lock,{...f.owner,processCreated:created});
 const probe=permissionProbe(t,process.pid);
 assert.deepEqual(await handoffCoordinatorIfNeeded(f.options),{status:'timeout',code:'COORDINATOR_HANDOFF_TIMEOUT'});
 assert.equal(get(f.ticket).token,f.owner.token);
 probe.mock.restore();
});

test('handoff cancellation and an old generation finishing leave a newer stop ticket in place',async t=>{
 const f=handoffFixture(t),cancel=new AbortController();
 write(f.lock,f.owner);
 const newer={token:'newer',reason:'plugin-upgrade'};
 const handoff=handoffCoordinatorIfNeeded({...f.options,timeoutMs:1500,signal:cancel.signal});
 const result=assert.rejects(handoff,{name:'AbortError'});
 await until(()=>fs.existsSync(f.ticket));
 write(f.ticket,newer);
 cancel.abort();
 await result;
 assert.deepEqual(get(f.ticket),newer);
 fs.unlinkSync(f.ticket);
 const finish=handoffCoordinatorIfNeeded({...f.options,timeoutMs:1500});
 await until(()=>fs.existsSync(f.ticket));
 write(f.ticket,newer);
 write(f.lock,{...f.owner,token:'newer',pluginRoot:f.options.pluginRoot,pluginCommit:rev2});
 assert.deepEqual(await finish,{status:'handed-off'});
 assert.deepEqual(get(f.ticket),newer);
});

test('custom Electron image and its canonical alias select the configured pure Node',t=>{
 const root=temporary(t),host=path.join(root,'enterprise-shell.exe'),node=path.join(root,'node.exe');
 fs.copyFileSync(process.execPath,host);
 fs.copyFileSync(process.execPath,node);
 const saved=process.execPath;
 process.execPath=host;
 Object.defineProperty(process.versions,'electron',{value:'test',configurable:true});
 try{
  const options={paseoHome:root,fallbackCandidates:[node]};
  const alias=process.platform==='win32'?host.toUpperCase():host;
  assert.equal(resolveCoordinatorNodePath(host,null,options),node);
  assert.equal(resolveCoordinatorNodePath(alias,host,options),node);
  assert.equal(resolveCoordinatorNodePath(node,host,options),node);
  assert.equal(resolveCoordinatorNodePath(path.join(root,'electron.exe'),host,options),node);
 }finally{process.execPath=saved;delete process.versions.electron;}
});

function coordinatorFixture(t){
 const registry=temporary(t),lock=path.join(registry,'coordinator.lock'),calls=path.join(registry,'calls'),
  runtime=path.join(registry,'runtime.json'),entered=path.join(registry,'listed'),resume=path.join(registry,'resume');
 write(runtime,{managedEnabled:true,nativeMcpPrivateRoot:path.join(registry,'private')});
 write(path.join(registry,'intents',sid+'.json'),{agentId,acpSessionId:sid});
 const preload=path.join(registry,'preload.mjs');
 const sdk='import fs from "node:fs";import {setTimeout as wait} from "node:timers/promises";'+
  'export class DaemonClient{isConnected=true;getLastServerInfoMessage(){return {version:"0.18.0",serverId:"test",permissions:["daemon.read"],protocolVersion:1};}'+
  'async getDaemonStatus(){return {serverId:"test"};}async connect(){}async close(){}'+
  'async listTerminals(){fs.appendFileSync('+JSON.stringify(entered)+',process.pid+"\\n");while(!fs.existsSync('+JSON.stringify(resume)+'))await wait(20);return {terminals:[]};}'+
  'async fetchAgent(){fs.appendFileSync('+JSON.stringify(calls)+',"managed\\n");return null;}}';
 write(preload,'import {registerHooks} from "node:module";registerHooks({load(url,ctx,next){return url.endsWith("/terminal-chat/sdk.mjs")?'+
  JSON.stringify({format:'module',shortCircuit:true,source:sdk})+':next(url,ctx);}});');
 const children=[];
 t.after(async()=>{for(const {child,done} of children){if(child.exitCode===null&&child.signalCode===null)child.kill();await done;}});
 const start=()=>{
  const child=spawn(process.execPath,['--import',pathToFileURL(preload).href,path.join(stage,'coordinator.mjs'),
   '--registry',registry,'--url','ws://127.0.0.1:1/ws','--terminal-chat-direct-mcp'],
   {env:{...process.env,NODE_OPTIONS:'',TERMINAL_CHAT_RUNTIME:runtime},stdio:['ignore','ignore','pipe'],windowsHide:true});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  const done=once(child,'exit').then(([code,signal])=>({code,signal,stderr}));
  children.push({child,done});
  return {child,done};
 };
 return {registry,lock,calls,entered,resume,start};
}

test('coordinator never reclaims an old live PID-only cold lock', {skip:process.platform!=='win32'},async t=>{
 const f=coordinatorFixture(t),owner={pid:process.pid,token:'cold'};
 write(f.lock,owner);old(f.lock);
 assert.deepEqual(await f.start().done,{code:0,signal:null,stderr:''});
 assert.deepEqual(get(f.lock),owner);
 assert.equal(fs.existsSync(f.entered),false);
});

for(const [label,data] of [
 ['empty object','{}'],['null','null'],['array','[]'],['all NUL',Buffer.alloc(32)],
 ['truncated JSON','{"pid":12'],['empty file',''],
])test('coordinator reclaims an aged '+label+' lock', {skip:process.platform!=='win32'},async t=>{
 const f=coordinatorFixture(t);
 fs.writeFileSync(f.lock,data);
 assert.deepEqual(readServiceState(f.registry),{running:null});
 old(f.lock);
 assert.deepEqual(readServiceState(f.registry),{running:false});
 const {child,done}=f.start();
 await until(()=>{
  assert.equal(child.exitCode,null,'coordinator exited before acquiring the lock');
  return fs.existsSync(f.entered);
 });
 const owner=get(f.lock);
 assert.equal(owner.pid,child.pid);assert.equal(owner.directMcpReady,true);
 write(path.join(f.registry,'stop-request.json'),{token:owner.token});
 write(f.resume,'');
 assert.equal((await done).code,0);
 assert.equal(fs.existsSync(f.lock),false);
});

test('two coordinators serialize stale recovery and a late list/heartbeat leaves the successor untouched', {skip:process.platform!=='win32'},async t=>{
 const f=coordinatorFixture(t),created=await processCreated(process.pid);
 write(f.lock,{pid:process.pid,token:'stale',processCreated:String(BigInt(created)-1n)});
 const contenders=[f.start(),f.start()];
 await until(()=>fs.existsSync(f.entered));
 const first=Number(fs.readFileSync(f.entered,'utf8').trim());
 const winner=contenders.find(entry=>entry.child.pid===first);
 const loser=contenders.find(entry=>entry.child.pid!==first);
 assert(winner);
 assert.equal((await loser.done).code,0);
 assert.equal(get(f.lock).pid,first);
 const successor={pid:process.pid,token:'successor',processCreated:created};
 const replacement=f.lock+'.fixture';
 write(replacement,successor);fs.renameSync(replacement,f.lock);old(f.lock);
 const timestamp=fs.statSync(f.lock).mtimeMs;
 await wait(2200);
 assert.equal(fs.statSync(f.lock).mtimeMs,timestamp);
 write(f.resume,'');
 assert.equal((await winner.done).code,0);
 assert.deepEqual(get(f.lock),successor);
 assert.equal(fs.existsSync(f.calls),false);
});

test('isolated terminal lease imports alone and acquires a first lock before yielding',async t=>{
 const directory=temporary(t),copy=path.join(directory,'terminal-lease.mjs');
 fs.copyFileSync(path.join(stage,'terminal-lease.mjs'),copy);
 assert.deepEqual(fs.readdirSync(directory),['terminal-lease.mjs']);
 const lease=await import(pathToFileURL(copy).href);
 const lock=path.join(directory,'terminal-writes','pty.lock');
 let entered=false;
 const pending=lease.withTerminalLease(directory,'pty',()=>{
  entered=true;
  const owner=get(lock);
  assert.equal(owner.pid,process.pid);
  assert.match(owner.token,/^[a-f0-9-]+$/);
  return 'owned';
 });
 assert.equal(entered,true);
 assert(fs.existsSync(lock));
 assert.equal(await pending,'owned');
 assert.equal(fs.existsSync(lock),false);
});

test('terminal lease serializes stale recovery across processes',async t=>{
 const directory=temporary(t),workers=path.join(directory,'worker.mjs'),counter=path.join(directory,'counter.json');
 const lock=path.join(directory,'terminal-writes','pty.lock');
 const lease=pathToFileURL(path.join(stage,'terminal-lease.mjs')).href;
 write(lock,'');old(lock);write(counter,0);
 fs.writeFileSync(workers,[
  'import fs from "node:fs";',
  'import {setTimeout as wait} from "node:timers/promises";',
  'import {withTerminalLease} from '+JSON.stringify(lease)+';',
  'const [directory,counter]=process.argv.slice(2);',
  'for(let i=0;i<8;i++)await withTerminalLease(directory,"pty",async()=>{',
  ' const value=JSON.parse(fs.readFileSync(counter,"utf8"));await wait(10);',
  ' fs.writeFileSync(counter,JSON.stringify(value+1));',
  '});',
 ].join('\n'));
 const children=Array.from({length:3},()=>{
  const child=spawn(process.execPath,[workers,directory,counter],{windowsHide:true,stdio:['ignore','ignore','pipe']});
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  return once(child,'exit').then(([code,signal])=>({code,signal,stderr}));
 });
 for(const result of await Promise.all(children))assert.deepEqual(result,{code:0,signal:null,stderr:''});
 assert.equal(get(counter),24);
 assert.deepEqual(fs.readdirSync(path.dirname(lock)),[]);
});

test('terminal lease preserves primitive work failures when release also fails',async t=>{
 const directory=temporary(t),lock=path.join(directory,'terminal-writes','pty.lock'),unlink=fs.unlinkSync;
 for(const failure of [undefined,null,0,'work failed']){
  const fault=t.mock.method(fs,'unlinkSync',file=>{
   if(file===lock)throw denied();
   return unlink(file);
  });
  try{
   await assert.rejects(withTerminalLease(directory,'pty',()=>{throw failure;}),error=>Object.is(error,failure));
   assert.equal(get(lock).pid,process.pid);
  }finally{fault.mock.restore();unlink(lock);}
 }
});

test('terminal and registration locks close a failed publication and preserve a successor on late release',async t=>{
 const directory=temporary(t),lease=path.join(directory,'terminal-writes','pty.lock'),registration=path.join(directory,'pty.update-lock');
 for(const [file,acquire,code] of [
  [lease,run=>withTerminalLease(directory,'pty',run,{waitMs:60}),'ENOSPC'],
  [registration,run=>withRegistrationLock(directory,'pty',run),'EIO'],
 ]){
  const fault=failOwnerWrite(t,code);
  await assert.rejects(acquire(()=>assert.fail('work ran without a lock')),{code});
  fault.closed();fault.restore();
  assert.equal(fs.existsSync(file),false);
  const original=Error('original work failure');
  const successor={pid:process.pid,token:'successor',processCreated:await processCreated(process.pid)};
  await assert.rejects(acquire(async()=>{
   const owner=get(file);
   assert.equal(owner.pid,process.pid);
   assert.match(owner.token,/^[a-f0-9-]+$/);
   if(owner.processCreated!==undefined)assert.match(owner.processCreated,/^\d+$/);
   write(file,successor);
   throw original;
  }),error=>error===original);
  assert.deepEqual(get(file),successor);
  old(file);
  await assert.rejects(acquire(()=>assert.fail('live lock was stolen')),file===registration?{code:'REGISTER_LOCK_BUSY'}:/lease busy/);
  fs.unlinkSync(file);
  await acquire(()=>assert.equal(get(file).pid,process.pid));
 }
});

test('terminal lease can reclaim a dead instance and an old empty file, and preserves EPERM',async t=>{
 const directory=temporary(t),file=path.join(directory,'terminal-writes','pty.lock');
 write(file,'');old(file);
 await withTerminalLease(directory,'pty',()=>assert.match(get(file).token,/^[a-f0-9-]+$/),{waitMs:60});
 const owner={pid:process.pid,token:'old-instance',processCreated:String(BigInt(await processCreated(process.pid))-1n)};
 write(file,owner);
 const probe=permissionProbe(t,process.pid);
 await assert.rejects(withTerminalLease(directory,'pty',()=>assert.fail('EPERM lock stolen'),{waitMs:0}),/lease busy/);
 assert.deepEqual(get(file),owner);
 probe.mock.restore();
 await withTerminalLease(directory,'pty',()=>assert.notEqual(get(file).token,owner.token));
 assert.equal(fs.existsSync(file),false);
});

test('cleanup recognizes a live stale-mtime coordinator and leaves live cleanup locks intact',async t=>{
 const root=temporary(t),registry=path.join(root,'registry'),agentsRoot=path.join(root,'agents'),file=path.join(registry,'coordinator.lock');
 fs.mkdirSync(agentsRoot);
 const owner={pid:process.pid,token:'cleanup-probe',processCreated:await processCreated(process.pid),startedAt:new Date().toISOString()};
 write(file,owner);old(file);
 assert.deepEqual(readServiceState(registry),{running:true});
 const preview=await disposePreview({registry,agentsRoot});
 const args={registry,agentsRoot,reviewHash:preview.reviewHash,backupDir:path.join(root,'backup'),journalFile:path.join(root,'journal.json')};
 assert.equal((await disposeApply(args)).code,'CLEANUP_SERVICE_STATE_CHANGED');
 write(file,{...owner,tool:'plugin-cleanup'});old(file);
 assert.equal((await disposeApply(args)).code,'CLEANUP_SERVICE_STATE_CHANGED');
 assert.equal(get(file).token,owner.token);
 fs.writeFileSync(file,Buffer.alloc(16));old(file);
 assert.deepEqual(readServiceState(registry),{running:false});
 const fault=failOwnerWrite(t,'ENOSPC');
 assert.equal((await disposeApply(args)).code,'ENOSPC');
 fault.closed();fault.restore();
 assert.equal(fs.existsSync(file),false);
 assert.equal((await disposeApply(args)).ok,true);
});

test('migration maintenance recovers an abandoned empty lock and .recover and rolls back a failed publication', {skip:process.platform!=='win32'},async t=>{
 const {fixture,options}=await import('../../deploy/test-support.mjs');
 const spec=fixture(t),file=path.join(spec.evidence,'migration.lock'),claim=file+'.recover';
 const uri=new URL('../../deploy/engine.mjs?m3-maintenance-test',import.meta.url);
 const hook=registerHooks({load(url,context,next){
  const result=next(url,context);
  if(url!==uri.href)return result;
  const source=String(result.source);
  const from=source.indexOf('async function withLegacyMaintenance('),to=source.indexOf('function ownedSettings(',from);
  assert(from>=0&&to>from);
  const lockFlow=source.slice(from,to).replaceAll('maintenanceIdentity(s,o,recovery,','o.reviewedIdentity(s,o,recovery,');
  return {...result,source:source.slice(0,from)+lockFlow+source.slice(to)+'\nexport {withLegacyMaintenance};'};
 }});
 const fixtureOptions={...options,reviewedIdentity:()=>({source:'pinned-candidate',cli:'pinned-cli'})};
 let run;
 try{({withLegacyMaintenance:run}=await import(uri.href));}finally{hook.deregister();}
 write(file,'');old(file);fs.mkdirSync(claim);old(claim);
 await run(spec,fixtureOptions,()=>{assert.equal(get(file).pid,process.pid);assert.equal(fs.existsSync(claim),false);});
 assert.equal(fs.existsSync(file),false);
 const fault=failOwnerWrite(t,'EIO');
 await assert.rejects(run(spec,fixtureOptions,()=>assert.fail('work ran without lock')),{code:'EIO'});
 fault.closed();fault.restore();
 assert.equal(fs.existsSync(file),false);
 await run(spec,fixtureOptions,()=>assert.equal(get(file).pid,process.pid));
});

function hotFixture(t){
 const root=temporary(t),home=path.join(root,'home'),state=path.join(root,'state'),registry=path.join(root,'registry');
 const lock=path.join(state,'hot-update.lock'),history=path.join(state,'hot-update-history.json');
 const listing=path.join(root,'listing'),update=path.join(root,'update'),releaseLs=path.join(root,'ls-release'),releaseUpdate=path.join(root,'update-release');
 const plugin='terminal-claude-provider',script=path.join(root,'paseo.mjs'),cli=path.join(root,process.platform==='win32'?'paseo.cmd':'paseo');
 write(path.join(home,'plugin-data',plugin,'trusted-roots.json'),{runtimeFile:path.join(registry,'runtime.json')});
 write(path.join(state,'current-plugin.json'),{commit:rev1});
 write(cli,process.platform==='win32'?'@"'+process.execPath+'" "'+script+'" %*\r\n':'#!/bin/sh\nexec "'+process.execPath+'" "'+script+'" "$@"\n');
 if(process.platform!=='win32')fs.chmodSync(cli,0o700);
 write(script,'import fs from "node:fs";import {setTimeout as wait} from "node:timers/promises";'+
  'const [file,release,reply]=process.argv[3]==="ls"?'+JSON.stringify([listing,releaseLs,[{id:plugin,installation:{currentRevision:rev1}}]])+':'+
  JSON.stringify([update,releaseUpdate,[{id:plugin,outcome:'updated',plugin:{installation:{currentRevision:rev2}}}]])+';'+
  'fs.writeFileSync(file,"started");const end=Date.now()+8000;while(!fs.existsSync(release)&&Date.now()<end)await wait(10);console.log(JSON.stringify(reply));');
 return {registry,lock,history,listing,update,releaseLs,releaseUpdate,
  options:{home,'state-root':state,'paseo-cmd':cli,'wait-timeout':'0'}};
}

test('slow installed revision observes newly started foreground work before the update command',async t=>{
 const f=hotFixture(t),updating=hotUpdate(f.options),failure=assert.rejects(updating,{code:'PLUGIN_BUSY'});
 await until(()=>fs.existsSync(f.listing));
 assert.match(get(f.lock).processCreated,/^\d+$/);
 write(path.join(f.registry,'foreground',randomUUID()+'.json'),{v:1,pid:process.pid,state:'foreground',processCreated:await processCreated(process.pid)});
 write(f.releaseLs,'');
 await failure;
 assert.equal(fs.existsSync(f.update),false);
 assert.equal(fs.existsSync(f.lock),false);
});

test('atomic hot lock recovers an empty residue, refuses lost-owner history writes, and preserves newer history',async t=>{
 const f=hotFixture(t);
 write(f.lock,'');old(f.lock);
 const originalWrite=fs.writeFileSync;
 const mock=t.mock.method(fs,'writeFileSync',(file,data,...args)=>{
  if(typeof file==='string'&&file.startsWith(f.lock+'.')&&!file.includes('.claim-')&&JSON.parse(data).v===1){
   assert.equal(fs.statSync(f.lock).size,0);
   throw Object.assign(Error('disk full'),{code:'ENOSPC'});
  }
  return originalWrite(file,data,...args);
 });
 await assert.rejects(hotUpdate(f.options),{code:'ENOSPC'});
 mock.mock.restore();
 assert.equal(fs.statSync(f.lock).size,0);
 const pending=hotUpdate(f.options),rejected=assert.rejects(pending,{code:'HOT_UPDATE_LOCK_LOST'});
 await until(()=>fs.existsSync(f.listing));
 write(f.releaseLs,'');
 await until(()=>fs.existsSync(f.update));
 const successor={...get(f.lock),token:'successor'};
 write(f.lock,successor);
 write(f.releaseUpdate,'');
 await rejected;
 assert.deepEqual(get(f.lock),successor);
 assert.equal(fs.existsSync(f.history),false);
 fs.unlinkSync(f.lock);fs.unlinkSync(f.update);fs.unlinkSync(f.releaseUpdate);
 const updating=hotUpdate(f.options);
 await until(()=>fs.existsSync(f.update));
 const prior={action:'update',fromCommit:'0'.repeat(40),toCommit:rev1};
 write(f.history,[prior]);
 write(f.releaseUpdate,'');
 assert.equal((await updating).toCommit,rev2);
 assert.deepEqual(get(f.history).slice(0,1),[prior]);
 assert.equal(get(f.history).length,2);
});

test('isolates corrupt approval JSON and detects live starting records, excluding expired, exited and recycled identities',async t=>{
 const registry=temporary(t),created=await processCreated(process.pid),stale=String(BigInt(created)-1n);
 const approval=path.join(registry,'interactions','run');
 write(path.join(approval,'broken.json'),'{');
 write(path.join(approval,'live.json'),{state:'pending',owner:{pid:process.pid,processCreated:created}});
 write(path.join(approval,'recycled.json'),{state:'pending',owner:{pid:process.pid,processCreated:stale}});
 write(path.join(approval,'expired.json'),{state:'pending',deadline:Date.now()-1});
 const binding={v:1,state:'starting',agentId,acpSessionId:sid,runId,startedAt:new Date().toISOString()};
 write(managedPath(registry,sid),binding);
 const started=path.join(registry,'launch','run.started.json'),exit=path.join(registry,'launch','run.exit.json');
 write(started,{pid:process.pid,processCreated:created,runId,agentId});
 assert.deepEqual((await activeUpgradeWork(registry)).map(x=>x.kind),['approval','starting']);
 const probe=permissionProbe(t,process.pid);
 assert((await activeUpgradeWork(registry)).some(x=>x.id==='recycled.json'));
 probe.mock.restore();
 write(exit,{pid:process.pid,runId,agentId,exitedAt:new Date().toISOString()});
 assert.deepEqual((await activeUpgradeWork(registry)).map(x=>x.kind),['approval']);
 fs.unlinkSync(exit);
 write(managedPath(registry,sid),{...binding,startedAt:'2000-01-01T00:00:00Z'});
 write(started,{pid:process.pid,runId,agentId});
 assert.deepEqual((await activeUpgradeWork(registry)).map(x=>x.kind),['approval']);
 fs.unlinkSync(started);
 assert.deepEqual((await activeUpgradeWork(registry)).map(x=>x.kind),['approval']);
});

const prompt=['─'.repeat(50),'❯ ','─'.repeat(50),''];
const panel=['Background work is running','The following will stop when you exit:','shell · sleep 90',
 '❯ 1. Exit and stop tasks','2. Move to background and exit','3. Stay','Enter to confirm · Esc to cancel'];
function seedDelivery(directory){
 const file=path.join(directory,'delivery',runId+'.json');
 write(file,{v:1,runId,terminalId:pty.id,recordMap:{},entries:[
  {id:'waiting',body:'waiting',display:'waiting',state:'queued',createdAt:Date.now()},
  {id:'uncertain',body:'old',display:'old',state:'unverified',createdAt:Date.now()},
 ]});
 return file;
}
function managedFixture(t,{background=false,newer=false,unknownPanel=false}={}){
 const directory=temporary(t),file=managedPath(directory,sid),intentFile=path.join(directory,'intents',sid+'.json');
 const effectiveOptions=defaults(),pendingOptions={...effectiveOptions,mode:'bypassPermissions'};
 const binding={v:1,agentId,acpSessionId:sid,runId,epoch:1,terminalId:pty.id,launchName:pty.name,workspaceId:pty.workspaceId,
  cwd:directory,state:'running',claudeSessionId:'claude-session',effectiveOptions,pendingOptions,directMcp:true};
 const intent={agentId,acpSessionId:sid,activateRequest:'active',restartRequest:'switch',restartReason:'options',
  resumeRequest:'switch',pendingOptions,optionsRevision:1};
 const reg={v:1,managedAgentId:agentId,managedSessionId:sid,runId,sessionId:'claude-session',terminalId:pty.id,workspaceId:pty.workspaceId,transcriptPath:path.join(directory,'transcript')};
 write(file,binding);write(intentFile,intent);write(registrationPath(directory,pty.id),reg);write(reg.transcriptPath,'');
 const queue=seedDelivery(directory);
 let clock=0,live=true,submitted=false,cancelled=false,kills=0;
 const writes=[];
 const owner=new ManagedOwner({directory,runtime:{hiddenTerminal:true},log(){}});
 owner.now=()=>clock;owner.pause=async ms=>{clock+=ms;await wait(5);};
 const client={isConnected:true,
  async listTerminals(){return {terminals:live?[pty]:[]};},
  async captureTerminal(){return {lines:!submitted||cancelled?prompt:unknownPanel?['unknown panel']:panel};},
  async sendTerminalInput(id,{data}){
   assert.equal(id,pty.id);
   assert.equal(archived(directory,pty.id,runId),false);
   writes.push(data);
   if(data==='\r'&&!submitted){
    submitted=true;
    if(!background&&!unknownPanel)live=false;
    if(newer)write(intentFile,{...intent,optionsRevision:2,pendingOptions:{...effectiveOptions,mode:'plan'}});
   }else if(data==='\x1b')cancelled=true;
   return {};
  },
  async killTerminal(id){assert.equal(id,pty.id);kills++;live=false;return {};},
  async fetchAgent(){return {agent:{id:agentId,cwd:directory,provider:'terminal-claude',persistence:{sessionId:sid}}};}
 };
 return {directory,owner,client,file,reg,binding,intent,intentFile,queue,writes,
  get kills(){return kills;},get live(){return live;},
  async run(){owner.scheduleStop(client,binding,[pty],{bindings:{}},async()=>{},intent,file,false);await Promise.all(owner.stops.values());return get(file);}};
}
function queueStates(file){return Object.fromEntries(get(file).entries.map(row=>[row.id,row.state]));}

for(const newer of [false,true])test('direct option switch cancels the background panel safely'+(newer?' and retains a newer revision':''),async t=>{
 const f=managedFixture(t,{background:true,newer}),b=await f.run();
 assert(f.writes.some(data=>data.includes('/exit')));
 assert.equal(f.writes.at(-1),'\x1b');
 assert.equal(b.state,'running');assert.equal(b.notice.kind,'options-restart-blocked');
 assert.equal(b.optionsRestartCancelled.runId,runId);
 assert.deepEqual(b.pendingOptions,newer?{...b.effectiveOptions,mode:'plan'}:b.effectiveOptions);
 assert.deepEqual(get(f.intentFile).pendingOptions,b.pendingOptions);
 assert.equal(archived(f.directory,pty.id,runId),false);
 assert.equal(f.kills,0);assert.equal(f.live,true);
 assert.deepEqual(queueStates(f.queue),{waiting:'queued',uncertain:'unverified'});
});

test('direct option exit rejects a registration for a different workspace before writing',async t=>{
 const f=managedFixture(t);
 write(registrationPath(f.directory,pty.id),{...f.reg,workspaceId:'foreign'});
 assert.equal((await f.run()).state,'close-timeout');
 assert.deepEqual(f.writes,[]);
 assert.equal(f.kills,0);
 assert.equal(archived(f.directory,pty.id,runId),false);
});

test('direct clean option exit archives queued work and leaves the normal switch silent',async t=>{
 const f=managedFixture(t),b=await f.run();
 assert.equal(b.state,'archived');assert(!b.notice);assert.equal(f.kills,0);
 assert.equal(archived(f.directory,pty.id,runId),true);
 assert.deepEqual(queueStates(f.queue),{waiting:'cancelled',uncertain:'unverified'});
});

test('direct option exit with an unrecognized panel times out without archiving or killing',async t=>{
 const f=managedFixture(t,{unknownPanel:true}),b=await f.run();
 assert.equal(b.state,'close-timeout');assert.equal(f.kills,0);assert.equal(f.live,true);
 assert.equal(f.writes.filter(data=>data==='\r').length,1);
 assert.equal(archived(f.directory,pty.id,runId),false);
});

for(const route of ['stop','direct-close','direct-reopen'])test('direct '+route+' stops through the archive path and settles only queued delivery',async t=>{
 const f=managedFixture(t);
 write(path.join(f.directory,'launch',runId+'.exit.json'),{runId,agentId,exitedAt:new Date().toISOString(),pid:process.pid});
 if(route==='stop'){
  await f.owner.stop(f.client,f.binding,[pty],{reason:'stop'});
  assert.equal(f.binding.state,'archived');
 }else{
  delete f.binding.directMcp;
  f.binding.directMcp={path:'old-key'};
  const root=path.join(f.directory,'private');
  f.owner.runtime.nativeMcpPrivateRoot=root;
  if(route==='direct-close'){
   f.binding.directMcp=prepareDirectOpen(root,sid,{url:'http://127.0.0.1:1/mcp',headers:{}});
   f.intent.directMcp=f.binding.directMcp;f.intent.directClosed=true;
  }else{
   f.intent.directMcp={path:'new-key'};f.intent.directRestart=f.intent.activateRequest;
   f.client.listTerminals=async()=>({terminals:[]});
   f.owner.start=async()=>{};
  }
  await f.owner.tickBinding(f.client,[pty],{bindings:{}},async()=>{},f.intent,f.file,f.binding);
 }
 assert.equal(f.kills,1);assert.deepEqual(f.writes,[]);
 assert.equal(archived(f.directory,pty.id,runId),true);
 assert.deepEqual(queueStates(f.queue),{waiting:'cancelled',uncertain:'unverified'});
});

test('recoverStops filters seen journals and rotates failed entries before the healthy 33rd journal',async t=>{
 const f=managedFixture(t),dir=path.join(f.directory,'terminal-writes'),journal=path.join(dir,'stop-'+sid+'.json');
 const options={v:1,binding:f.binding,intent:f.intent,stopped:false,deactivate:false};
 const failed=Array.from({length:32},(_,i)=>path.join(dir,'stop-terminal-a'+String(i).padStart(2,'0')+'.json'));
 for(const file of failed){write(file,'{');f.owner.handoffSeen.add(file);}
 write(journal,options);
 await f.owner.recoverStops([],{bindings:{}},async()=>{});
 assert.equal(get(f.file).state,'archived');
 f.owner.handoffSeen.clear();f.owner.lastStopHandoff=undefined;
 write(f.file,f.binding);write(journal,options);
 await f.owner.recoverStops([],{bindings:{}},async()=>{});
 assert.equal(fs.existsSync(journal),true);
 await f.owner.recoverStops([],{bindings:{}},async()=>{});
 assert.equal(fs.existsSync(journal),false);
 assert.equal(get(f.file).state,'archived');
});

test('recoverStops removes same-generation keys after archive and leaves a reopened generation alone', {skip:process.platform!=='win32'},async t=>{
 const f=managedFixture(t),root=path.join(f.directory,'private'),journal=path.join(f.directory,'terminal-writes','stop-'+sid+'.json');
 f.owner.runtime.nativeMcpPrivateRoot=root;
 const key=prepareDirectOpen(root,sid,{url:'http://127.0.0.1:1/mcp',headers:{}}),
  successor=prepareDirectOpen(root,sid,{url:'http://127.0.0.1:2/mcp',headers:{}});
 const binding={...f.binding,directMcp:key},intent={...f.intent,directMcp:key};
 write(journal,{v:1,binding,intent,stopped:false,deactivate:true});
 write(f.file,{...binding,epoch:2,runId:'reopened',directMcp:successor});
 write(f.intentFile,{...intent,activateRequest:'new',directMcp:successor});
 await f.owner.recoverStops([],{bindings:{}},async()=>{});
 assert(fs.existsSync(successor.path));assert(fs.existsSync(key.path));assert.equal(get(f.file).runId,'reopened');
 f.owner.handoffSeen.clear();
 write(f.file,binding);write(f.intentFile,intent);
 await f.owner.recoverStops([],{bindings:{}},async()=>{});
 assert(!fs.existsSync(key.path));assert(fs.existsSync(successor.path));
 assert.equal(get(f.file).state,'archived');
});

test('hidden bypass confirmation closes the still-unregistered PTY and leaves retry guidance',async t=>{
 const f=managedFixture(t),b={...f.binding,state:'starting',startedAt:new Date().toISOString(),
  effectiveOptions:{...f.binding.effectiveOptions,mode:'bypassPermissions'}};
 write(f.file,b);fs.unlinkSync(registrationPath(f.directory,pty.id));
 write(path.join(f.directory,'launch',runId+'.json'),{agentId,acpSessionId:sid,runId,epoch:1,args:['--permission-mode','bypassPermissions']});
 f.client.captureTerminal=async()=>({lines:['WARNING: Claude Code running in Bypass Permissions mode',
  'By proceeding, you accept all responsibility for changes','❯ No, exit','Yes, I accept','Enter to confirm · Esc to cancel']});
 await f.owner.tickBinding(f.client,[pty],{bindings:{}},async()=>{},f.intent,f.file,b);
 assert.equal(f.kills,1);assert.equal(get(f.file).state,'start-failed');
 assert.equal(get(f.file).notice.kind,'bypass-confirmation-required');
});

test('direct EPERM retains the key and cannot confirm an exit', {skip:process.platform!=='win32'},async t=>{
 const directory=temporary(t),root=path.join(directory,'private'),pid=process.pid;
 const key=prepareDirectOpen(root,sid,{url:'http://127.0.0.1:1/mcp',headers:{}});
 const base=path.join(directory,'launch',runId),run={runId,agentId,acpSessionId:sid,directMcp:key};
 const identity={pid,createdAt:String(BigInt(await processCreated(pid))-504911232000000000n-1n)};
 write(base+'.json',run);write(base+'.started.json',{runId,agentId,...identity});
 permissionProbe(t,pid);
 assert.equal(directProcessAlive(identity),true);
 await sweepDirectKeysOnStartup(root,directory);
 assert(fs.existsSync(key.path));
 await assert.rejects(requestDirectExit(directory,run,{deadline:Date.now()+300,probeTimeoutMs:50}),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});
 assert.equal(fs.existsSync(base+'.exit.json'),false);
});

test('rollback accepts valid shim-backed and legacy launch artifacts and validates foreground markers',t=>{
 const root=temporary(t),registry=path.join(root,'registry'),stateRoot=path.join(root,'state'),install=stage,nodePath=process.execPath;
 const s={registry,stateRoot,install,nodePath};
 const shimsDir=path.join(stateRoot,'shims'),job='launch/run.json',runner='launch/run.bin/paseo-runner.mjs',settings='launch/run.settings.json';
 const spec={registry,stateRoot,shimsDir,runId,agentId,acpSessionId:sid,program:nodePath,args:[],hookPort:1234,runtimeFile:path.join(registry,'runtime.json')};
 const runnerSource=entry=>'import {runNativeCli} from '+JSON.stringify(pathToFileURL(entry).href)+
  ';process.exitCode=1;await runNativeCli('+JSON.stringify(path.join(registry,job))+',process.argv.slice(2));\n';
 const foreground='foreground/'+randomUUID()+'.json',mark={v:1,state:'foreground',pid:process.pid,processCreated:'42'};
 const check=(name,artifacts)=>{
  const records=Object.fromEntries(Object.entries(artifacts).map(([key,value])=>[key,Buffer.from(typeof value==='string'?value:JSON.stringify(value))]));
  const hashes=Object.fromEntries(Object.entries(records).map(([key,data])=>[key,createHash('sha256').update(data).digest('hex')]));
  return onlineProductChanges(s,{},hashes,()=>null,key=>records[key])(name,null,hashes[name]);
 };
 const legacy={...spec};delete legacy.stateRoot;delete legacy.shimsDir;
 const artifacts={[job]:spec,[runner]:runnerSource(path.join(shimsDir,'native-cli-shim.mjs')),
  [settings]:hookSettings({port:spec.hookPort,runtimeFile:spec.runtimeFile,node:nodePath,shimsDir}),[foreground]:mark};
 for(const name of Object.keys(artifacts))assert.equal(check(name,artifacts),true,name);
 assert.equal(check(runner,{[job]:legacy,[runner]:runnerSource(path.join(install,'native-identity.mjs'))}),true);
 assert.equal(check(runner,{...artifacts,[job]:{...spec,shimsDir:path.join(root,'outside')}}),false);
 assert.equal(check(runner,{...artifacts,[runner]:runnerSource(path.join(root,'evil.mjs'))}),false);
 assert.equal(check(job,{[job]:{...spec,runId:'wrong'}}),false);
 for(const [name,row] of [['foreground/invalid.json',mark],[foreground+'.tmp',mark],[foreground,{...mark,processCreated:null}],
  [foreground,{...mark,pid:0}],[foreground,{...mark,extra:true}]])assert.equal(check(name,{[name]:row}),false);
});

test('rollback rejects a shim-backed launch when its trusted settings omit the state root',t=>{
 const registry=temporary(t),job='launch/run.json';
 const launch={registry,shimsDir:path.join(registry,'shims'),runId,agentId,acpSessionId:sid,program:process.execPath,args:[]};
 const data=Buffer.from(JSON.stringify(launch)),digest=createHash('sha256').update(data).digest('hex');
 const check=onlineProductChanges({registry,install:stage}, {}, {[job]:digest},()=>null,()=>data);
 assert.equal(check(job,null,digest),false);
});

test('ManagedBridge caches fresh coordinator liveness and detects dead or reused leases',async t=>{
 const directory=temporary(t),lock=path.join(directory,'coordinator.lock');
 const created=await processCreated(process.pid);
 write(managedPath(directory,sid),{v:1,acpSessionId:sid,agentId,state:'running',runId,terminalId:'term-1',epoch:1});
 write(lock,{pid:process.pid,token:'live-tok',processCreated:created,startedAt:new Date().toISOString()});
 const bridge=new ManagedBridge({directMcp:true,directory,runtime:{url:'ws://127.0.0.1:1'},log(){}});
 bridge.sid=sid;bridge.intent={agentId,acpSessionId:sid};bridge.booted=true;bridge.lastTouch=Date.now();
 const first=await bridge.binding();
 assert.equal(first?.state,'running');
 assert.equal(bridge.booted,true);
 const checkedAt=bridge.coordinatorCheckedAt;
 assert(checkedAt>0);
 for(let i=0;i<5;i++){
  const row=await bridge.binding();
  assert.equal(row?.state,'running');
  assert.equal(bridge.coordinatorCheckedAt,checkedAt);
 }
 write(lock,{pid:process.pid,token:'reused-tok',processCreated:String(BigInt(created)-1n),startedAt:new Date().toISOString()});
 await assert.rejects(()=>bridge.binding());
 assert.equal(bridge.booted,false);
 bridge.booted=true;
 write(lock,{pid:process.pid,token:'live-tok',processCreated:created,startedAt:new Date().toISOString()});
 assert.equal((await bridge.binding())?.state,'running');
 const dead=spawn(process.execPath,['-e',''],{stdio:'ignore',windowsHide:true});
 await once(dead,'exit');
 write(lock,{pid:dead.pid,token:'dead-tok',processCreated:created,startedAt:new Date().toISOString()});
 await assert.rejects(()=>bridge.binding());
 assert.equal(bridge.booted,false);
});
