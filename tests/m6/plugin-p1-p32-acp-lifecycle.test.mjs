import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import test from 'node:test';

const depRoot=process.env.P32_PLUGIN_ROOT ?? path.resolve('deploy/plugin-p1');
const req=createRequire(path.join(depRoot,'package.json'));
const sdkVersion=JSON.parse(fs.readFileSync(path.join(depRoot,'node_modules/@getpaseo/plugin/package.json'),'utf8')).version;
const hostModules=new Map(['@getpaseo/plugin','zod','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider'].map(name=>[name,pathToFileURL(req.resolve(name)).href]));
const hooks=registerHooks({resolve(name,ctx,next){
  if(hostModules.has(name))return {url:hostModules.get(name),shortCircuit:true};
  const mocks={'./server/host-settings':'export function registerHostSettings(){}',
    './server/trusted-bootstrap':'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>globalThis.p32AcpRoots;'};
  if(Object.hasOwn(mocks,name))return {url:'data:text/javascript,'+encodeURIComponent(mocks[name]),shortCircuit:true};
  return next(name,ctx);
}});
const {default:contribute}=await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();
const agent=String.raw`
import fs from 'node:fs';import readline from 'node:readline';
const log=(event,data={})=>fs.appendFileSync(process.env.P32_TRACE,JSON.stringify({event,pid:process.pid,...data})+'\n');
const send=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
log('start');let pending;
const reader=readline.createInterface({input:process.stdin});
reader.on('line',line=>{const m=JSON.parse(line);log(m.method??'response',{clientInfo:m.params?.clientInfo});
 if(m.method==='initialize')send(m.id,{protocolVersion:1,agentCapabilities:{loadSession:true,promptCapabilities:{image:true}}});
 else if(m.method==='session/new')send(m.id,{sessionId:'native-p32'});
 else if(m.method==='session/load')send(m.id,{});
 else if(m.method==='session/prompt')pending=m.id;
 else if(m.method==='session/cancel'){if(pending!==undefined){send(pending,{stopReason:'cancelled'});pending=undefined;}}
 else if(m.method==='session/close')send(m.id,{});
});
reader.on('close',()=>{log('exit');process.exit(0);});`;
async function until(fn, label) {const end=Date.now()+12000;while(Date.now()<end){const v=fn();if(v)return v;await delay(20);}assert.fail(label);}
function alive(pid){try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}}

test('real ACP adapter opens, resumes, cancels and closes owned processes', {timeout:60000}, async t=>{
  t.diagnostic('plugin-sdk='+sdkVersion);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'p32-acp-')),script=path.join(root,'agent.mjs'),trace=path.join(root,'trace.ndjson');
  fs.writeFileSync(script,agent);globalThis.p32AcpRoots={runtimeFile:path.join(root,'runtime.json'),registry:root};
  let provider,connection,dispose;
  t.after(async()=>{try{await connection?.close();await dispose?.();}finally{delete globalThis.p32AcpRoots;fs.rmSync(root,{recursive:true,force:true});}});
  dispose=contribute({handle(){},registerProvider(p){provider=p;}});
  connection=await provider.connect({versions:[1],capabilities:['prompt.message','session.persistence','permission','permission.tool_policy'],clientInfo:{name:'p32-test',version:'0.18.0'},
    launch:{command:process.execPath,args:[script],env:{...process.env,P32_TRACE:trace}}});
  const events=[];connection.onEvent(event=>events.push(event));
  const rows=()=>fs.existsSync(trace)?fs.readFileSync(trace,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  const cfg={cwd:root,env:{},settings:{},mcpServers:{},persist:true};
  assert.ok(!connection.capabilities.includes('permission.tool_policy'));
  const before=Object.fromEntries(fs.readdirSync(root).map(name=>[name,fs.readFileSync(path.join(root,name),'utf8')]));
  await connection.send({type:'session.open',sessionId:'policy',requestId:'policy',history:'skip',config:{...cfg,toolPolicy:{preapproved:[]}}});
  assert.equal(events.find(event=>event.requestId==='policy')?.error?.code,'TOOL_POLICY_UNSUPPORTED');
  assert.deepEqual(Object.fromEntries(fs.readdirSync(root).map(name=>[name,fs.readFileSync(path.join(root,name),'utf8')])),before);
  const open=async(id,persistence)=>{await connection.send({type:'session.open',sessionId:id,requestId:'open-'+id,history:'skip',config:cfg,...(persistence?{persistence}: {})});
    await until(()=>events.find(e=>e.type==='session.ready'&&e.sessionId===id)||events.find(e=>e.type==='request.failed'&&e.requestId==='open-'+id),'open '+id);
    assert.ok(events.some(e=>e.type==='session.ready'&&e.sessionId===id),JSON.stringify(events));};
  await open('new');
  await connection.send({type:'session.prompt',sessionId:'new',prompt:{clientMessageId:'msg1',delivery:'auto',input:{type:'message',content:[{type:'text',text:'hello'}]}}});
  await until(()=>rows().find(r=>r.event==='session/prompt'),'prompt');
  await connection.send({type:'session.interrupt',sessionId:'new',requestId:'stop'});
  await until(()=>rows().find(r=>r.event==='session/cancel'),'cancel');
  await until(()=>events.find(e=>e.requestId==='stop'),'stop result');
  await connection.send({type:'session.close',sessionId:'new',requestId:'close-new'});
  await until(()=>events.find(e=>e.requestId==='close-new'),'close new');
  assert.ok(events.some(e=>e.type==='request.completed'&&e.requestId==='close-new'),JSON.stringify(events));
  await open('loaded',{version:1,data:{sessionId:'native-p32'}});
  await connection.send({type:'session.close',sessionId:'loaded',requestId:'close-loaded'});
  await until(()=>events.find(e=>e.requestId==='close-loaded'),'close loaded');
  assert.ok(events.some(e=>e.type==='request.completed'&&e.requestId==='close-loaded'),JSON.stringify(events));
  await connection.close();
  const traceRows=rows();assert.ok(traceRows.some(r=>r.event==='session/new'));assert.ok(traceRows.some(r=>r.event==='session/load'));
  assert.ok(traceRows.filter(r=>r.event==='initialize').every(r=>r.clientInfo?.name===(sdkVersion==='0.17.4'?'paseo':'p32-test')));
  const pids=[...new Set(traceRows.filter(r=>r.event==='start').map(r=>r.pid))];
  await until(()=>pids.every(pid=>!alive(pid)),'orphan process: '+pids.join(','));
});

