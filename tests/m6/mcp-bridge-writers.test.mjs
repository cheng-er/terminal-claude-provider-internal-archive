import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {accessPath} from '../../stage/terminal-chat/recovery-access.mjs';
async function fixture(t){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'m6-bridge-issued-')),sid='terminal-issued',runtimeFile=path.join(directory,'runtime.json');
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});await fs.writeFile(runtimeFile,JSON.stringify({managedEnabled:true,hiddenTerminal:true,url:'ws://127.0.0.1:19660/ws'}));
 const bridge=new ManagedBridge({directMcp:true,directory,runtimeFile,log(){}});Object.assign(bridge,{sid,committed:true,intent:{agentId:'actor',acpSessionId:sid,resumeRequest:'old-request'},options:{}});
 await bridge.writeIntent({...bridge.intent,activateRequest:randomUUID()});
 bridge.lastTouch=0;
 bridge.intent={...bridge.intent,activateRequest:randomUUID()};
 return {directory,sid,bridge};
}
for(const operation of ['save','requestResume','finishPrompt','binding-touch'])test('superseded bridge cannot write through '+operation,async t=>{
 const {directory,sid,bridge}=await fixture(t),file=path.join(directory,'intents',sid+'.json'),before=await fs.readFile(file),access=await fs.readFile(accessPath(directory,sid));
 const calls={save:()=>bridge.save(),requestResume:()=>bridge.requestResume({restart:true,requestId:'new-request'}),finishPrompt:()=>{bridge.promptRestartRequest='old-request';return bridge.finishPrompt();},'binding-touch':()=>bridge.binding()};
 await assert.rejects(calls[operation](),error=>error.code==='DIRECT_MCP_OPEN_STALE');assert.deepEqual(await fs.readFile(file),before);assert.deepEqual(await fs.readFile(accessPath(directory,sid)),access);
});
test('open refuses a foreign intent before adopting or replacing its identity',async t=>{
 const {directory,sid,bridge}=await fixture(t),before=process.env.PASEO_AGENT_ID;process.env.PASEO_AGENT_ID='other';
 try{await assert.rejects(bridge.open(sid,directory,false),error=>error.code==='MANAGED_IDENTITY_CONFLICT');}finally{if(before===undefined)delete process.env.PASEO_AGENT_ID;else process.env.PASEO_AGENT_ID=before;}
});
