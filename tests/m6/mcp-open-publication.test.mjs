import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {createMcpContext} from '../../stage/terminal-chat/native-mcp-context.mjs';
import {createNativeMcpPrivateStore} from '../../stage/terminal-chat/native-mcp-private-config.mjs';
import {processCreated} from '../../stage/terminal-chat/process-created.mjs';
import {readIssuedOpen,accessPath} from '../../stage/terminal-chat/recovery-access.mjs';
async function fixture(t){
 const directory=path.resolve('artifacts/m6/open-publication-'+randomUUID()),sid='terminal-publication',agentId='actor',runtimeFile=path.join(directory,'runtime.json'),privateRoot=path.join(os.tmpdir(),'m6-a-private-'+randomUUID());
 await fs.mkdir(path.join(directory,'intents'),{recursive:true});await fs.writeFile(path.join(directory,'intents',sid+'.json'),JSON.stringify({agentId,acpSessionId:sid}));
 await fs.writeFile(runtimeFile,JSON.stringify({managedEnabled:true,url:'ws://127.0.0.1:19660/ws',nativeMcpPrivateRoot:privateRoot}));
 const store=await createNativeMcpPrivateStore({directory,privateRoot}),bootToken=randomUUID();await fs.writeFile(path.join(directory,'coordinator.lock'),JSON.stringify({pid:process.pid,token:bootToken}));
 const context=createMcpContext({directory,url:'ws://127.0.0.1:19660/ws',bootToken,processCreated:await processCreated(process.pid,()=>{})});await context.connected(await context.connecting());
 const keys=['PASEO_AGENT_ID','TERMINAL_CHAT_FORMAL_PROVIDER','TERMINAL_CHAT_LIFECYCLE_GENERATION'],before=Object.fromEntries(keys.map(k=>[k,process.env[k]]));Object.assign(process.env,{PASEO_AGENT_ID:agentId,TERMINAL_CHAT_FORMAL_PROVIDER:'1'});
 const bridges=[];
 t.after(async()=>{for(const key of keys)if(before[key]===undefined)delete process.env[key];else process.env[key]=before[key];for(const id of await fs.readdir(privateRoot))await store.revoke({version:1,kind:'upstream-open',id,generation:JSON.parse(await fs.readFile(path.join(privateRoot,id,'record.json'),'utf8')).owner.generation},{expectedOwner:JSON.parse(await fs.readFile(path.join(privateRoot,id,'record.json'),'utf8')).owner});await fs.rmdir(privateRoot);});
 const open=async({servers=true}={})=>{process.env.TERMINAL_CHAT_LIFECYCLE_GENERATION=randomUUID();const bridge=new ManagedBridge({directory,runtimeFile,log(){}});bridge.bootCoordinator=async()=>{};bridges.push(bridge);await bridge.open(sid,directory,true,{mcpServers:servers?[{name:'paseo',type:'http',url:'http://127.0.0.1:19660/mcp/agents?callerAgentId='+agentId,headers:[{name:'Authorization',value:'Bearer SYNTHETIC-PUBLICATION'}]}]:[]});return bridge;};
 return {directory,sid,store,privateRoot,bridges,open};
}
test('formal open publishes an opaque reference, monotonic issuance and exact private owner',async t=>{
 const f=await fixture(t),first=await f.open(),second=await f.open(),issued=await readIssuedOpen(f.directory,f.sid),file=path.join(f.directory,'intents',f.sid+'.json'),intent=JSON.parse(await fs.readFile(file,'utf8'));
 assert.equal(issued.ordinal,2);assert.equal(intent.nativeMcpOpen.generation,issued.generation);assert.equal(intent.nativeMcpOpen.ref.generation,issued.generation);assert.equal(JSON.stringify(intent).includes('SYNTHETIC-PUBLICATION'),false);
 const value=await f.store.readUpstreamSnapshot(intent.nativeMcpOpen.ref,{expectedOpen:{agentId:'actor',sessionId:f.sid,generation:issued.generation}});assert.equal(value.upstream.headers.authorization,'Bearer SYNTHETIC-PUBLICATION');await assert.rejects(first.save(),{code:'MCP_OPEN_SUPERSEDED'});await second.save();
 const without=await f.open({servers:false});assert.equal(without.intent.nativeMcpOpen.ref,null);assert.equal((await readIssuedOpen(f.directory,f.sid)).ordinal,3);
});
test('issuance publication failure preserves the prior complete authority',async t=>{
 const f=await fixture(t),first=await f.open(),before=await fs.readFile(accessPath(f.directory,f.sid)),rename=fs.rename;
 fs.rename=async(from,to)=>{if(to===accessPath(f.directory,f.sid))throw Object.assign(Error('injected issuance write'),{code:'EIO'});return rename(from,to);};
 try{await assert.rejects(f.open(),{code:'EIO'});}finally{fs.rename=rename;}
 assert.deepEqual(await fs.readFile(accessPath(f.directory,f.sid)),before);await first.save();await assert.rejects(f.bridges.at(-1).save(),{code:'MCP_UPSTREAM_UNAVAILABLE'});
});
test('intent publication failure after private creation consumes the ordinal and never restores old authority',async t=>{
 const f=await fixture(t),first=await f.open(),rename=fs.rename,file=path.join(f.directory,'intents',f.sid+'.json'),before=await fs.readFile(file);
 fs.rename=async(from,to)=>{if(to===file)throw Object.assign(Error('injected intent publication'),{code:'EIO'});return rename(from,to);};
 try{await assert.rejects(f.open(),{code:'EIO'});}finally{fs.rename=rename;}
 assert.equal((await readIssuedOpen(f.directory,f.sid)).ordinal,2);assert.deepEqual(await fs.readFile(file),before);await assert.rejects(first.save(),{code:'MCP_OPEN_SUPERSEDED'});await assert.rejects(f.bridges.at(-1).save(),{code:'MCP_UPSTREAM_UNAVAILABLE'});
 const third=await f.open();assert.equal(third.issuedOpen.ordinal,3);await third.save();
});
