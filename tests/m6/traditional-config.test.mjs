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
if(!process.versions.electron)test('old mirror new, refresh and continue refuse before session or key writes',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'old-mirror-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const runtime=path.join(root,'runtime.json'), registry=path.join(root,'registry'), privateRoot=path.join(root,'keys');
  await fs.mkdir(registry);
  await fs.writeFile(runtime,JSON.stringify({registry,nativeMcpPrivateRoot:privateRoot,managedEnabled:true,paseoInstallRoot:root}));
  const records=JSON.stringify({v:1,bindings:{archived:{agentId:'old-agent',runId:'retired',acpSessionId:'terminal-old',archived:true}}});
  await fs.writeFile(path.join(registry,'bindings.json'),records);
  const before=await digest(registry);
  for(const env of [{TERMINAL_CHAT_ID:'old'},{TERMINAL_CHAT_RUN_ID:'retired'},{TERMINAL_CHAT_WORKSPACE:'ws'},{PASEO_AGENT_ID:'old-agent'},{sidOnly:true}]){
    const {sidOnly,...identity}=env;
    const rpc=(id,method,params)=>JSON.stringify({jsonrpc:'2.0',id,method,params});
    const requests=[rpc(1,'initialize',{}),rpc(2,sidOnly?'session/load':'session/new',{...(sidOnly?{sessionId:'terminal-old'}:{}),cwd:root,mcpServers:[]}),
      rpc(3,'session/load',{sessionId:'terminal-old',cwd:root,mcpServers:[]}),
      rpc(4,'session/prompt',{sessionId:'terminal-old',prompt:[{type:'text',text:'continue'}]})];
    const child=spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs'),'--terminal-chat-direct-mcp'],{
      env:{SystemRoot:process.env.SystemRoot,PATH:process.env.PATH,USERPROFILE:root,HOME:root,TERMINAL_CHAT_RUNTIME:runtime,
        TERMINAL_CHAT_LOG_DIR:registry,TERMINAL_CHAT_REGISTRY:registry,TERMINAL_CHAT_PASEO_CONFIG:path.join(root,'absent.json'),PASEO_AGENT_ID:'fresh-agent',...identity},
      input:requests.join('\n')+'\n',encoding:'utf8',windowsHide:true,timeout:20000});
    assert.equal(child.status,0,child.stderr);
    const replies=child.stdout.trim().split(/\r?\n/).map(JSON.parse);
    for(const id of [2,3,4])assert.equal(replies.find(r=>r.id===id)?.error?.data?.code,'TYPE');
    assert.deepEqual(child.stderr.trim().split(/\r?\n/).map(JSON.parse),Array(3).fill({event:'terminal-chat-diagnostic',code:'TYPE',message:'Invalid input'}));
    assert.equal(await digest(registry),before);
    assert.deepEqual(await fs.readdir(registry),['bindings.json']);
    assert.equal(await fs.readFile(path.join(registry,'bindings.json'),'utf8'),records);
    await assert.rejects(fs.access(privateRoot),{code:'ENOENT'});
  }
});
