import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test,{after} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {once,EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {projectRun} from './project-run-fixture.mjs';
import {withManagedProcessProbe} from './fixtures/close-owner-probe.mjs';
import {recordDirectLaunch,completeDirectLaunch,directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';

const doubles = new Map(Object.entries({
  '@getpaseo/plugin/server/acp': 'export const runAcpProvider=options=>({connect:async()=>globalThis.closeFixture.sdk(options)});',
  '@getpaseo/plugin/server/provider': 'export const PROVIDER_PROTOCOL_VERSION=1,negotiateProviderCapabilities=()=>[];',
  './server/host-settings': 'export function registerHostSettings(){return {settings:{read:async()=>({status:"ready",values:globalThis.closeFixture.settings})}}}',
  './server/trusted-bootstrap': 'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>({runtimeFile:"fixture",registry:"fixture"});',
  './server/transport.mjs': 'export const bridgeConnector=(...args)=>globalThis.closeFixture.makeConnector?.(...args)??globalThis.closeFixture.connector;export function readProviderCatalog(){} export async function archiveProviderSession(_,id){return await globalThis.closeFixture.recordArchive(id)}',
}));
const hooks=registerHooks({resolve(specifier,context,next){
  if (specifier === '@getpaseo/plugin' || specifier === 'zod') return next(specifier, {...context,parentURL:new URL('../../deploy/plugin-p1/package.json',import.meta.url).href});
  if(doubles.has(specifier))return {url:'data:text/javascript,'+encodeURIComponent(doubles.get(specifier)),shortCircuit:true};
  return next(specifier,context);
}});
const {default:contribute}=await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();
const deferred=()=>Promise.withResolvers();
const pause=delay;
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const config=()=>({cwd:process.cwd(),persist:true,settings:{},env:{PASEO_AGENT_ID:'close-fixture'},
  mcpServers:{paseo:{type:'http',url:'http://127.0.0.1:9/mcp/agents?callerAgentId=close-fixture',headers:{}}}});

async function fixture(t,{send='ack',exit='hold',force='hold',settings={},nativeId}={}){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  const timers=t.mock.method(globalThis,'setTimeout');
  const hold=deferred(),exited=deferred(),forced=deferred(),events=[],calls=[];
  let observed=null;
  exited.promise.then(()=>{observed={code:0};});
  forced.promise.then(()=>{observed={code:1};});
  let notify=()=>{},opens=0;
  const ack=id=>{notify({type:'session.closed',sessionId:'sid'});notify({type:'request.completed',requestId:id});};
  globalThis.closeFixture={
    settings,recordArchive:id=>calls.push(['archive',id]),
    sdk:()=>({onEvent(fn){notify=fn;return ()=>{notify=()=>{};};},close:async()=>{},
      async send(input){
        if(input.type==='session.open'){
          opens++;
          if(nativeId)notify({type:'session.opened',sessionId:'sid',capabilities:[],persistence:{version:1,data:{sessionId:nativeId}}});
          return;
        }
        calls.push(['send',Date.now()]);
        if(send==='ack')ack(input.requestId);
        if(send==='hold')await hold.promise;
      }}),
    connector:Object.assign(async()=>{},{
      exitStatus:()=>observed,waitForExit:()=>Promise.race([exited.promise,forced.promise]),
      async shutdown(detach){calls.push([detach?'detach':'shutdown',Date.now()]);if(exit==='hold')await exited.promise;observed={code:0};},
      async forceShutdown(){calls.push(['force',Date.now()]);if(force==='hold')await forced.promise;observed={code:1};},
    }),
  };
  t.after(()=>{delete globalThis.closeFixture;});
  let provider;
  contribute({handle(){},registerProvider(value){provider=value;}});
  const connect=async()=>{
    const connection=await provider.connect({versions:[1],capabilities:[],launch:{command:process.execPath,args:[],env:{}}});
    connection.onEvent(event=>events.push(event));
    return connection;
  };
  const connection=await connect();
  const open=(c=connection)=>c.send({type:'session.open',sessionId:'sid',requestId:'open',history:'skip',
    config:config()});
  await open();
  const close=(id='close',c=connection)=>c.send({type:'session.close',sessionId:'sid',requestId:id});
  const tick=async ms=>{await flush();t.mock.timers.tick(ms);await flush();};
  const failures=id=>events.filter(e=>e.type==='request.failed'&&e.requestId===id);
  const success=id=>events.filter(e=>e.type==='request.completed'&&e.requestId===id);
  return {ack,close,connect,connection,events,calls,timers,open,opens:()=>opens,tick,hold,exited,forced,failures,success,notify:event=>notify(event)};
}

test('idle probe defaults to bridge detach and archive still closes the saved run',async t=>{
  const f=await fixture(t,{exit:'ok',nativeId:'terminal-fixture'});
  await f.connection.send({type:'session.can_stop_runtime',requestId:'probe',sessionId:'sid'});
  assert.equal(f.events.find(event=>event.requestId==='probe').canStop,true);
  await f.close();
  assert.deepEqual(f.calls,[['detach',100]]);
  assert.equal(f.success('close').length,1);
  await f.connection.send({type:'session.archive',requestId:'archive',persistence:{version:1,data:{sessionId:'terminal-fixture'}}});
  assert.deepEqual(f.calls.at(-1),['archive','terminal-fixture']);
  assert.equal(f.success('archive').length,1);
});

test('active turns deny idle reclaim and explicit opt-in preserves a native close',async t=>{
  const f=await fixture(t,{exit:'ok',settings:{idleCloseTerminal:true}});
  f.notify({type:'session.turn',sessionId:'sid',turnId:'busy',state:'started'});
  await f.connection.send({type:'session.can_stop_runtime',requestId:'busy',sessionId:'sid'});
  assert.equal(f.events.find(event=>event.requestId==='busy').canStop,false);
  f.notify({type:'session.turn',sessionId:'sid',turnId:'busy',state:'completed'});
  await f.connection.send({type:'session.can_stop_runtime',requestId:'idle',sessionId:'sid'});
  assert.equal(f.events.find(event=>event.requestId==='idle').canStop,true);
  await f.close();
  assert.deepEqual(f.calls,[['send',100],['shutdown',100]]);
});

test('a blocked send consumes the acknowledgement budget from dispatch',async t=>{
  const f=await fixture(t,{send:'hold',exit:'ok'});const work=f.close();
  await f.tick(4999);assert.equal(f.calls.length,1);
  await f.tick(1);assert.deepEqual(f.calls,[['send',100],['shutdown',5100]]);
  await work;assert.equal(f.failures('close').length,1);
});
test('a sent close without an acknowledgement fails at 5000 ms',async t=>{
  const f=await fixture(t,{send:'none',exit:'ok'});const work=f.close();
  await f.tick(5000);assert.equal(f.failures('close').length,1);await work;
});
test('late acknowledgement cannot complete the timed out request',async t=>{
  const f=await fixture(t,{send:'none'});const work=f.close();
  await f.tick(5000);f.ack('close');f.exited.resolve();await f.tick(0);
  assert.equal(f.success('close').length,0);assert.equal(f.failures('close').length,1);await work;
});
test('a child still running at 10000 ms triggers one forced tree shutdown',async t=>{
  const f=await fixture(t);const work=f.close();await f.tick(9999);
  assert.deepEqual(f.calls.map(c=>c[0]),['send','shutdown']);
  await f.tick(1);assert.deepEqual(f.calls.at(-1),['force',10100]);f.forced.resolve();await work;
});
test('confirmed forced exit releases the SID and reports the missed graceful deadline',async t=>{
  const f=await fixture(t,{force:'ok'});const work=f.close();await f.tick(10000);
  assert.equal(f.failures('close')[0]?.error.code,'DIRECT_MCP_BRIDGE_CLOSE_FAILED');
  await work;await f.open();assert.equal(f.opens(),2);
});
test('unconfirmed forced exit answers once within the 17000 ms total',async t=>{
  const f=await fixture(t,{send:'hold'});const work=f.close();
  await f.tick(5000);await f.tick(10000);await f.tick(1999);assert.equal(f.failures('close').length,0);
  await f.tick(1);assert.equal(f.failures('close')[0]?.error.code,'DIRECT_MCP_EXIT_UNCONFIRMED');
  await work;f.ack('close');f.hold.resolve();await f.tick(0);assert.equal(f.success('close').length,0);
});
test('an unconfirmed close fences the same SID even on a new provider connection',async t=>{
  const f=await fixture(t);void f.close();await f.tick(10000);await f.tick(2000);
  const other=await f.connect();await f.open(other);
  assert.equal(f.failures('open')[0]?.error.code,'DIRECT_MCP_EXIT_UNCONFIRMED');assert.equal(f.opens(),1);
});
test('retry confirms a later child exit and permits the same SID to reopen',async t=>{
  const f=await fixture(t);void f.close();await f.tick(10000);await f.tick(2000);
  assert.equal(f.failures('close').length,1);
  f.exited.resolve();const other=await f.connect();await f.close('retry',other);
  assert.equal(f.success('retry').length,1);assert.equal(f.success('close').length,0);
  await f.open(other);assert.equal(f.opens(),2);
});
test('concurrent close requests keep the original acknowledgement and request ID',async t=>{
  const f=await fixture(t,{send:'none',exit:'ok'});const first=f.close('first');
  await f.tick(0);const other=f.close('other');await f.tick(0);
  assert.equal(f.events.length,0);
  f.ack('first');await Promise.all([first,other]);
  assert.equal(f.success('other').length,1);
  assert.equal(f.success('first').length,1);assert.equal(f.calls.filter(([name])=>name==='send').length,1);
});
test('a concurrent close reports the same eventual failure against its own request ID',async t=>{
  const f=await fixture(t,{send:'none',exit:'ok'});
  const first=f.close('first'),other=f.close('other');
  await f.tick(4999);assert.deepEqual(f.events,[]);
  await f.tick(1);await Promise.all([first,other]);
  assert.equal(f.failures('first').length,1);assert.equal(f.failures('other').length,1);
  assert.deepEqual(f.failures('first')[0].error,f.failures('other')[0].error);
});
test('fenced permission response without a request ID emits only the closed diagnostic',async t=>{
  const f=await fixture(t);const close=f.close();
  await f.tick(10000);await f.tick(2000);await close;
  const diagnostics=t.mock.method(process.stderr,'write',()=>true);
  const before=[...f.events];
  await f.connection.send({type:'session.permission',sessionId:'sid',permissionId:'question',response:{behavior:'deny'}});
  assert.deepEqual(f.events,before);
  assert.deepEqual(diagnostics.mock.calls.map(call=>JSON.parse(call.arguments[0])),[
    {event:'terminal-chat-diagnostic',code:'PROBE_FAILED',message:'Probe failed'},
  ]);
});
test('normal zero exit preserves the buffered event order and latency and cancels both deadlines',async t=>{
  const f=await fixture(t);const work=f.close();await f.tick(23);assert.deepEqual(f.events,[]);
  f.exited.resolve(0);await work;
  assert.equal(Date.now(),123);assert.deepEqual(f.events.map(e=>e.type),['session.closed','request.completed']);
  assert.deepEqual(f.calls,[['send',100],['shutdown',100]]);
  assert.deepEqual(f.timers.mock.calls.map(c=>c.arguments[1]),[5000,10000]);
  await f.tick(17000);assert.equal(f.events.length,2);
});

test('the root provider terminates its real bridge and grandchild after the graceful deadline',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  const script=`const {spawn}=require('node:child_process');
    const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});
    child.once('spawn',()=>console.log(JSON.stringify({id:1,result:{sessionId:'native',pids:[process.pid,child.pid]}})));
    process.stdin.resume();setInterval(()=>{},1000);`;
  const launch={command:process.execPath,args:['-e',script,'--'],env:process.env};
  const connector=bridgeConnector(launch,{},new PromptBinding());
  let pids=[],notify,provider;
  t.after(()=>{
    for(const pid of pids){try{process.kill(pid,'SIGKILL');}catch(error){if(error.code!=='ESRCH')throw error;}}
    delete globalThis.closeFixture;
  });
  globalThis.closeFixture={connector,sdk:({connector:wrapped})=>({
    onEvent(fn){notify=fn;return ()=>{};},async close(){},
    async send(input){
      if(input.type==='session.open'){
        const stream=await wrapped();
        pids=(await stream.readable.getReader().read()).value.result.pids;
      }else{
        notify({type:'session.closed',sessionId:'sid'});
        notify({type:'request.completed',requestId:input.requestId});
      }
    },
  })};
  contribute({handle(){},registerProvider(value){provider=value;}});
  const c=await provider.connect({versions:[1],capabilities:[],launch});
  const events=[];c.onEvent(event=>events.push(event));
  await c.send({type:'session.open',sessionId:'sid',requestId:'open',history:'skip',
    config:config()});
  for(const pid of pids)assert.equal(process.kill(pid,0),true);
  const work=c.send({type:'session.close',sessionId:'sid',requestId:'close'});
  await flush();t.mock.timers.tick(10000);
  await work;
  const failures=events.filter(event=>event.requestId==='close'&&event.type==='request.failed');
  assert.equal(failures.length,1);
  assert.equal(failures[0].error.code,'DIRECT_MCP_BRIDGE_CLOSE_FAILED');
  for(const pid of pids)assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
  pids=[];
});

test('real bridge zero and exit 73 retain their distinct shutdown results',async()=>{
  for(const code of [0,73]){
    const transport=bridgeConnector({command:process.execPath,env:process.env,
      args:['-e','process.stdin.resume();process.stdin.on("end",()=>{process.exitCode='+code+';});','--']},{},new PromptBinding());
    await transport();
    if(code===0)await transport.shutdown();
    else{
      await assert.rejects(transport.shutdown(),/DIRECT_MCP_EXIT_UNCONFIRMED/);
      await assert.rejects(transport.forceShutdown(),/DIRECT_MCP_EXIT_UNCONFIRMED/);
    }
  }
});

if(process.platform==='win32')for(const fallback of [true,false]){
  test(fallback?'real bridge force uses windir when SystemRoot is absent':'real bridge force returns a closed error when both Windows roots are absent',async()=>{
    const system=process.env.SystemRoot,windows=process.env.windir;
    const connector=bridgeConnector({command:process.execPath,args:['-e','process.stdin.resume()','--'],env:{...process.env}},{},new PromptBinding());
    await connector();
    try{
      delete process.env.SystemRoot;
      if(fallback)process.env.windir=windows??system;else delete process.env.windir;
      if(fallback)await connector.forceShutdown();
      else await assert.rejects(connector.forceShutdown(),{code:'DIRECT_MCP_BRIDGE_CLOSE_FAILED'});
    }finally{
      if(system!==undefined)process.env.SystemRoot=system;
      if(windows===undefined)delete process.env.windir;else process.env.windir=windows;
      await connector.shutdown().catch(error=>{if(error.message!=='DIRECT_MCP_BRIDGE_CLOSE_FAILED')throw error;});
    }
  });
}

async function childProvider(t,{launch,env={},sessionId='sid',openChild}){
  const events=[],connections=[];
  globalThis.closeFixture={
    makeConnector:(request,sessionEnv,binding)=>bridgeConnector(request,{...sessionEnv,...env},binding),
    sdk:({connector})=>{
      let notify;
      connections.push(connector);
      return {onEvent(fn){notify=fn;return ()=>{};},close:async()=>{},
        async send(input){
          if(input.type==='session.open'){
            const stream=await connector();
            try{await openChild(stream,input);notify({type:'session.ready',sessionId,requestId:input.requestId});}
            catch(error){notify({type:'request.failed',requestId:input.requestId,error:{code:error.code,message:error.message}});}
          }else{
            notify({type:'session.closed',sessionId});
            notify({type:'request.completed',requestId:input.requestId});
          }
        }};
    },
  };
  let provider;contribute({handle(){},registerProvider(value){provider=value;}});
  const connect=async()=>{
    const c=await provider.connect({versions:[1],capabilities:[],launch});
    c.onEvent(e=>events.push(e));return c;
  };
  const c=await connect();
  t.after(async()=>{delete globalThis.closeFixture;await Promise.allSettled(connections.map(connector=>connector.shutdown()));});
  const open=(id,settings=config(),connection=c)=>connection.send({type:'session.open',sessionId,requestId:id,history:'skip',config:settings});
  const close=(id,connection=c)=>connection.send({type:'session.close',sessionId,requestId:id});
  const reply=id=>events.findLast(e=>e.requestId===id);
  return {open,close,reply,connect,events,dispose:()=>c.close()};
}

async function waitUntil(predicate,label){
  for(let i=0;i<200;i++){if(await predicate())return;await pause(10);}
  assert.fail(label);
}

const closeReopenDirs=[];
after(async()=>{for(const d of closeReopenDirs)await fs.rm(d,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
for(const scenario of ['exit-1','exit-73','crash-1'])for(const rotate of [false,true]){
  test(scenario+(rotate?' checks old run exit before key rotation':' reconnects to the same run with one activation'),async t=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'close-reopen-'));
    closeReopenDirs.push(root);
    const run=await projectRun(root,{hiddenTerminal:true});
    t.after(()=>run.owner.drain());
    const binding=JSON.parse(await fs.readFile(run.file)),sid=binding.acpSessionId;
    const runtime=path.join(root,'runtime.json'),trace=path.join(root,'calls');
    await fs.writeFile(runtime,JSON.stringify({...run.runtime,registry:root}));
    await fs.writeFile(path.join(root,'coordinator.lock'),JSON.stringify({...directProcessIdentity(process.pid),token:'fixture',directMcpReady:true}));
    const managed=cp.spawn(process.execPath,['-e','process.stdin.resume()'],{stdio:['pipe','ignore','ignore'],windowsHide:true});
    const ended=once(managed,'close');
    t.after(async()=>{managed.stdin.end();await ended;});
    await once(managed,'spawn');
    const launchRecord=await recordDirectLaunch(root,binding,managed.pid,binding.terminalId);
    const identity=directProcessIdentity(managed.pid);
    assert.equal(identity.pid,managed.pid);
    await withManagedProcessProbe(identity,()=>completeDirectLaunch(root,launchRecord,AbortSignal.timeout(5000)));
    const readRows=async()=> (await fs.readFile(trace,'utf8')).trim().split('\n').map(JSON.parse);
    const readIntent=async()=>JSON.parse(await fs.readFile(run.intentFile));
    let pid;
    const cfg=()=>({cwd:root,persist:true,settings:{},env:{PASEO_AGENT_ID:binding.agentId},
      mcpServers:{paseo:{type:'http',url:'http://127.0.0.1:1/mcp/agents?callerAgentId='+binding.agentId,headers:{}}}});
    const f=await childProvider(t,{sessionId:'boundary',env:{TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_RUNTIME:runtime},
      launch:{command:process.execPath,args:[path.join(import.meta.dirname,'fixtures/close-owner-child.mjs')],
        env:{...process.env,CLOSE_FIXTURE_IDENTITY:JSON.stringify(identity),CLOSE_FIXTURE_TRACE:trace,CLOSE_FIXTURE_CODE:scenario==='exit-73'?'73':'1'}},
      async openChild(stream,input){
        const upstream=input.config.mcpServers.paseo;
        const headers=Object.entries(upstream.headers).map(([name,value])=>({name,value}));
        await stream.writable.getWriter().write({id:1,method:'session/load',params:{sessionId:sid,cwd:root,mcpServers:[{name:'paseo',type:'http',url:upstream.url,headers}]}});
        const {value}=await stream.readable.getReader().read();
        if(value.error)throw Object.assign(Error(value.error.message),{code:value.error.code});
        pid=value.result.pid;
      }});
    await f.open('first',cfg());assert.equal(f.reply('first')?.type,'session.ready');
    const original=await readIntent(),rows=await readRows();
    if(scenario==='crash-1'){
      process.kill(pid,'SIGKILL');
      await waitUntil(()=>{try{process.kill(pid,0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}},'bridge still alive');
    }
    await f.close('close');
    const error=f.reply('close')?.error;
    assert.equal(error?.code,scenario==='exit-73'?'DIRECT_MCP_EXIT_UNCONFIRMED':'DIRECT_MCP_BRIDGE_CLOSE_FAILED');
    assert.doesNotMatch(error.message,/请重试关闭/);
    const next=cfg();
    if(rotate)next.mcpServers.paseo.headers.Authorization='fixture-rotated';
    await f.open('reopen',next);
    if(rotate){
      assert.equal(f.reply('reopen')?.error?.code,'DIRECT_MCP_EXIT_UNCONFIRMED');
      assert.deepEqual(await readIntent(),original);
      assert.deepEqual((await readRows()).slice(rows.length),[{check:binding.runId}]);
      assert.equal(process.kill(managed.pid,0),true);
      await f.close('cleanup');
      managed.stdin.end();await ended;
      await f.open('verified',next);assert.equal(f.reply('verified')?.type,'session.ready');
      const changed=await readIntent();
      assert.notEqual(changed.directMcp.path,original.directMcp.path);
      assert.deepEqual((await readRows()).slice(rows.length),[{check:binding.runId},{check:binding.runId},{activation:changed.activateRequest}]);
    }else{
      assert.equal(f.reply('reopen')?.type,'session.ready');
      const changed=await readIntent();
      assert.notEqual(changed.activateRequest,original.activateRequest);
      assert.equal(changed.directMcp.path,original.directMcp.path);
      assert.deepEqual((await readRows()).slice(rows.length),[{activation:changed.activateRequest}]);
      await run.tick();
      assert.equal((JSON.parse(await fs.readFile(run.file))).runId,binding.runId);
      assert.equal(process.kill(managed.pid,0),true);assert.equal(run.creates(),1);
    }
  });
}

if(process.platform==='win32')for(const action of ['retry','open']){
  test('a live bridge stays fenced and its observed late exit admits '+action,async t=>{
    t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'close-held-')),gate=path.join(root,'exit');
    const script=`console.log(JSON.stringify({pid:process.pid}));process.stdin.resume();
      const timer=setInterval(()=>{if(require('node:fs').existsSync(process.env.CLOSE_GATE))clearInterval(timer);},10);`;
    const pids=[],kills=[];
    const original=cp.execFile;
    const mock=t.mock.method(cp,'execFile',function(file,args,options,callback){
      if(path.basename(file).toLowerCase()!=='taskkill.exe'||!pids.includes(Number(args[1])))return original.apply(this,arguments);
      kills.push(Number(args[1]));queueMicrotask(()=>callback(null));return {};
    });
    syncBuiltinESMExports();
    t.after(()=>{mock.mock.restore();t.mock.timers.reset();syncBuiltinESMExports();});
    const f=await childProvider(t,{launch:{command:process.execPath,args:['-e',script,'--'],env:{...process.env,CLOSE_GATE:gate}},
      async openChild(stream){pids.push((await stream.readable.getReader().read()).value.pid);}});
    t.after(()=>fs.rm(root,{recursive:true,force:true}));
    const tick=async ms=>{await flush();t.mock.timers.tick(ms);await flush();};
    try{
      await f.open('first');
      const work=f.close('first-close');await tick(10000);await tick(2000);await work;
      assert.deepEqual(kills,[pids[0]]);assert.match(f.reply('first-close').error.message,/请重试关闭/);
      await f.dispose();
      const other=await f.connect();
      await f.open('blocked',config(),other);assert.equal(f.reply('blocked')?.error.code,'DIRECT_MCP_EXIT_UNCONFIRMED');assert.equal(pids.length,1);
      if(action==='retry'){
        const retry=f.close('retry',other);await tick(0);
        assert.deepEqual(kills,[pids[0],pids[0]]);
        await tick(2000);await retry;assert.equal(f.reply('retry').error.code,'DIRECT_MCP_EXIT_UNCONFIRMED');
      }
      await fs.writeFile(gate,'');
      await waitUntil(()=>{try{process.kill(pids[0],0);return false;}catch(error){if(error.code==='ESRCH')return true;throw error;}},'old bridge still alive');
      await pause(30);
      if(action==='retry'){await f.close('confirmed',other);assert.equal(f.reply('confirmed')?.type,'request.completed');}
      await f.open('admitted',config(),other);assert.equal(f.reply('admitted')?.type,'session.ready');
      assert.equal(pids.length,2);assert.equal(kills.length,action==='retry'?2:1);
    }finally{await fs.writeFile(gate,'');}
  });
}

