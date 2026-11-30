import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import childProcess,{execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';
import timers,{setTimeout as pause} from 'node:timers/promises';

const subject=()=>import('../../stage/terminal-chat/direct-mcp.mjs');
const setup=async (context,{beforeRemove}={})=>{
 const base=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/t3a/fixtures'));
 await fs.mkdir(base,{recursive:true});
 const folder=await fs.mkdtemp(path.join(base,'direct-mcp-'));
 context.after(async()=>{
  await beforeRemove?.();
  await fs.rm(folder,{recursive:true,force:true});
 });
 return path.join(folder,'private');
};
const upstream=marker=>({url:'http://127.0.0.1:31741/mcp/agents?callerAgentId=agent',headers:{authorization:marker,'x-example':'example'}});
const sessionId='terminal-direct-fixture';
const otherId='terminal-other-fixture';

function currentIdentity(){
 const createdAt=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-Process -Id ${process.pid}).StartTime.ToFileTimeUtc()`],{windowsHide:true,encoding:'utf8'}).trim();
 assert.match(createdAt,/^\d{17,18}$/);
 return {pid:process.pid,createdAt};
}
async function sweepFixture(context,{live=false,unrelated=false}={}){
 const {prepareDirectOpen}=await subject(),root=await setup(context),directory=path.join(path.dirname(root),'registry'),runId=randomUUID(),agentId=randomUUID();
 const key=prepareDirectOpen(root,otherId,upstream(randomUUID()));
 const launch=path.join(directory,'launch');
 await fs.mkdir(launch,{recursive:true});
 await fs.writeFile(path.join(launch,runId+'.json'),JSON.stringify({runId,agentId,acpSessionId:otherId,directMcp:key}));
 const started=identity=>fs.writeFile(path.join(launch,runId+'.started.json'),JSON.stringify({runId,agentId,...identity}));
 if(live)await started(currentIdentity());
 const unknown=path.join(path.dirname(key.path),'unrelated.json');
 if(unrelated)await fs.writeFile(unknown,'unrelated');
 return {root,directory,key,unknown,started,run:{runId,agentId,acpSessionId:otherId,directMcp:key}};
}

test('返工1 EPERM conservatively retains key and does not synthesize exit',async context=>{
 const {sweepDirectKeysOnStartup,requestDirectExit}=await subject(),{root,directory,key,run,started}=await sweepFixture(context);
 await started({pid:4,createdAt:currentIdentity().createdAt});
 await sweepDirectKeysOnStartup(root,directory);
 await fs.access(key.path);
 await assert.rejects(requestDirectExit(directory,run,{deadline:Date.now()+100}),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});
});

test('返工1 a live PID with a different creation time permits rotation and close',async context=>{
 const {prepareDirectOpen,sweepDirectKeysOnStartup,requestDirectExit}=await subject(),{root,directory,key,run,started}=await sweepFixture(context);
 const identity=currentIdentity();
 await started({...identity,createdAt:String(BigInt(identity.createdAt)-1n)});
 await requestDirectExit(directory,run);
 const next=prepareDirectOpen(root,otherId,upstream(randomUUID()),key);
 await requestDirectExit(directory,run);
 await sweepDirectKeysOnStartup(root,directory);
 for(const filename of [key.path,next.path])await assert.rejects(fs.stat(filename),{code:'ENOENT'});
});

test('返工1 malformed process identity keeps only its own key and reports a bounded diagnostic',async context=>{
 const {prepareDirectOpen,sweepDirectKeysOnStartup}=await subject(),{root,directory,key,started}=await sweepFixture(context);
 await started({pid:process.pid});
 const other=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 const diagnostics=[];
 await sweepDirectKeysOnStartup(root,directory,code=>diagnostics.push(code));
 await fs.access(key.path);
 await assert.rejects(fs.stat(other.path),{code:'ENOENT'});
 assert.deepEqual(diagnostics,['DIRECT_MCP_PROCESS_IDENTITY_INVALID']);
});

test('startup sweeps a key from another session without a live registered run',async context=>{
 const {sweepDirectKeysOnStartup}=await subject(),{root,directory,key}=await sweepFixture(context);
 await sweepDirectKeysOnStartup(root,directory);
 await assert.rejects(fs.stat(key.path),{code:'ENOENT'});
});

test('startup preserves a live key from another session while deleting an orphan',async context=>{
 const {prepareDirectOpen,sweepDirectKeysOnStartup}=await subject(),{root,directory,key}=await sweepFixture(context,{live:true});
 const orphan=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 await sweepDirectKeysOnStartup(root,directory);
 await fs.access(key.path);
 await assert.rejects(fs.stat(orphan.path),{code:'ENOENT'});
});

test('startup leaves unrelated filenames untouched',async context=>{
 const {sweepDirectKeysOnStartup}=await subject(),{root,directory,unknown}=await sweepFixture(context,{unrelated:true});
 await sweepDirectKeysOnStartup(root,directory);
 assert.equal(await fs.readFile(unknown,'utf8'),'unrelated');
});

test('a header-only change produces a new protected version',async context=>{
 const {prepareDirectOpen}=await subject(),root=await setup(context);
 const previous=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 const next=prepareDirectOpen(root,sessionId,upstream(randomUUID()),previous);
 assert.notEqual(next.sha256,previous.sha256);
 assert.notEqual(next.path,previous.path);
 await fs.access(previous.path);
});

test('equal normalized headers reuse the current version and absent open never writes a key',async context=>{
 const {prepareDirectOpen}=await subject(),root=await setup(context),marker=randomUUID();
 assert.equal(prepareDirectOpen(root,sessionId,null),null);
 await assert.rejects(fs.stat(root),{code:'ENOENT'});
 const previous=prepareDirectOpen(root,sessionId,upstream(marker));
 const equal=prepareDirectOpen(root,sessionId,{...upstream(marker),headers:{'x-example':'example',Authorization:marker}},previous);
 assert.deepEqual(equal,previous);
 assert.deepEqual(await fs.readdir(path.dirname(previous.path)),[path.basename(previous.path)]);
});

test('unsafe key-directory ACL prevents the first launch',async context=>{
 const {prepareDirectOpen,removeDirectKey}=await subject(),{root,directory,bridge}=await bridgeFixture(context),marker=randomUUID();
 const ref=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 removeDirectKey(root,sessionId,ref);
 execFileSync('icacls.exe',[path.dirname(ref.path),'/grant','*S-1-1-0:(R)'],{windowsHide:true,stdio:'ignore'});
 await assert.rejects(bridge.open(sessionId,path.dirname(root),false,{mcpServers:servers(marker)}),{code:'MCP_PRIVATE_ACL_FAILED'});
 await assert.rejects(fs.stat(path.join(directory,'launch')),{code:'ENOENT'});
 assert.deepEqual(await fs.readdir(path.dirname(ref.path)),[]);
});

test('synthetic marker exists in exactly one key file and never in reference or CLI arguments',async context=>{
 const {prepareDirectOpen,directLaunchArgs,removeDirectKey}=await subject(),root=await setup(context),marker=randomUUID();
 const ref=prepareDirectOpen(root,sessionId,upstream(marker));
 const args=directLaunchArgs(root,sessionId,ref,['--resume','fixture-uuid']);
 assert.deepEqual(args,['--resume','fixture-uuid','--mcp-config',ref.path]);
 assert.equal(JSON.stringify({args,ref}).includes(marker),false);
 const files=await fs.readdir(root,{recursive:true,withFileTypes:true});
 const matches=[];
 for(const file of files.filter(entry=>entry.isFile())){
  const filename=path.join(file.parentPath,file.name);
  if((await fs.readFile(filename,'utf8')).includes(marker))matches.push(filename);
 }
 assert.deepEqual(matches,[ref.path]);
 removeDirectKey(root,sessionId,ref);
 assert.deepEqual(await fs.readdir(path.dirname(ref.path)),[]);
});

const run={runId:'fixture-run',agentId:'fixture-agent'};
const exit={...run,pid:1729,exitedAt:'2026-11-19T08:00:00.000Z'};
const url='ws://127.0.0.1:31741/ws';
const servers=marker=>[{name:'paseo',type:'http',url:'http://127.0.0.1:31741/mcp/agents?callerAgentId='+run.agentId,headers:[{name:'authorization',value:marker}]}];
async function bridgeFixture(context,options){
 const {ManagedBridge}=await import('../../stage/terminal-chat/managed-bridge.mjs');
 const root=await setup(context,options),directory=path.join(path.dirname(root),'registry'),runtimeFile=path.join(directory,'runtime.json');
 const runtime={managedEnabled:true,nativeMcpPrivateRoot:root,registry:directory,url,claudePath:process.execPath};
 await fs.mkdir(directory,{recursive:true});
 const put=(file,row)=>fs.writeFile(path.join(directory,file),JSON.stringify(row));
 await put('runtime.json',runtime);
 await put('coordinator.lock',{...currentIdentity(),token:randomUUID(),directMcpReady:true});
 const oldAgent=process.env.PASEO_AGENT_ID;
 process.env.PASEO_AGENT_ID=run.agentId;
 context.after(()=>{if(oldAgent===undefined)delete process.env.PASEO_AGENT_ID;else process.env.PASEO_AGENT_ID=oldAgent;});
 return {root,directory,runtime,runtimeFile,put,bridge:new ManagedBridge({directory,runtimeFile,log:()=>{},directMcp:true})};
}

async function ownerFixture(context,options){
 const {ManagedOwner,managedPath}=await import('../../stage/terminal-chat/managed-owner.mjs');
 const fixture=await bridgeFixture(context,options),{prepareDirectOpen}=await subject();
 const {root,directory,put,runtime}=fixture,ref=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 const binding={...run,acpSessionId:sessionId,state:'running',epoch:1,terminalId:'fixture-terminal',directMcp:ref};
 const intent={...binding,activateRequest:randomUUID()};
 for(const name of ['managed','intents','launch'])await fs.mkdir(path.join(directory,name));
 await put('managed/'+sessionId+'.json',binding);
 await put('intents/'+sessionId+'.json',intent);
 return {...fixture,ref,binding,intent,file:managedPath(directory,sessionId),ManagedOwner};
}

function exitClock(context,simulate){
 let now=Date.now();
 const timeouts=[];
 const clock=context.mock.method(Date,'now',()=>now);
 const wait=context.mock.method(timers,'setTimeout',async ms=>{now+=ms;});
 const exec=context.mock.method(childProcess,'execFile',(_program,args,{timeout},callback)=>{
  assert.match(args.at(-1),/Get-Process -Id /);
  timeouts.push(timeout);
  const {duration=0,error=null,identity}=simulate(timeout);
  now+=duration;
  callback(error,JSON.stringify(identity));
 });
 syncBuiltinESMExports();
 context.after(()=>{
  for(const hook of [clock,wait,exec])hook.mock.restore();
  syncBuiltinESMExports();
 });
 return timeouts;
}

test('返工1 real bridge and owner cannot publish a launch job while the previous Claude is still alive',async context=>{
 const {bridge,runtime,root,directory,binding,file,put,ManagedOwner,ref}=await ownerFixture(context);
 const identity=currentIdentity();
 await put('launch/'+run.runId+'.started.json',{...run,...identity,terminalId:binding.terminalId});
 exitClock(context,()=>({identity}));
 const owner=new ManagedOwner({directory,runtime,log:()=>{}});
 let creates=0;
 const client={createTerminal:async()=>{creates++;throw Error('unexpected launch');}};
 await Promise.all([
  assert.rejects(bridge.open(sessionId,path.dirname(root),true,{mcpServers:servers(randomUUID())}),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'}),
  assert.rejects(owner.start(client,{...binding},file,{directMcp:ref}),{code:'DIRECT_MCP_EXIT_UNCONFIRMED'}),
 ]);
 assert.equal(creates,0);
 assert.deepEqual(await fs.readdir(path.join(directory,'launch')),[run.runId+'.started.json']);
});

for(const {label,budget,duration,expected,probes} of [
 {label:'does not start a probe with only 50 ms remaining',budget:50,expected:'DIRECT_MCP_EXIT_UNCONFIRMED',probes:[]},
 {label:'reports exit unconfirmed if a full probe fails at the deadline',budget:500,expected:'DIRECT_MCP_EXIT_UNCONFIRMED',probes:[500]},
 {label:'keeps the probe error when it fails before the deadline',budget:1000,duration:20,expected:'DIRECT_MCP_PROCESS_PROBE_FAILED',probes:[500]},
])test('返工3 exit gate '+label,async context=>{
 const {requestDirectExit}=await subject();
 const root=await setup(context),directory=path.dirname(root),launch=path.join(directory,'launch');
 await fs.mkdir(launch);
 const started=path.join(launch,run.runId+'.started.json');
 await fs.writeFile(started,JSON.stringify({...run,pid:process.pid,createdAt:'134134560000000000'}));
 const timeouts=exitClock(context,timeout=>({duration:duration??timeout,error:Object.assign(Error('fixture probe timeout'),{code:'ETIMEDOUT'})}));
 await assert.rejects(requestDirectExit(directory,run,{deadline:Date.now()+budget,probeTimeoutMs:500}),{code:expected});
 assert.deepEqual(timeouts,probes);
});

const hooks={
 snapshot:`import {registerHooks} from 'node:module';
 registerHooks({load(url,ctx,next){const loaded=next(url,ctx);if(!url.endsWith('/native-mcp-open.mjs'))return loaded;
 const source=String(loaded.source).replace(' if(servers===undefined)return null;',' throw Error(JSON.stringify(servers));');
 return {...loaded,source};}});`,
 powershell:`import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';
 const original=cp.execFileSync;
 cp.execFileSync=(program,args,options)=>{
 if(args?.includes('-EncodedCommand')&&options?.input&&JSON.parse(options.input).operation==='direct-write'){
 const source=Buffer.from(args.at(-1),'base64').toString('utf16le');
 const changed=source.replace('[IO.File]::Move($temp,$file)','throw ([string]$v.content)');
 if(changed===source)throw Error('fixture missed write anchor');
 args=[...args.slice(0,-1),Buffer.from(changed,'utf16le').toString('base64')];
 }
 return original(program,args,options);};
 syncBuiltinESMExports();`,
};
for(const scenario of ['invalid-snapshot','powershell','snapshot'])test('返工1 failure leak scan: '+scenario,async context=>{
 const fixture=await bridgeFixture(context),{root,directory,runtimeFile}=fixture;
 const marker=randomUUID(),mcpServers=servers(marker);
 if(scenario==='invalid-snapshot')mcpServers[0].url+='&unexpected=1';
 const hook=hooks[scenario],args=[...(hook?['--import','data:text/javascript;base64,'+Buffer.from(hook).toString('base64')]:[]),path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs'),'--terminal-chat-direct-mcp'];
 const env=Object.fromEntries(['SystemRoot','WINDIR','ComSpec','PATHEXT','PATH'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
 const home=path.dirname(root);
 Object.assign(env,{HOME:home,USERPROFILE:home,CLAUDE_CONFIG_DIR:home,CLAUDE_SECURESTORAGE_CONFIG_DIR:home,TERMINAL_CHAT_REGISTRY:directory,TERMINAL_CHAT_RUNTIME:runtimeFile,TERMINAL_CHAT_LOG_DIR:directory,PASEO_AGENT_ID:run.agentId});
 const child=spawn(process.execPath,args,{cwd:home,env,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const timer=setTimeout(()=>child.kill(),20000);
 const captured=[];
 for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>captured.push(chunk));
 child.stdin.end(JSON.stringify({jsonrpc:'2.0',id:1,method:'session/new',params:{cwd:home,mcpServers}})+'\n');
 const [code]=await once(child,'close');
 clearTimeout(timer);
 assert.equal(code,0);
 const raw=Buffer.concat(captured);
 assert.match(raw.toString('utf8'),/"error":/);
 const files=(await fs.readdir(home,{recursive:true,withFileTypes:true})).filter(entry=>entry.isFile());
 const results=[raw,Buffer.from(JSON.stringify(args))];
 for(const file of files)results.push(await fs.readFile(path.join(file.parentPath,file.name)));
 for(const bytes of results)for(const encoding of ['utf8','utf16le'])assert.equal(bytes.includes(Buffer.from(marker,encoding)),false,'synthetic marker leaked');
});

test('返工1 deletion via managed owner stop removes the key only after exit',async context=>{
 const {runtime,directory,binding,intent,file,put,ManagedOwner,ref}=await ownerFixture(context);
 let now=1000;
 const owner=new ManagedOwner({directory,runtime,log:()=>{}});
 owner.now=()=>now;
 const client={isConnected:true,fetchAgent:async()=>null},state={bindings:{}},save=async()=>{};
 await owner.tickBinding(client,[],state,save,intent,file,binding);
 now+=11000;
 await owner.tickBinding(client,[],state,save,intent,file,binding);
 const stopped=owner.stops.get(sessionId);
 assert.ok(stopped);
 await fs.access(ref.path);
 await put('launch/'+run.runId+'.exit.json',exit);
 await stopped;
 await assert.rejects(fs.stat(ref.path),{code:'ENOENT'});
});

test('返工1 close verifies and removes a key shared by binding and intent only once',async context=>{
 const {bridge,root,directory,put}=await bridgeFixture(context);
 await bridge.open(sessionId,path.dirname(root),false,{mcpServers:servers(randomUUID())});
 const ref=bridge.intent.directMcp;
 for(const folder of ['managed','launch'])await fs.mkdir(path.join(directory,folder));
 await put('managed/'+sessionId+'.json',{...run,acpSessionId:sessionId,directMcp:ref});
 await put('launch/'+run.runId+'.exit.json',exit);
 const original=childProcess.execFileSync;
 let removals=0;
 const intercepted=context.mock.method(childProcess,'execFileSync',(program,args,options)=>{
  if(args.includes('-EncodedCommand')&&options.input&&JSON.parse(options.input).operation==='direct-remove')removals++;
  return original(program,args,options);
 });
 syncBuiltinESMExports();
 try{await bridge.closeDirect();}finally{intercepted.mock.restore();syncBuiltinESMExports();}
 await assert.rejects(fs.stat(ref.path),{code:'ENOENT'});
 assert.equal(removals,1);
});

for(const deleted of [true,false])test('返工3 close handles a key deletion timeout '+(deleted?'after deletion':'before deletion'),async context=>{
 const {bridge,directory,runtime,intent,put,ref}=await ownerFixture(context);
 bridge.sid=sessionId;
 bridge.intent=intent;
 bridge.runtime=runtime;
 await put('launch/'+run.runId+'.exit.json',exit);
 const original=childProcess.execFileSync;
 let removals=0;
 const intercepted=context.mock.method(childProcess,'execFileSync',(program,args,options)=>{
  if(!args.includes('-EncodedCommand')||!options.input||JSON.parse(options.input).operation!=='direct-remove')return original(program,args,options);
  removals++;
  if(deleted)original(program,args,options);
  throw Object.assign(Error('fixture removal timeout'),{code:'ETIMEDOUT'});
 });
 syncBuiltinESMExports();
 try{
  if(deleted)await bridge.closeDirect();
  else await assert.rejects(bridge.closeDirect(),{code:'MCP_LAUNCH_LEASE_TIMEOUT'});
 }finally{intercepted.mock.restore();syncBuiltinESMExports();}
 const current=JSON.parse(await fs.readFile(path.join(directory,'intents',sessionId+'.json'),'utf8'));
 assert.equal(removals,1);
 if(deleted){
  await assert.rejects(fs.lstat(ref.path),{code:'ENOENT'});
  assert.equal(current.directClosed,true);
  assert.equal(current.directMcp,undefined);
 }else{
  await fs.access(ref.path);
  assert.deepEqual(current,intent);
 }
});

const probeError='DIRECT_MCP_PROCESS_PROBE_FAILED';
const fixtureCreation='134134560000000000';
async function until(label,read){
 const deadline=Date.now()+5000;
 do{
  const result=await read();
  if(result)return result;
  await pause(20);
 }while(Date.now()<deadline);
 assert.fail(label);
}
async function directLauncherFixture(context,scenario){
 let stopLauncher;
 const fixture=await ownerFixture(context,{beforeRemove:()=>stopLauncher?.()});
 const {root,directory,runtimeFile,binding,ref,put}=fixture;
 const marker=path.join(directory,'launch',run.runId);
 const jobFile=marker+'.json',dummy=marker+'.mjs',stop=marker+'.stop',recover=marker+'.recover';
 const cwd=import.meta.dirname,workspaceId='fixture-workspace';
 const bound={...binding,cwd,workspaceId,terminalWorkspaceId:workspaceId};
 await put('managed/'+sessionId+'.json',bound);
 await fs.writeFile(dummy,`import fs from 'node:fs';
const timer=setInterval(()=>{
 if(!fs.existsSync(${JSON.stringify(jobFile)})||fs.existsSync(${JSON.stringify(stop)})){
  clearInterval(timer);
  process.exitCode=17;
 }
},20);
`);
 const env={PASEO_AGENT_ID:run.agentId,PASEO_AGENT_CWD:cwd,PASEO_TERMINAL_ID:binding.terminalId,PASEO_WORKSPACE_ID:workspaceId};
 const job={...bound,registry:directory,runtimeFile,paseoCli:{program:process.execPath},args:[dummy],
  program:scenario==='spawn-fail'?path.join(cwd,'missing.exe'):process.execPath,
  nativeIdentity:{version:1,...run,cwd,workspaceId,acpSessionId:sessionId,env}};
 await fs.writeFile(jobFile,JSON.stringify(job));
 const hook=`import fs from 'node:fs';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
const scenario=${JSON.stringify(scenario)},recover=${JSON.stringify(recover)};
const originalSync=cp.execFileSync,original=cp.execFile;
const probe=args=>args.at(-1)?.includes('$row=Get-Process -Id ');
let attempts=0;
function command(){
 attempts++;
 process.stderr.write('fixture-probe\\n');
 if(scenario==='hang')return 'setTimeout(()=>{},4000)';
 if((scenario==='retry'&&attempts>1)||fs.existsSync(recover))return 'console.log('+JSON.stringify('{"createdAt":"${fixtureCreation}"}')+')';
 return 'process.exitCode=1';
}
cp.execFileSync=(file,args,options)=>probe(args)?originalSync(process.execPath,['-e',command()],options):originalSync(file,args,options);
cp.execFile=(file,args,options,callback)=>probe(args)?original(process.execPath,['-e',command()],options,callback):original(file,args,options,callback);
syncBuiltinESMExports();`;
 const isolated=Object.fromEntries(['SystemRoot','WINDIR','ComSpec','PATHEXT','PATH'].filter(key=>process.env[key]).map(key=>[key,process.env[key]]));
 const args=['--import','data:text/javascript;base64,'+Buffer.from(hook).toString('base64'),
  path.resolve(import.meta.dirname,'../../stage/terminal-chat/managed-launcher.mjs'),jobFile];
 const launcher=spawn(process.execPath,args,{cwd,env:{...isolated,...env,HOME:path.dirname(root),USERPROFILE:path.dirname(root)},stdio:['ignore','ignore','pipe'],windowsHide:true});
 const exited=once(launcher,'exit');
 const closed=once(launcher,'close');
 let stderr='';
 launcher.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
 stopLauncher=async()=>{
  await fs.writeFile(stop,'');
  if(launcher.exitCode===null&&launcher.signalCode===null)launcher.kill();
  await closed;
 };
 const receipt=async suffix=>{
  try{return JSON.parse(await fs.readFile(marker+suffix+'.json','utf8'));}
  catch(error){if(error.code==='ENOENT')return null;throw error;}
 };
 const probes=()=>stderr.split('fixture-probe\n').length-1;
 const failures=async()=>(await receipt('.started'))?.probeFailures??0;
 return {...fixture,launcher,exited,closed,receipt,stop,recover,probes,failures};
}

test('返工2 retry completes the startup identity after the first probe fails',async context=>{
 const {receipt,probes,failures}=await directLauncherFixture(context,'retry');
 const started=await until('missing complete startup receipt',async()=>{
  const value=await receipt('.started');
  return value?.createdAt&&value;
 });
 assert.equal(started.createdAt,fixtureCreation);
 assert.ok(started.pid>0);
 assert.equal(started.identityPending,undefined);
 assert.equal(probes(),2);
 assert.equal(await failures(),1);
 assert.equal(started.probeDiagnostic,probeError);
 assert.equal(await receipt('.exit'),null);
});

test('返工2 pending identity allows a real exit receipt and subsequent close',async context=>{
 const {bridge,root,intent,receipt,stop,closed,failures,ref}=await directLauncherFixture(context,'fail');
 bridge.sid=sessionId;
 bridge.intent=intent;
 bridge.runtime={nativeMcpPrivateRoot:root};
 await until('missing three failed probes',async()=>await failures()>=3);
 const started=await receipt('.started');
 assert.equal(started?.identityPending,true);
 assert.equal(started.probeDiagnostic,probeError);
 assert.equal(await receipt('.exit'),null);
 const exiting=Date.now();
 await fs.writeFile(stop,'');
 assert.equal((await closed)[0],17);
 const ended=await receipt('.exit');
 assert.equal(ended.pid,started.pid);
 assert.equal(ended.code,17);
 assert.ok(Date.parse(ended.exitedAt)>=exiting&&Date.parse(ended.exitedAt)<=Date.now());
 await bridge.closeDirect();
 await assert.rejects(fs.access(ref.path),{code:'ENOENT'});
});

test('返工2 background probe replaces the pending receipt after recovery',async context=>{
 const {receipt,recover,failures}=await directLauncherFixture(context,'fail');
 await until('missing three failed probes',async()=>await failures()>=3);
 const pending=await receipt('.started');
 assert.equal(pending?.identityPending,true);
 await fs.writeFile(recover,'');
 const complete=await until('background probe did not complete identity',async()=>{
  const value=await receipt('.started');
  return value?.createdAt&&value;
 });
 const {identityPending,probeFailures,...original}=pending;
 assert.deepEqual(complete,{...original,probeFailures:complete.probeFailures,createdAt:fixtureCreation});
 assert.ok(complete.probeFailures>=probeFailures);
 assert.equal(await receipt('.exit'),null);
});

test('返工2 pending identity without its launcher refuses to confirm exit',async context=>{
 const {requestDirectExit}=await subject();
 const {directory,binding,launcher,exited,closed,receipt,stop,failures,ref}=await directLauncherFixture(context,'fail');
 await until('missing three failed probes',async()=>await failures()>=3);
 const started=await receipt('.started');
 assert.equal(started?.identityPending,true);
 assert.ok(launcher.kill());
 await exited;
 await assert.rejects(requestDirectExit(directory,binding),{code:'DIRECT_MCP_PENDING_LAUNCHER_GONE'});
 await fs.writeFile(stop,'');
 await closed;
 await until('fixture child did not exit',()=>{
  try{process.kill(started.pid,0);return false;}
  catch(error){assert.equal(error.code,'ESRCH');return true;}
 });
 await assert.rejects(requestDirectExit(directory,binding),{code:'DIRECT_MCP_PENDING_LAUNCHER_GONE'});
 assert.equal(await receipt('.exit'),null);
 await fs.access(ref.path);
});

test('返工2 failed spawn still records that the child never started',async context=>{
 const {receipt,closed,probes}=await directLauncherFixture(context,'spawn-fail');
 assert.equal((await closed)[0],1);
 const ended=await receipt('.exit');
 assert.equal(ended.neverStarted,true);
 assert.equal(ended.pid,undefined);
 assert.ok(Number.isFinite(Date.parse(ended.exitedAt)));
 assert.equal(await receipt('.started'),null);
 assert.equal(probes(),0);
});

test('返工2 close stops the child while its startup probe hangs within 3 seconds',async context=>{
 const {bridge,root,intent,ref,receipt,closed,probes}=await directLauncherFixture(context,'hang');
 bridge.sid=sessionId;
 bridge.intent=intent;
 bridge.runtime={nativeMcpPrivateRoot:root};
 await until('startup probe did not start',()=>probes()>0);
 const started=performance.now();
 try{await bridge.closeDirect();}
 finally{context.diagnostic(`close_ms=${(performance.now()-started).toFixed(1)}`);}
 assert.ok(performance.now()-started<3000);
 const ended=await receipt('.exit');
 assert.ok(Number.isFinite(Date.parse(ended.exitedAt)));
 assert.equal(ended.neverStarted,undefined);
 await assert.rejects(fs.access(ref.path),{code:'ENOENT'});
 await closed;
});

test('a stalled exit never reaches the next launch',async()=>{
 const {settleDirectRun}=await subject(),events=[];
 await assert.rejects(async()=>{
  await settleDirectRun(run,{requestStop:async()=>events.push('stop'),readExit:async()=>({...exit,exitedAt:undefined}),wait:async()=>{},attempts:2});
  events.push('launch');
 },{code:'DIRECT_MCP_EXIT_UNCONFIRMED'});
 assert.deepEqual(events,['stop']);
});

for(const reason of ['close','archive','rotate'])test(`${reason} waits for the matching actual exit before key removal`,async()=>{
 const {settleDirectRun}=await subject(),events=[];
 await settleDirectRun(run,{requestStop:async()=>events.push('stop'),readExit:async()=>{
  if(!events.includes('stop'))return {...exit,agentId:'wrong'};
  events.push('exit');return exit;
 },wait:async()=>{},attempts:2});
 events.push('delete');
 if(reason==='rotate')events.push('launch');
 assert.deepEqual(events,reason==='rotate'?['stop','exit','delete','launch']:['stop','exit','delete']);
});
