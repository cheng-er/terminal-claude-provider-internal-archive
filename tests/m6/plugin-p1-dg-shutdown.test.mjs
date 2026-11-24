import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {registerHooks} from 'node:module';
import {setTimeout as delay} from 'node:timers/promises';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';

const script=path.join(import.meta.dirname,'fixtures/dg-bridge-family.mjs');
const modules=new Map(Object.entries({
  '@getpaseo/plugin/server/acp':'export const runAcpProvider=({connector})=>({connect:async()=>({onEvent:()=>()=>{},close:async()=>{},send:async()=>{await connector();}})});',
  '@getpaseo/plugin/server/provider':'export const PROVIDER_PROTOCOL_VERSION=1,negotiateProviderCapabilities=()=>[];',
  './server/host-settings':'export function registerHostSettings(){}',
  './server/trusted-bootstrap':'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>({registry:"unused",runtimeFile:"unused"});',
}));
const hooks=registerHooks({resolve(key,context,next){
  if (key === '@getpaseo/plugin' || key === 'zod') return next(key, {...context,parentURL:new URL('../../deploy/plugin-p1/package.json',import.meta.url).href});
  if(modules.has(key))return {url:'data:text/javascript,'+encodeURIComponent(modules.get(key)),shortCircuit:true};
  return next(key,context);
}});
const {default:contribute}=await import('../../stage/terminal-chat/index.server.ts');
hooks.deregister();

async function family(t,role){
  const directory=await fs.mkdtemp(path.join(os.tmpdir(),'dg-family-'));
  await fs.copyFile(script,path.join(directory,'coordinator.mjs'));
  t.after(async()=>{
    await fs.writeFile(path.join(directory,'stop'),'');
    await delay(120);
    await fs.rm(directory,{recursive:true,force:true});
  });
  const launch={command:process.execPath,env:{...process.env},args:[script,role,directory]};
  async function pid(name){
    const limit=performance.now()+5000;
    while(performance.now()<limit){
      try{const value=Number(await fs.readFile(path.join(directory,name),'utf8'));if(value>0)return value;}
      catch(error){if(error.code!=='ENOENT')throw error;}
      await delay(10);
    }
    assert.fail('missing fixture process '+name);
  }
  return {directory,launch,pid};
}
function alive(pid){
  try{return process.kill(pid,0);}catch(error){if(error.code==='ESRCH')return false;throw error;}
}
test('aggregate shutdown ends every held bridge within 1500 ms after attempting graceful close',async t=>{
  const f=await family(t,'alone');
  let provider;contribute({handle(){},registerProvider(value){provider=value;}});
  const connection=await provider.connect({versions:[1],capabilities:[],launch:f.launch});
  await connection.send({type:'session.open',sessionId:'dg',requestId:'open',config:{env:{},settings:{}}});
  const pid=await f.pid('alone');
  const start=performance.now();
  const close=connection.close();
  const timer=setTimeout(()=>fs.writeFile(path.join(f.directory,'stop'),''),2500);
  try{await close;}finally{clearTimeout(timer);}
  const elapsed=performance.now()-start;
  t.diagnostic('aggregate_shutdown_ms='+elapsed.toFixed(1));
  assert.ok(elapsed<=1500,'shutdown exceeded 1500 ms');
  assert.equal(alive(pid),false);
  await fs.access(path.join(f.directory,'eof'));
});
test('forced close ends verified descendants and preserves their shared coordinator',async t=>{
  const f=await family(t,'family');
  const connector=bridgeConnector(f.launch,{},{close(){}});
  await connector();
  const pids=await Promise.all(['family','owned','grandchild','coordinator'].map(f.pid));
  await connector.forceShutdown();
  assert.deepEqual(pids.map(alive),[false,false,false,true]);
});
test('plugin disposal shuts down bridges on all live provider connections',async t=>{
  const fixtures=await Promise.all([family(t,'family'),family(t,'alone')]);
  let provider;
  const dispose=contribute({handle(){},registerProvider(value){provider=value;}});
  const connections=await Promise.all(fixtures.map(f=>provider.connect({versions:[1],capabilities:[],launch:f.launch})));
  try{
    await Promise.all(connections.map((c,i)=>c.send({type:'session.open',sessionId:'dg-'+i,requestId:'open-'+i,config:{env:{},settings:{}}})));
    const pids=await Promise.all(['family','owned','grandchild','coordinator'].map(fixtures[0].pid));
    pids.push(await fixtures[1].pid('alone'));
    const start=performance.now();
    await dispose();
    assert.deepEqual(pids.map(alive),[false,false,false,true,false]);
    const elapsed=performance.now()-start;
    t.diagnostic('plugin_shutdown_ms='+elapsed.toFixed(1));
    assert.ok(elapsed<=1500,'plugin shutdown exceeded 1500 ms');
  }finally{await Promise.all(connections.map(c=>c.close()));}
});
