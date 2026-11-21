import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {setTimeout as pause} from 'node:timers/promises';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';

const doubles = new Map(Object.entries({
  '@getpaseo/plugin/server/acp': 'export const runAcpProvider=options=>({connect:async()=>globalThis.closeFixture.sdk(options)});',
  '@getpaseo/plugin/server/provider': 'export const PROVIDER_PROTOCOL_VERSION=1,negotiateProviderCapabilities=()=>[];',
  './server/host-settings': 'export function registerHostSettings(){}',
  './server/trusted-bootstrap': 'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>({runtimeFile:"fixture",registry:"fixture"});',
  './server/transport.mjs': 'export const bridgeConnector=()=>globalThis.closeFixture.connector;export function readProviderCatalog(){}',
}));
const hooks=registerHooks({resolve(specifier,context,next){
  if(doubles.has(specifier))return {url:'data:text/javascript,'+encodeURIComponent(doubles.get(specifier)),shortCircuit:true};
  return next(specifier,context);
}});
const {default:contribute}=await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();
const deferred=()=>Promise.withResolvers();
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const config=()=>({cwd:process.cwd(),persist:true,settings:{},env:{PASEO_AGENT_ID:'close-fixture'},
  mcpServers:{paseo:{type:'http',url:'http://127.0.0.1:9/mcp/agents?callerAgentId=close-fixture',headers:{}}}});

async function fixture(t,{send='ack',exit='hold',force='hold'}={}){
  t.mock.timers.enable({apis:['Date','setTimeout'],now:100});
  const timers=t.mock.method(globalThis,'setTimeout');
  const hold=deferred(),exited=deferred(),forced=deferred(),events=[],calls=[];
  let notify=()=>{},opens=0;
  const ack=id=>{notify({type:'session.closed',sessionId:'sid'});notify({type:'request.completed',requestId:id});};
  globalThis.closeFixture={
    sdk:()=>({onEvent(fn){notify=fn;return ()=>{notify=()=>{};};},close:async()=>{},
      async send(input){
        if(input.type==='session.open'){opens++;return;}
        calls.push(['send',Date.now()]);
        if(send==='ack')ack(input.requestId);
        if(send==='hold')await hold.promise;
      }}),
    connector:Object.assign(async()=>{},{
      async shutdown(){calls.push(['shutdown',Date.now()]);if(exit==='hold')await exited.promise;},
      async forceShutdown(){calls.push(['force',Date.now()]);if(force==='hold')await forced.promise;},
    }),
  };
  t.after(()=>{delete globalThis.closeFixture;});
  let provider;
  contribute({registerProvider(value){provider=value;}});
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
  return {ack,close,connect,connection,events,calls,timers,open,opens:()=>opens,tick,hold,exited,forced,failures,success};
}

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
  contribute({registerProvider(value){provider=value;}});
  const c=await provider.connect({versions:[1],capabilities:[],launch});
  const events=[];c.onEvent(event=>events.push(event));
  await c.send({type:'session.open',sessionId:'sid',requestId:'open',history:'skip',
    config:config()});
  for(const pid of pids)assert.equal(process.kill(pid,0),true);
  const work=c.send({type:'session.close',sessionId:'sid',requestId:'close'});
  await flush();t.mock.timers.tick(10000);
  for(let i=0;i<100&&!events.length;i++)await pause(25);
  assert.equal(events[0]?.error.code,'DIRECT_MCP_BRIDGE_CLOSE_FAILED');
  await work;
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