test('failed ACP load releases the bridge before same-connection retry delivers ready', {timeout:30000}, async t=>{
  t.diagnostic('plugin-sdk='+sdkVersion);
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'p32-open-retry-'));
  const script=path.join(root,'agent.mjs'),trace=path.join(root,'trace.ndjson');
  const failingLoad=agent.replace("else if(m.method==='session/load')send(m.id,{});",`
 else if(m.method==='session/load'){
   if(process.env.P32_FAIL_LOAD==='1')process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:'temporary ACP load failure'}})+'\\n');
   else send(m.id,{});
 }`);
  assert.notEqual(failingLoad,agent);
  fs.writeFileSync(script,failingLoad);
  globalThis.p32AcpRoots={runtimeFile:path.join(root,'runtime.json'),registry:root};
  let provider,connection,dispose;
  t.after(async()=>{try{await connection?.close();await dispose?.();}finally{delete globalThis.p32AcpRoots;fs.rmSync(root,{recursive:true,force:true});}});
  dispose=contribute({handle(){},registerProvider(p){provider=p;}});
  connection=await provider.connect({versions:[1],capabilities:['session.persistence'],clientInfo:{name:'p32-test',version:'0.18.0'},
    launch:{command:process.execPath,args:[script],env:{...process.env,P32_TRACE:trace}}});
  const events=[];
  const open=(requestId,fail=false)=>connection.send({type:'session.open',sessionId:'retry',requestId,history:'skip',
    config:{cwd:root,env:{P32_FAIL_LOAD:fail?'1':'0'},settings:{},mcpServers:{},persist:true},
    persistence:{version:1,data:{sessionId:'native-p32'}}});
  let retry;
  connection.onEvent(event=>{
    events.push(event);
    if(event.type==='request.failed'&&event.requestId==='failed-open'){
      retry=open('retry-open');
      void retry.catch(()=>{});
    }
  });
  await open('failed-open',true);
  const failed=await until(()=>events.find(e=>e.type==='request.failed'&&e.requestId==='failed-open'),'first open failed');
  assert.match(failed.error.message,/temporary ACP load failure/);
  await retry;
  await until(()=>events.find(e=>e.type==='session.ready'&&e.requestId==='retry-open'),'retry ready');
  assert.equal(events.filter(e=>e.type==='request.failed').length,1);
  assert.ok(!events.some(e=>e.type==='session.closed'));
  const rows=fs.readFileSync(trace,'utf8').trim().split('\n').map(JSON.parse);
  const openedPids=rows.filter(r=>r.event==='session/load').map(r=>r.pid);
  assert.equal(openedPids.length,2);
  const exitIndex=rows.findIndex(r=>r.event==='exit'&&r.pid===openedPids[0]);
  const retryIndex=rows.findIndex(r=>r.event==='session/load'&&r.pid===openedPids[1]);
  assert.ok(exitIndex>=0&&exitIndex<retryIndex,'failed bridge exits before retry loads');
  const startedPids=[...new Set(rows.filter(r=>r.event==='start').map(r=>r.pid))];
  await until(()=>startedPids.filter(alive).length===1,'only one bridge remains alive');
  assert.ok(alive(openedPids[1]));
  await assert.rejects(open('duplicate-open'),/Session already open/);
});
