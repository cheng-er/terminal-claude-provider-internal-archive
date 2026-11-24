import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createRequire,registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const deps=createRequire(path.resolve(import.meta.dirname,'../../deploy/plugin-p1/package.json'));
const apis=new Map(['@getpaseo/plugin','zod','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider'].map(key=>[key,pathToFileURL(deps.resolve(key)).href]));
const hooks=registerHooks({resolve(key,context,next){
  if(apis.has(key))return {url:apis.get(key),shortCircuit:true};
  const mocks={'./server/host-settings':'export function registerHostSettings(){}',
    './server/trusted-bootstrap':'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>globalThis.dgProviderRoots;'};
  if(Object.hasOwn(mocks,key))return {url:'data:text/javascript,'+encodeURIComponent(mocks[key]),shortCircuit:true};
  return next(key,context);
}});
const {default:contribute}=await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();

test('provider session.open returns the existing code and readable host refusal',async t=>{
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dg-provider-')),sdk=path.join(directory,'sdk');
  const runtimeFile=path.join(directory,'runtime.json'),configFile=path.join(directory,'config.json');
  t.after(async()=>{delete globalThis.dgProviderRoots;await fs.rm(directory,{recursive:true,force:true});});
  const url='ws://127.0.0.1:0/ws';
  await fs.writeFile(runtimeFile,JSON.stringify({managedEnabled:true,hiddenTerminal:true,url,registry:directory,nativeMcpPrivateRoot:path.join(directory,'private'),paseoInstallRoot:directory}));
  await fs.writeFile(configFile,'{}');
  await fs.mkdir(sdk);
  await fs.writeFile(path.join(sdk,'package.json'),'{"type":"module"}');
  await fs.writeFile(path.join(sdk,'index.js'),'export const createPaseoApi=()=>({});');
  await fs.writeFile(path.join(sdk,'daemon-client.js'),`export class DaemonClient{
    async connect(){} async close(){}
    getLastServerInfoMessage(){return {serverId:'dg',version:'0.16.2',permissions:[],protocolVersion:1};}
    async getDaemonStatus(){return {serverId:'dg'};}
  }`);
  globalThis.dgProviderRoots={registry:directory,runtimeFile};
  let provider;contribute({handle(){},registerProvider(p){provider=p;}});
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|CLAUDE_|TERMINAL_CHAT_|NODE_(TEST|CHANNEL)_)/i.test(key)));
  Object.assign(env,{HOME:directory,USERPROFILE:directory,TERMINAL_CHAT_SDK_DIST:sdk,TERMINAL_CHAT_PASEO_CONFIG:configFile,
    TERMINAL_CHAT_NO_WATCH:'1',TERMINAL_CHAT_DAEMON_URL:url,PASEO_AGENT_ID:'dg-agent'});
  const connection=await provider.connect({versions:[1],capabilities:['session.persistence'],
    launch:{command:process.execPath,args:[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],env}});
  t.after(()=>connection.close());
  const events=[];connection.onEvent(e=>events.push(e));
  const start=performance.now();
  await connection.send({type:'session.open',requestId:'dg-open',sessionId:'dg',history:'skip',
    config:{cwd:directory,persist:true,settings:{},env:{PASEO_AGENT_ID:'dg-agent'},
      mcpServers:{paseo:{type:'http',url:'http://127.0.0.1:0/mcp/agents?callerAgentId=dg-agent',headers:{}}}}});
  while(!events.some(e=>e.requestId==='dg-open') && performance.now()-start<8000)await delay(10);
  const failure=events.find(e=>e.type==='request.failed'&&e.requestId==='dg-open');
  assert.match(failure?.error.message??'',/权限/);
  assert.equal(failure.error.code,'DIRECT_MCP_COORDINATOR_NOT_READY');
  const elapsed=performance.now()-start;
  t.diagnostic('provider_open_ms='+elapsed.toFixed(1));
  assert.ok(elapsed<2000,'provider open exceeded 2 seconds');
});