async function archiveLifecycleFixture(t,{emitOpened=true,nativeId='terminal-cross',archiveHandler,shutdownHandler,openHandler,connectHook,useTimers=true}={}){
  if(useTimers)t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  const calls=[],bindings=new Map();
  let serial=0;
  let nextArchive=archiveHandler??(async id=>{calls.push(['archive',id]);});
  let nextShutdown=shutdownHandler??(async detach=>{calls.push([detach?'detach':'shutdown']);});
  globalThis.closeFixture={
    settings:{},
    recordArchive:id=>nextArchive(id),
    makeConnector:(_launch,_env,binding)=>{
      const id=++serial;
      let observed=null;
      const connector=Object.assign(async()=>{},{
        exitStatus:()=>observed,
        waitForExit:async()=>observed??{code:0},
        async shutdown(detach){
          await nextShutdown(detach,id);
          observed={code:0};
        },
        async forceShutdown(){observed={code:1};},
      });
      bindings.set(connector,binding);
      return connector;
    },
    sdk:async({connector})=>{
      await connectHook?.(connector);
      let notify=()=>{};
      return {
        onEvent(fn){notify=fn;return ()=>{notify=()=>{};};},
        close:async()=>{calls.push(['sdkClose']);},
        async send(input){
          calls.push(['sdk',input.type,input.sessionId]);
          if(input.type==='session.open'){
            if(openHandler)await openHandler(input,notify);
            else if(emitOpened)notify({type:'session.opened',sessionId:input.sessionId,capabilities:[],persistence:{version:1,data:{sessionId:nativeId}}});
            return;
          }
          if(input.type==='session.close'){
            notify({type:'session.closed',sessionId:input.sessionId});
            notify({type:'request.completed',requestId:input.requestId});
          }
        },
      };
    },
  };
  t.after(()=>{delete globalThis.closeFixture;});
  let provider;
  contribute({handle(){},registerProvider(value){provider=value;}});
  const connect=async()=>{
    const events=[];
    const connection=await provider.connect({versions:[1],capabilities:['session.archive'],launch:{command:process.execPath,args:[],env:{}}});
    connection.onEvent(event=>events.push(event));
    return {connection,events};
  };
  return {
    connect,calls,bindings,
    setArchive(fn){nextArchive=fn;},
    setShutdown(fn){nextShutdown=fn;},
    tick:async ms=>{await flush();t.mock.timers.tick(ms);await flush();},
  };
}

