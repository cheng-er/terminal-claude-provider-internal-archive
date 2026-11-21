import test from 'node:test';
import assert from 'node:assert/strict';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {runtimeForBinding,sessionIdentityEnvironment} from '../../stage/terminal-chat/agent-launch-runtime.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
test('single decoder accepts legacy and official plugin handles and rejects conflicts',()=>{
 const value={version:1,data:{sessionId:'terminal-original'}};
 assert.equal(terminalSessionId({sessionId:'terminal-original'}),'terminal-original');
 assert.equal(terminalSessionId({sessionId:'plugin:'+JSON.stringify(value)}),'terminal-original');
 assert.equal(terminalSessionId({sessionId:'plugin:'+JSON.stringify(value),metadata:{pluginProviderPersistence:value}}),'terminal-original');
 assert.throws(()=>terminalSessionId({sessionId:'other',metadata:{pluginProviderPersistence:value}}),/Conflicting/);
 assert.throws(()=>terminalSessionId({sessionId:'plugin:bad'}));
});
test('owner preserves conflicting intent and emits identity conflict',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'m6-owner-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));await fs.mkdir(path.join(directory,'intents'),{recursive:true});
 const intent={agentId:'a',acpSessionId:'terminal-original'},file=path.join(directory,'intents/terminal-original.json');
 await fs.writeFile(file,JSON.stringify(intent));const logs=[];
 const owner=new ManagedOwner({directory,runtime:{},log:(...args)=>logs.push(args)});
 const client={fetchAgent:async()=>({agent:{id:'a',provider:'terminal-claude',persistence:{sessionId:'other'}}})};
 await owner.tickBinding(client,[],{},async()=>{},intent,'unused',null);
 assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')),intent);assert.equal(logs[0][0],'managed-identity-conflict');
});
test('launch runtime isolates each agent and rejects mismatched identity',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'m6-runtime-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(path.join(root,'intents'),{recursive:true});
 const runtime={paseoCli:{program:process.execPath,args:[]}},binding={agentId:'a',workspaceId:'w',cwd:root,acpSessionId:'s'};
 const env=sessionIdentityEnvironment({PASEO_AGENT_ID:'a',PASEO_WORKSPACE_ID:'w',PASEO_AGENT_CWD:root,SECRET:'excluded'});
 await fs.writeFile(path.join(root,'intents/s.json'),JSON.stringify({daemonEnv:env}));
 const actual=await runtimeForBinding(root,runtime,binding);assert.equal(actual.daemonEnv.PASEO_AGENT_ID,'a');assert.equal(actual.daemonEnv.SECRET,undefined);assert.equal(runtime.daemonEnv,undefined);
 await assert.rejects(runtimeForBinding(root,runtime,{...binding,agentId:'b'}),/conflicting/);
});
