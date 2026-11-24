import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import test from 'node:test';

const product=new URL('../../stage/terminal-chat/',import.meta.url);
const deps=createRequire(new URL('../../deploy/plugin-p1/package.json',import.meta.url));
const packages=new Map(['@getpaseo/plugin','zod','@getpaseo/plugin/server/provider'].map(key=>[key,pathToFileURL(deps.resolve(key)).href]));
const acp=`export const runAcpProvider=({connector})=>({async connect(){
  const stream=await connector(), reader=stream.readable.getReader(), writer=stream.writable.getWriter();
  return {onEvent(){return ()=>{};},async send(input){
    await writer.write({id:1,method:'fixture',params:{id:input.sessionId}});
    const {value}=await reader.read();
    if(value?.result!=='completed')throw Error('Fixture failed: '+JSON.stringify(value));
  },async close(){await writer.close();}};
}});`;
let trusted;
const hooks=registerHooks({resolve(key,context,next) {
  if(packages.has(key)) return {url:packages.get(key),shortCircuit:true};
  const stubs={
    '@getpaseo/plugin/server/acp':acp,
    './server/host-settings':'export function registerHostSettings(){}',
    './server/trusted-bootstrap':'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>globalThis.ui1IpcRoots();',
  };
  if(Object.hasOwn(stubs,key)) return {url:'data:text/javascript,'+encodeURIComponent(stubs[key]),shortCircuit:true};
  return next(key,context);
}});
const {default:contribute}=await import(new URL('index.server.ts',product));
hooks.deregister();

function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ui1-host-ipc-'));
  const sdk=path.join(root,'sdk');
  fs.mkdirSync(sdk);
  fs.writeFileSync(path.join(sdk,'package.json'),'{"type":"module"}');
  fs.writeFileSync(path.join(sdk,'index.js'),`export const createPaseoApi=()=>({dispose(){},agents:{subscribe(){},async list(){}}});`);
  fs.writeFileSync(path.join(sdk,'daemon-client.js'),`export class DaemonClient {
    async connect(){} async close(){}
    getLastServerInfoMessage(){return {version:process.env.UI1_HOST_VERSION,serverId:'test',protocolVersion:1,permissions:['daemon.read']};}
    async getDaemonStatus(){return {serverId:'test'};}
  }`);
  const entry=path.join(root,'child.mjs');
  fs.writeFileSync(entry,`import readline from 'node:readline';
    import {ManagedBridge} from ${JSON.stringify(new URL('managed-bridge.mjs',product).href)};
    import {ReadinessBarrier} from ${JSON.stringify(new URL('readiness.mjs',product).href)};
    for await(const line of readline.createInterface({input:process.stdin})){
      const {id}=JSON.parse(line);
      let result='completed';
      if(process.env.UI1_HOST_VERSION==='legacy'){
        await new Promise(resolve=>{process.once('message',resolve);process.send({hostRejection:'旧版拒绝'});});
      }else if(process.env.UI1_WARM==='1'){
        const barrier=new ReadinessBarrier({agentId:'fixture',url:'ws://127.0.0.1:0/ws',emit(){},log(){}});
        try{await barrier.prepare();}finally{await barrier.close();}
      }else{
        const bridge=new ManagedBridge({directory:process.env.UI1_ROOT,directMcp:true});
        bridge.intent={agentId:'fixture'};
        bridge.runtime={nativeMcpPrivateRoot:process.env.UI1_ROOT,url:'ws://127.0.0.1:0/ws'};
        bridge.bootCoordinator=async()=>{throw Error('fixture reached approved boot');};
        try{await bridge.prepareDirectOpen({},null,null);}catch(error){if(error.message!=='fixture reached approved boot')result=error.message;}
      }
      process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\\n');
    }
    if(process.connected)process.disconnect();`);
  const runtimeFile=path.join(root,'runtime.json');
  fs.writeFileSync(runtimeFile,'{}');
  trusted={runtimeFile,registry:root,pluginRoot:root,protectedRoots:[root,root,root]};
  globalThis.ui1IpcRoots=()=>trusted;
  const handlers=new Map();
  let provider;
  const dispose=contribute({handle(rpc,call){handlers.set(rpc.name,call);},registerProvider(p){provider=p;}});
  t.after(async()=>{
    try {await dispose();} finally {delete globalThis.ui1IpcRoots;fs.rmSync(root,{recursive:true,force:true});}
  });
  async function start(version,warm=false) {
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|CLAUDE_|TERMINAL_CHAT_|NODE_(TEST|CHANNEL|OPTIONS))/.test(key)));
    Object.assign(env,{HOME:root,USERPROFILE:root,UI1_HOST_VERSION:version,UI1_ROOT:root,UI1_WARM:warm?'1':'0',TERMINAL_CHAT_SDK_DIST:sdk});
    const connection=await provider.connect({versions:[1],capabilities:[],launch:{command:process.execPath,args:[entry],env}});
    await connection.send({type:'session.open',sessionId:'fixture',requestId:'open',history:'skip',config:{cwd:root,env:{},settings:{}}});
    return connection;
  }
  return {start,read:async()=> (await handlers.get('overview')({})).paseo};
}

test('首次判定前和旧资格消息均为未判定',async t=>{
  const {read,start}=setup(t);
  assert.deepEqual(await read(),{version:null,tested:false});
  const legacy=await start('legacy');
  assert.deepEqual(await read(),{version:null,tested:false});
  await legacy.close();
});

test('真实版本门经原 IPC 到概览，重启期间清空并读取新子进程的判定',async t=>{
  const {start,read}=setup(t);
  const first=await start('0.16.2');
  assert.deepEqual(await read(),{version:'0.16.2',tested:true});
  await first.close();
  assert.deepEqual(await read(),{version:null,tested:false});
  const next=await start('0.17.4');
  assert.deepEqual(await read(),{version:'0.17.4',tested:false});
  await next.close();
});

test('后台已启动时从就绪订阅已有的资格判定更新概览',async t=>{
  const {start,read}=setup(t);
  const connection=await start('0.17.4',true);
  assert.deepEqual(await read(),{version:'0.17.4',tested:false});
  await connection.close();
});
