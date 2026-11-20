import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import childProcess,{execFileSync,spawn} from 'node:child_process';
import {once} from 'node:events';
import {syncBuiltinESMExports} from 'node:module';

const subject=()=>import('../../stage/terminal-chat/direct-mcp.mjs');
const setup=async context=>{
 const base=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/t3a/fixtures'));
 await fs.mkdir(base,{recursive:true});
 const folder=await fs.mkdtemp(path.join(base,'direct-mcp-'));
 context.after(()=>fs.rm(folder,{recursive:true,force:true}));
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

test('返工1 EPERM is not a live owned process and startup can continue',async context=>{
 const {sweepDirectKeysOnStartup,requestDirectExit}=await subject(),{root,directory,key,run,started}=await sweepFixture(context);
 await started({pid:4,createdAt:currentIdentity().createdAt});
 await sweepDirectKeysOnStartup(root,directory);
 await assert.rejects(fs.stat(key.path),{code:'ENOENT'});
 await requestDirectExit(directory,run);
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
async function bridgeFixture(context){
 const {ManagedBridge}=await import('../../stage/terminal-chat/managed-bridge.mjs');
 const root=await setup(context),directory=path.join(path.dirname(root),'registry'),runtimeFile=path.join(directory,'runtime.json');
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

async function ownerFixture(context){
 const {ManagedOwner,managedPath}=await import('../../stage/terminal-chat/managed-owner.mjs');
 const fixture=await bridgeFixture(context),{prepareDirectOpen}=await subject();
 const {root,directory,put,runtime}=fixture,ref=prepareDirectOpen(root,sessionId,upstream(randomUUID()));
 const binding={...run,acpSessionId:sessionId,state:'running',epoch:1,terminalId:'fixture-terminal',directMcp:ref};
 const intent={...binding,activateRequest:randomUUID()};
 for(const name of ['managed','intents','launch'])await fs.mkdir(path.join(directory,name));
 await put('managed/'+sessionId+'.json',binding);
 await put('intents/'+sessionId+'.json',intent);
 return {...fixture,ref,binding,intent,file:managedPath(directory,sessionId),ManagedOwner};
}

test('返工1 real bridge and owner cannot publish a launch job while the previous Claude is still alive',async context=>{
 const {bridge,runtime,root,directory,binding,file,put,ManagedOwner,ref}=await ownerFixture(context);
 await put('launch/'+run.runId+'.started.json',{...run,...currentIdentity(),terminalId:binding.terminalId});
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