test('F-05 cross-connection session.archive awaits in-flight close, archives, and detaches connection A',async t=>{
  const f=await archiveLifecycleFixture(t);
  const connA=await f.connect();
  const connB=await f.connect();
  await connA.connection.send({type:'session.open',sessionId:'sid-a',requestId:'open-a',history:'skip',config:config()});
  await connA.connection.send({type:'session.can_stop_runtime',requestId:'probe-a',sessionId:'sid-a'});
  const detachHold=deferred();
  f.setShutdown(async detach=>{
    f.calls.push(['first-detach',detach]);
    await detachHold.promise;
  });
  const closingA=connA.connection.send({type:'session.close',sessionId:'sid-a',requestId:'close-a'});
  await flush();
  const archivingB=connB.connection.send({type:'session.archive',requestId:'arch-b',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  await flush();
  assert.equal(f.calls.some(([name])=>name==='archive'),false);
  detachHold.resolve();
  await Promise.all([closingA,archivingB]);
  assert.equal(f.calls.some(([name,id])=>name==='archive'&&id==='terminal-cross'),true);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-a').length,1);
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-b'),true);

  const connA2=await f.connect();
  const connB2=await f.connect();
  f.calls.length=0;
  f.setShutdown(async detach=>{f.calls.push([detach?'detach':'shutdown']);});
  await connA2.connection.send({type:'session.open',sessionId:'sid-a2',requestId:'open-a2',history:'skip',config:config()});
  await connB2.connection.send({type:'session.archive',requestId:'arch-b2',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  assert.deepEqual(f.calls.slice(-2),[['archive','terminal-cross'],['detach']]);
  assert.equal(connA2.events.some(e=>e.type==='session.closed'&&e.sessionId==='sid-a2'),true);
  assert.equal(connB2.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-b2'),true);
});

test('F-05 session.archive hits active session pre-filled from session.open persistence before session.opened',async t=>{
  const openHold=deferred();
  const f=await archiveLifecycleFixture(t,{emitOpened:false,openHandler:async()=>{await openHold.promise;}});
  const connA=await f.connect();
  const connB=await f.connect();
  const openWork=connA.connection.send({
    type:'session.open',sessionId:'sid-prefill',requestId:'open-prefill',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-prefill'}},
  });
  await flush();
  await connB.connection.send({type:'session.archive',requestId:'arch-prefill',persistence:{version:1,data:{sessionId:'terminal-prefill'}}});
  assert.equal(f.calls.some(([name,id])=>name==='archive'&&id==='terminal-prefill'),true);
  assert.equal(f.calls.some(([name])=>name==='detach'),true);
  assert.equal(connA.events.some(e=>e.type==='session.closed'&&e.sessionId==='sid-prefill'),true);
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-prefill'),true);
  openHold.resolve();
  await openWork;
});

test('F-05 detachSession closes PromptBinding so pending admit() rejects immediately without waiting 30s',async t=>{
  const f=await archiveLifecycleFixture(t);
  const connA=await f.connect();
  const connB=await f.connect();
  await connA.connection.send({type:'session.open',sessionId:'sid-prompt',requestId:'open-prompt',history:'skip',config:config()});
  const [binding]=[...f.bindings.values()];
  const promptPromise=connA.connection.send({
    type:'session.prompt',sessionId:'sid-prompt',
    prompt:{clientMessageId:'cmsg-1',delivery:'auto',input:{type:'message',content:[{type:'text',text:'hello'}]}},
  });
  let rejected=false;
  const caught=promptPromise.catch(err=>{rejected=err;});
  await flush();
  assert.equal(rejected,false);
  await connB.connection.send({type:'session.archive',requestId:'arch-prompt',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  await caught;
  assert.equal(binding.closed,true);
  assert.ok(rejected instanceof Error);
  assert.equal(rejected instanceof TypeError,false);
  assert.match(rejected.message,/closed/i);
  assert.equal(Date.now(),100);
});

test('F-05 archive failure keeps active bridge intact; detach failure emits diagnostic and stays retryable',async t=>{
  const diagnostics=t.mock.method(process.stderr,'write',()=>true);
  let failArchive=true,failDetach=false;
  const f=await archiveLifecycleFixture(t,{
    archiveHandler:async id=>{
      f.calls.push(['archive',id,failArchive]);
      if(failArchive)throw Error('archive failed');
    },
    shutdownHandler:async detach=>{
      f.calls.push([detach?'detach':'shutdown',failDetach]);
      if(failDetach)throw Error('detach failed');
    },
  });
  const connA=await f.connect();
  const connB=await f.connect();
  await connA.connection.send({type:'session.open',sessionId:'sid-fail',requestId:'open-fail',history:'skip',config:config()});

  await connB.connection.send({type:'session.archive',requestId:'arch-fail-1',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  assert.equal(connB.events.some(e=>e.type==='request.failed'&&e.requestId==='arch-fail-1'),true);
  assert.equal(connA.events.some(e=>e.type==='session.closed'),false);
  assert.equal(f.calls.some(([name])=>name==='detach'),false);

  failArchive=false;
  failDetach=true;
  await connB.connection.send({type:'session.archive',requestId:'arch-fail-2',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  assert.equal(connB.events.some(e=>e.type==='request.failed'&&e.requestId==='arch-fail-2'),true);
  assert.equal(connA.events.some(e=>e.type==='session.closed'),false);
  assert.ok(diagnostics.mock.calls.some(call=>String(call.arguments[0]).includes('PROBE_FAILED')));

  failDetach=false;
  await connB.connection.send({type:'session.archive',requestId:'arch-retry-ok',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-retry-ok'),true);
  assert.equal(connA.events.some(e=>e.type==='session.closed'&&e.sessionId==='sid-fail'),true);
});

test('M3-01 session.archive during SDK connect invalidates pending open without blocking post-archive reopen',async t=>{
  const connectEntered=deferred(),connectHold=deferred();
  let holdFirst=true;
  const f=await archiveLifecycleFixture(t,{
    nativeId:'terminal-sdk-race',
    connectHook:async()=>{
      if(!holdFirst)return;
      holdFirst=false;
      connectEntered.resolve();
      await connectHold.promise;
    },
  });
  const connA=await f.connect();
  const connB=await f.connect();
  const opening=connA.connection.send({
    type:'session.open',sessionId:'sid-race',requestId:'open-race',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-sdk-race'}},
  });
  await connectEntered.promise;
  await connB.connection.send({type:'session.archive',requestId:'arch-race',persistence:{version:1,data:{sessionId:'terminal-sdk-race'}}});
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-race'),true);
  connectHold.resolve();
  await opening;
  assert.equal(connA.events.some(e=>e.type==='session.opened'&&e.sessionId==='sid-race'),false);
  assert.equal(connA.events.some(e=>e.type==='session.ready'&&e.sessionId==='sid-race'),false);
  assert.equal(connA.events.some(e=>e.type==='request.failed'&&e.requestId==='open-race'),true);
  assert.equal(f.calls.some(([name])=>name==='sdkClose'),true);
  await assert.rejects(connA.connection.send({
    type:'session.prompt',sessionId:'sid-race',
    prompt:{clientMessageId:'after-race',delivery:'auto',input:{type:'message',content:[{type:'text',text:'hi'}]}},
  }),/Unknown terminal session/);

  const archHold=deferred(),archEntered=deferred();
  f.setArchive(async id=>{f.calls.push(['archive-held',id]);archEntered.resolve();await archHold.promise;});
  const archGate=connB.connection.send({type:'session.archive',requestId:'arch-gate',persistence:{version:1,data:{sessionId:'terminal-sdk-race'}}});
  await archEntered.promise;
  const reopen=connA.connection.send({
    type:'session.open',sessionId:'sid-reopen',requestId:'open-reopen',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-sdk-race'}},
  });
  await flush();
  assert.equal(f.calls.some(([name,type,sid])=>name==='sdk'&&type==='session.open'&&sid==='sid-reopen'),false);
  archHold.resolve();
  await Promise.all([archGate,reopen]);
  assert.equal(connA.events.some(e=>e.type==='session.opened'&&e.sessionId==='sid-reopen'),true);
});

test('M3-02 exited bridge with cached shutdown failure is diagnosed and released on session.archive',async t=>{
  const diagnostics=t.mock.method(process.stderr,'write',()=>true);
  const script='process.stdin.resume();process.stdin.on("end",()=>{process.exitCode=1;});';
  const launch={command:process.execPath,args:['-e',script,'--'],env:process.env};
  const connectors=[];
  globalThis.closeFixture={
    settings:{},
    recordArchive:async()=>{},
    makeConnector:(req,sessionEnv,binding,cb)=>{
      const c=bridgeConnector(req,sessionEnv,binding,cb);
      connectors.push(c);
      return c;
    },
    sdk:({connector})=>({
      onEvent:()=>()=>{},
      close:async()=>{},
      async send(input){
        if(input.type==='session.open')await connector();
      },
    }),
  };
  let provider;
  contribute({handle(){},registerProvider(value){provider=value;}});
  const connect=async()=>{
    const events=[];
    const connection=await provider.connect({versions:[1],capabilities:['session.archive'],launch});
    connection.onEvent(e=>events.push(e));
    return {connection,events};
  };
  const connA=await connect(),connB=await connect();
  t.after(async()=>{
    delete globalThis.closeFixture;
    await connA.connection.close();
    await connB.connection.close();
    await Promise.allSettled(connectors.map(c=>c.shutdown()));
  });
  await connA.connection.send({
    type:'session.open',sessionId:'sid-dead',requestId:'open-dead',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-dead-child'}},
  });
  await connB.connection.send({type:'session.archive',requestId:'arch-dead-1',persistence:{version:1,data:{sessionId:'terminal-dead-child'}}});
  await connB.connection.send({type:'session.archive',requestId:'arch-dead-2',persistence:{version:1,data:{sessionId:'terminal-dead-child'}}});
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-dead-2'),true);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-dead').length,1);
  assert.ok(diagnostics.mock.calls.some(call=>String(call.arguments[0]).includes('PROBE_FAILED')));
  await assert.rejects(connA.connection.send({
    type:'session.prompt',sessionId:'sid-dead',
    prompt:{clientMessageId:'dead-prompt',delivery:'auto',input:{type:'message',content:[{type:'text',text:'hi'}]}},
  }),/Unknown terminal session/);
});

test('M3-03 detach failure on first matching session does not short-circuit remaining matching sessions',async t=>{
  const diagnostics=t.mock.method(process.stderr,'write',()=>true);
  let failFirst=true;
  const f=await archiveLifecycleFixture(t,{
    shutdownHandler:async(detach,id)=>{
      f.calls.push([detach?'detach':'shutdown',id]);
      if(id===1&&failFirst)throw Error('first detach failed');
    },
  });
  const connA=await f.connect(),connB=await f.connect();
  await connA.connection.send({type:'session.open',sessionId:'sid-m1',requestId:'open-m1',history:'skip',config:config()});
  await connA.connection.send({type:'session.open',sessionId:'sid-m2',requestId:'open-m2',history:'skip',config:config()});

  await connB.connection.send({type:'session.archive',requestId:'arch-multi-1',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  assert.equal(connB.events.some(e=>e.type==='request.failed'&&e.requestId==='arch-multi-1'),true);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-m1').length,0);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-m2').length,1);
  assert.ok(diagnostics.mock.calls.some(call=>String(call.arguments[0]).includes('PROBE_FAILED')));

  failFirst=false;
  await connB.connection.send({type:'session.archive',requestId:'arch-multi-2',persistence:{version:1,data:{sessionId:'terminal-cross'}}});
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-multi-2'),true);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-m1').length,1);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-m2').length,1);
});

test('M3-R1-01 archive closing after onTransportLost emits single close and preserves replacement record',async t=>{
  t.mock.method(process.stderr,'write',()=>true);
  const child=new EventEmitter();
  child.stdin=new PassThrough();
  child.stdout=new PassThrough();
  child.stderr=new PassThrough();
  const replacementDetachCommands=[];
  let spawned=0,closeHeld=deferred();
  t.mock.method(cp,'spawn',()=>{
    spawned++;
    if(spawned===1)return child;
    const replacement=new EventEmitter();
    replacement.stdin=new PassThrough();
    replacement.stdout=new PassThrough();
    replacement.stderr=new PassThrough();
    replacement.stdin.on('data',data=>replacementDetachCommands.push(String(data).trim()));
    replacement.stdin.on('end',()=>replacement.emit('close',0,null));
    return replacement;
  });
  syncBuiltinESMExports();
  let reopenWork;
  const connectors=[];
  globalThis.closeFixture={
    settings:{},
    recordArchive:async id=>{
      if(id==='terminal-old-lost'){
        queueMicrotask(()=>queueMicrotask(()=>child.emit('close',1,null)));
      }
    },
    makeConnector:(req,sessionEnv,binding,cb)=>{
      const c=bridgeConnector(req,sessionEnv,binding,cb);
      connectors.push(c);
      return c;
    },
    sdk:({connector})=>({
      onEvent:()=>()=>{},
      close:async()=>{},
      async send(input){
        if(input.type==='session.open')await connector();
        if(input.type==='session.close')await closeHeld.promise;
      },
    }),
  };
  let provider;
  contribute({handle(){},registerProvider(value){provider=value;}});
  const connect=async()=>{
    const events=[];
    const connection=await provider.connect({versions:[1],capabilities:['session.archive'],launch:{command:process.execPath,args:[],env:{}}});
    connection.onEvent(e=>events.push(e));
    return {connection,events};
  };
  const connA=await connect(),connB=await connect();
  t.after(async()=>{
    closeHeld.resolve();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    delete globalThis.closeFixture;
    await connA.connection.close();
    await connB.connection.close();
    await Promise.allSettled(connectors.map(c=>c.shutdown()));
  });
  connA.connection.onEvent(event=>{
    if(event.type==='session.closed'&&!reopenWork){
      reopenWork=connA.connection.send({
        type:'session.open',sessionId:event.sessionId,requestId:'open-rep-1',history:'skip',config:config(),
        persistence:{version:1,data:{sessionId:'terminal-rep-1'}},
      });
    }
  });
  await connA.connection.send({
    type:'session.open',sessionId:'sid-lost-race',requestId:'open-old-1',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-old-lost'}},
  });
  await connB.connection.send({
    type:'session.archive',requestId:'arch-old-1',persistence:{version:1,data:{sessionId:'terminal-old-lost'}},
  });
  await reopenWork;
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-lost-race').length,1);
  await connB.connection.send({
    type:'session.archive',requestId:'arch-rep-1',persistence:{version:1,data:{sessionId:'terminal-rep-1'}},
  });
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-rep-1'),true);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId==='sid-lost-race').length,2);
  assert.equal(replacementDetachCommands.length,1);
});

test('M3-R1-01 overlapping session.close cannot delete replacement after archive releases exited bridge',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  t.mock.method(process.stderr,'write',()=>true);
  const detachStarted=deferred(),closeStarted=deferred(),heldClose=deferred();
  const child=new EventEmitter();
  child.stdin=new PassThrough();
  child.stdout=new PassThrough();
  child.stderr=new PassThrough();
  child.stdin.on('data',()=>detachStarted.resolve());
  let spawned=0,newDetachCommands=0;
  t.mock.method(cp,'spawn',()=>{
    spawned++;
    if(spawned===1)return child;
    const replacement=new EventEmitter();
    replacement.stdin=new PassThrough();
    replacement.stdout=new PassThrough();
    replacement.stderr=new PassThrough();
    replacement.stdin.on('data',()=>newDetachCommands++);
    replacement.stdin.on('end',()=>replacement.emit('close',0,null));
    return replacement;
  });
  syncBuiltinESMExports();
  const connectors=[];
  globalThis.closeFixture={
    settings:{},
    recordArchive:async()=>{},
    makeConnector:(req,sessionEnv,binding,cb)=>{
      const c=bridgeConnector(req,sessionEnv,binding,cb);
      connectors.push(c);
      return c;
    },
    sdk:({connector})=>({
      onEvent:()=>()=>{},
      close:async()=>{},
      async send(input){
        if(input.type==='session.open')await connector();
        if(input.type==='session.close'){closeStarted.resolve();await heldClose.promise;}
      },
    }),
  };
  let provider;
  contribute({handle(){},registerProvider(value){provider=value;}});
  const connect=async()=>{
    const events=[];
    const connection=await provider.connect({versions:[1],capabilities:['session.archive'],launch:{command:process.execPath,args:[],env:{}}});
    connection.onEvent(e=>events.push(e));
    return {connection,events};
  };
  const connA=await connect(),connB=await connect();
  t.after(async()=>{
    heldClose.resolve();
    t.mock.restoreAll();
    syncBuiltinESMExports();
    delete globalThis.closeFixture;
    await connA.connection.close();
    await connB.connection.close();
    await Promise.allSettled(connectors.map(c=>c.shutdown()));
  });
  const sid='sid-overlap-close';
  await connA.connection.send({
    type:'session.open',sessionId:sid,requestId:'open-old-2',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-old-overlap'}},
  });
  const archiving=connB.connection.send({
    type:'session.archive',requestId:'arch-old-2',persistence:{version:1,data:{sessionId:'terminal-old-overlap'}},
  });
  await detachStarted.promise;
  const closing=connA.connection.send({type:'session.close',sessionId:sid,requestId:'close-old-2'});
  await closeStarted.promise;
  child.emit('close',1,null);
  await archiving;
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-old-2'),true);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId===sid).length,1);

  await connA.connection.send({
    type:'session.open',sessionId:sid,requestId:'open-rep-2',history:'skip',config:config(),
    persistence:{version:1,data:{sessionId:'terminal-rep-2'}},
  });
  heldClose.resolve();
  await flush();
  t.mock.timers.tick(5000);
  await closing;

  await connB.connection.send({
    type:'session.archive',requestId:'arch-rep-2',persistence:{version:1,data:{sessionId:'terminal-rep-2'}},
  });
  assert.equal(connB.events.some(e=>e.type==='request.completed'&&e.requestId==='arch-rep-2'),true);
  assert.equal(newDetachCommands,1);
  assert.equal(connA.events.filter(e=>e.type==='session.closed'&&e.sessionId===sid).length,2);
});

test('open send rejection closes SDK and bridge before allowing same-connection retry',async t=>{
  let attempts=0;
  const f=await archiveLifecycleFixture(t,{async openHandler(input,notify){
    if(++attempts===1)throw Error('open send rejected');
    notify({type:'session.ready',requestId:input.requestId,sessionId:input.sessionId});
  }});
  const {connection,events}=await f.connect();
  t.after(()=>connection.close());
  const open=requestId=>connection.send({type:'session.open',sessionId:'retry',requestId,history:'skip',config:config()});
  await assert.rejects(open('fail'),/open send rejected/);
  await open('retry');
  assert.deepEqual(f.calls.map(call=>call[0]),['sdk','detach','sdkClose','sdk']);
  assert.deepEqual(events.map(e=>e.type),['session.ready']);
  await assert.rejects(open('duplicate'),/Session already open/);
});

test('failed open fences the same session until a stuck bridge is confirmed exited',async t=>{
  const f=await archiveLifecycleFixture(t,{async openHandler(input,notify){
    if(input.requestId==='fail')notify({type:'request.failed',requestId:'fail',error:{message:'open failed'}});
    else notify({type:'session.ready',requestId:input.requestId,sessionId:input.sessionId});
  }});
  const {connection,events}=await f.connect();
  const graceful=deferred();
  let exited=false,forceCalls=0;
  const connector=Object.assign(async()=>{},{
    exitStatus:()=>exited?{code:1}:null,
    shutdown:()=>graceful.promise,
    forceShutdown:async()=>{forceCalls++;throw Error('force failed');},
    waitForExit:()=>graceful.promise,
  });
  const makeConnector=globalThis.closeFixture.makeConnector;
  globalThis.closeFixture.makeConnector=(...args)=>exited?makeConnector(...args):connector;
  t.after(async()=>{exited=true;graceful.resolve();await connection.close();});
  const open=(requestId,c=connection)=>c.send({type:'session.open',sessionId:'stuck',requestId,history:'skip',config:config()});
  const failed=open('fail');
  await f.tick(10000);
  await f.tick(2000);
  await failed;
  assert.equal(forceCalls,1);
  assert.deepEqual(events.map(e=>[e.type,e.requestId]),[['request.failed','fail']]);
  await open('blocked');
  assert.equal(events.at(-1).error.code,'DIRECT_MCP_EXIT_UNCONFIRMED');
  const other=await f.connect();
  t.after(()=>other.connection.close());
  await open('other-blocked',other.connection);
  assert.equal(other.events.at(-1).error.code,'DIRECT_MCP_EXIT_UNCONFIRMED');
  assert.equal(f.calls.filter(call=>call[0]==='sdk').length,1);
  exited=true;graceful.resolve();
  await open('retry');
  assert.equal(events.at(-1).type,'session.ready');
});

test('a failure after session.opened preserves the active session',async t=>{
  const f=await archiveLifecycleFixture(t,{async openHandler(input,notify){
    notify({type:'session.opened',sessionId:input.sessionId,capabilities:[]});
    notify({type:'request.failed',requestId:input.requestId,error:{message:'late failure'}});
  }});
  const {connection,events}=await f.connect();
  t.after(()=>connection.close());
  const open=requestId=>connection.send({type:'session.open',sessionId:'opened',requestId,history:'skip',config:config()});
  await open('open');
  assert.deepEqual(events.map(e=>e.type),['session.opened','request.failed']);
  assert.deepEqual(f.calls.map(call=>call[0]),['sdk']);
  await assert.rejects(open('duplicate'),/Session already open/);
});
