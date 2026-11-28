import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';

const doubles = new Map(Object.entries({
  '@getpaseo/plugin/server/acp': 'export const runAcpProvider=()=>({connect:async()=>globalThis.p32Policy.sdk()});',
  '@getpaseo/plugin/server/provider': 'export const PROVIDER_PROTOCOL_VERSION=1,negotiateProviderCapabilities=(offered,supported)=>offered.filter(x=>supported.includes(x));',
  './server/host-settings': 'export function registerHostSettings(){}',
  './server/trusted-bootstrap': 'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>({runtimeFile:"fixture",registry:"fixture"});',
  './server/transport.mjs': 'export const bridgeConnector=()=>globalThis.p32Policy.connector;export function readProviderCatalog(){} export async function archiveProviderSession(){}',
}));
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='@getpaseo/plugin'||specifier==='zod')return next(specifier,{...context,parentURL:new URL('../../deploy/plugin-p1/package.json',import.meta.url).href});
  if(doubles.has(specifier))return {url:'data:text/javascript,'+encodeURIComponent(doubles.get(specifier)),shortCircuit:true};
  return next(specifier,context);
}});
const {default:contribute}=await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();

test('tool policy is not advertised or forwarded; ordinary open still reaches connector', async t=>{
  const calls=[],events=[];
  const connector=Object.assign(async()=>{}, {exitStatus:()=>({code:0}),shutdown:async()=>{},forceShutdown:async()=>{},waitForExit:async()=>({code:0})});
  globalThis.p32Policy={connector,sdk:()=>({onEvent(){return ()=>{};},close:async()=>{},send:async input=>{calls.push(input);}})};
  t.after(()=>{delete globalThis.p32Policy;});
  let provider;contribute({handle(){},registerProvider(value){provider=value;}});
  const connection=await provider.connect({versions:[1],capabilities:['permission','permission.tool_policy'],launch:{command:process.execPath,args:[],env:{}}});
  connection.onEvent(event=>events.push(event));
  assert.ok(connection.capabilities.includes('permission'));
  assert.ok(!connection.capabilities.includes('permission.tool_policy'));
  const config={cwd:process.cwd(),env:{},settings:{},mcpServers:{}};
  await connection.send({type:'session.open',sessionId:'one',requestId:'normal',history:'skip',config});
  assert.equal(calls.length,1);
  await connection.send({type:'session.open',sessionId:'two',requestId:'policy',history:'skip',config:{...config,toolPolicy:{preapproved:[]}}});
  assert.equal(calls.length,1);
  assert.equal(events.find(e=>e.requestId==='policy')?.error?.code,'TOOL_POLICY_UNSUPPORTED');
  await connection.close();
});
