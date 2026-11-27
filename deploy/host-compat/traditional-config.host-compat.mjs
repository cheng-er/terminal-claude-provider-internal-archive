import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';
import {spawnSync} from 'node:child_process';


const installRoot = process.env.P3_HOST_COMPAT_ROOT;
if (!installRoot) throw new Error('USE_HOST_COMPAT_RUNNER');
async function digest(root){
 const hash=createHash('sha256');
 async function visit(dir){
  for(const name of (await fs.readdir(dir)).sort()){
   const file=path.join(dir,name);
   hash.update(JSON.stringify(path.relative(root,file)));
   if((await fs.lstat(file)).isDirectory())await visit(file);
   else hash.update(await fs.readFile(file));
  }
 }
 await visit(root);return hash.digest('hex');
}
if(!process.versions.electron)test('installed Electron runs the retired-mirror refusal through the official adapter',()=>{
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('NODE_TEST_')&&!key.startsWith('NODE_CHANNEL_')));
 const child=spawnSync(path.join(installRoot, 'Paseo.exe'),['--test','--test-reporter=tap',import.meta.filename],
  {env:{...env,ELECTRON_RUN_AS_NODE:'1',NODE_OPTIONS:''},encoding:'utf8',windowsHide:true,timeout:30000});
 assert.equal(child.status,0,child.stdout+child.stderr);
 for(const [key,count] of Object.entries({tests:1,pass:1,fail:0,skipped:0,cancelled:0}))assert.match(child.stdout,new RegExp('# '+key+' '+count+'\\r?\\n'));
});
if(process.versions.electron)test('official adapter refuses unbound readonly and real-model old mirror without registry writes',async t=>{
 const {runAcpProvider}=await import(pathToFileURL(path.join(installRoot, "resources/app.asar/node_modules/@getpaseo/plugin/dist/server/acp.js")));
 for(const model of ['readonly','claude-opus-5-5']){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'retired-electron-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const env={SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,USERPROFILE:root,HOME:root,
   TERMINAL_CHAT_ID:model==='readonly'?'missing':'previous',TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_LOG_DIR:root};
  const launch={command:'C:/Program Files/nodejs/node.exe',args:[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs'),'--terminal-chat-direct-mcp'],env};
  const before=await digest(root);
  const adapter=await runAcpProvider({id:'terminal-claude',label:'Terminal Claude',connector:()=>bridgeConnector(launch,env,new PromptBinding())()})
   .connect({versions:[1],capabilities:['prompt.message','session.persistence'],launch});
  try{
   const id=randomUUID();
   const result=new Promise(resolve=>adapter.onEvent(e=>{if(e.requestId===id&&['request.failed','session.ready'].includes(e.type))resolve(e);}));
   await adapter.send({type:'session.open',requestId:id,sessionId:'old',history:'skip',config:{persist:true,cwd:root,mcpServers:{},model,settings:{},env}});
   const event=await result;
   assert.equal(event.type,'request.failed');
   assert.match(event.error.message,/Invalid input/);
  }finally{await adapter.close();}
  assert.equal(await digest(root),before);
 }
});
