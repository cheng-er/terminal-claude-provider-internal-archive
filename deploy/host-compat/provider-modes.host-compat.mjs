import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {pathToFileURL} from 'node:url';import {execFile} from 'node:child_process';import {promisify} from 'node:util';
import {directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';
import {stagePlugin} from '../../stage/terminal-chat/tools/stage-plugin.mjs';
import {writeTrustedRootsLocator} from '../../deploy/write-trusted-roots.mjs';
import {modes,defaults} from '../../stage/terminal-chat/managed-contract.mjs';

const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
const here=import.meta.filename;
if(!process.versions.electron)test('official beta2 ACP discovers modes and applies a nondefault initial mode without skips',async()=>{const r=await promisify(execFile)(path.join(installRoot, 'Paseo.exe'),['--test','--test-reporter=tap',here],{env:{...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('NODE_TEST_')&&!k.startsWith('NODE_CHANNEL_'))),ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:''},windowsHide:true,timeout:90000}).catch(e=>{throw Error(e.stdout+e.stderr);});assert.match(r.stdout,/# tests 4\r?\n/);assert.match(r.stdout,/# pass 4\r?\n/);assert.match(r.stdout,/# skipped 0\r?\n/);});
if(process.versions.electron){
 const compiler=path.join(installRoot, "resources/app.asar/node_modules/@getpaseo/server/dist/server/server/plugins/") + path.sep;
 const {compileDirectoryPlugin}=await import(pathToFileURL(compiler+'compiler-build.js'));
 const {evaluateBundle}=await import(pathToFileURL(compiler+'bundle-evaluator.js'));
 const stage=path.resolve('stage/terminal-chat');
 async function fixture(t){
  const sandbox=await fs.mkdtemp(path.join(os.tmpdir(),'m6-modes-'));
  const root=path.join(sandbox,'registry'),plugin=path.join(sandbox,'plugin'),runtime=path.join(root,'runtime.json');
  const trace=path.join(sandbox,'children'),preload=path.join(sandbox,'trace.mjs');
  let connection;
  t.after(async()=>{try{await connection?.close();}finally{await fs.rm(sandbox,{recursive:true,force:true});}});
  await fs.mkdir(root);
  await fs.writeFile(runtime,JSON.stringify({registry:root,nativeMcpPrivateRoot:path.join(root,'private'),managedEnabled:true,hiddenTerminal:true,url:'ws://127.0.0.1:9'}));
  stagePlugin(stage,plugin);
  await writeTrustedRootsLocator(plugin,runtime,{stateRoot:path.join(sandbox,'state')});
  await fs.writeFile(preload,"import fs from 'node:fs';fs.appendFileSync(process.env.MODE_CHILDREN,JSON.stringify(process.argv)+'\\n');");
  const {serverBundle}=await compileDirectoryPlugin(plugin,'0.16.2');
  let provider;
  evaluateBundle(serverBundle)({registerProvider:value=>{provider=value;},registerSettings:()=>({}),handle(){}});
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^PASEO_|^TERMINAL_CHAT_|^NODE_TEST_|^NODE_CHANNEL_/.test(k)));
  Object.assign(env,{USERPROFILE:sandbox,NODE_OPTIONS:'--import '+pathToFileURL(preload).href,MODE_CHILDREN:trace,TERMINAL_CHAT_LOG_DIR:root,TERMINAL_CHAT_NO_WATCH:'1'});
  connection=await provider.connect({versions:[1],capabilities:['session.configure','session.persistence','prompt.message'],launch:{command:'C:/Program Files/nodejs/node.exe',args:[path.join(plugin,'bridge.mjs')],env}});
  const events=[];connection.onEvent(e=>events.push(e));
  const ready=()=>fs.writeFile(path.join(root,'coordinator.lock'),JSON.stringify({...directProcessIdentity(process.pid),token:'fixture',directMcpReady:true}));
  const config={cwd:root,persist:true,mcpServers:{paseo:{type:'http',url:'http://127.0.0.1:9/mcp/agents?callerAgentId=isolated-agent',headers:{}}},settings:{},mode:'plan',env:{PASEO_AGENT_ID:'isolated-agent'}};
  async function request(input,type){
   await connection.send(input);
   const end=Date.now()+10000;
   while(Date.now()<end){
    const e=events.find(e=>e.requestId===input.requestId&&[type,'request.failed'].includes(e.type));
    if(e){if(type!=='request.failed')assert.notEqual(e.type,'request.failed',JSON.stringify(e));return e;}
    await new Promise(r=>setTimeout(r,10));
   }
   throw Error('ACP mode deadline');
  }
  return {root,events,ready,config,request,async verifyReadOnly(before){
   assert.deepEqual(await fs.readdir(root),before);
   const children=await fs.readFile(trace,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
   for(const line of children.trim().split('\n').filter(Boolean)){
    const [exe,file]=JSON.parse(line);
    assert.equal(path.basename(exe).toLowerCase(),'node.exe');
    assert.ok(['bridge.mjs','model-manifest-probe.mjs'].includes(path.basename(file)),file);
   }
  }};
 }
 test('catalog modes come from top-level ACP modes and match the managed contract',async t=>{const f=await fixture(t),before=await fs.readdir(f.root),result=await f.request({type:'catalog',requestId:'catalog'},'catalog');assert.deepEqual(result.catalog.modes.map(m=>m.id),modes);assert.equal(result.catalog.defaultMode,defaults().mode);assert.equal((await fs.readdir(f.root)).includes('intents'),false);await f.verifyReadOnly(before);});
 test('session open applies initial plan mode and publishes the same four modes',async t=>{const f=await fixture(t);await f.ready();await f.request({type:'session.open',requestId:'open',sessionId:'boundary',history:'skip',config:f.config},'session.ready');const e=f.events.find(e=>e.type==='session.config');assert.equal(e.config.mode,'plan');assert.deepEqual(e.config.modes.map(m=>m.id),modes);});
 test('catalog and formal new session publish the same modes and model choices',async t=>{
  const f=await fixture(t);
  const {catalog}=await f.request({type:'catalog',requestId:'catalog'},'catalog');
  await f.ready();
  await f.request({type:'session.open',requestId:'open',sessionId:'boundary',history:'skip',config:f.config},'session.ready');
  const {config}=f.events.find(e=>e.type==='session.config');
  assert.deepEqual(catalog.modes,JSON.parse(JSON.stringify(config.modes)));
  assert.deepEqual(catalog.models,config.models);
  assert.deepEqual(catalog.thinkingOptions,config.thinkingOptions);
 });
 test('formal new session rejects missing MCP configuration',async t=>{
  const f=await fixture(t);
  const event=await f.request({type:'session.open',requestId:'open',sessionId:'boundary',history:'skip',config:{...f.config,mcpServers:{}}},'request.failed');
  assert.match(JSON.stringify(event.error),/DIRECT_MCP_OPEN_REQUIRED|MCP_OPEN_CONFIG_INVALID/);
  assert.equal((await fs.readdir(f.root)).includes('intents'),false);
 });
}
