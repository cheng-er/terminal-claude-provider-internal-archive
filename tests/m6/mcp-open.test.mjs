import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mcpOpenSnapshot} from '../../stage/terminal-chat/native-mcp-open.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
const fixture=()=>({agentId:'owned-actor',sessionId:'terminal-owned',generation:randomUUID(),daemonUrl:'ws://127.0.0.1:19660/ws',servers:[{name:'paseo',type:'http',url:'http://127.0.0.1:19660/mcp/agents?callerAgentId=owned-actor',headers:[{name:'Authorization',value:'Bearer '+randomUUID()}]}]});
const denied=input=>assert.throws(()=>mcpOpenSnapshot(input),e=>e.code==='MCP_OPEN_CONFIG_INVALID'&&e.message==='MCP_OPEN_CONFIG_INVALID');
test('the formal snapshot produces a protected direct configuration with an opaque reference',async t=>{
 const input=fixture(),root=await fs.mkdtemp(path.join(tmpdir(),'m6-open-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const snapshot=mcpOpenSnapshot(input),ref=prepareDirectOpen(path.join(root,'private'),input.sessionId,snapshot.upstream);
 assert.ok(!JSON.stringify(ref).includes(input.servers[0].headers[0].value));
 const config=JSON.parse(await fs.readFile(ref.path,'utf8'));
 assert.deepEqual(config.mcpServers.paseo,{type:'http',...snapshot.upstream});
});
test('official ACP array becomes an immutable fixed-caller snapshot',()=>{
 const input=fixture(),out=mcpOpenSnapshot(input);assert.equal(out.agentId,input.agentId);assert.equal(out.sessionId,input.sessionId);assert.equal(out.generation,input.generation);assert.equal(out.upstream.url,input.servers[0].url);assert.equal(out.upstream.headers.authorization,input.servers[0].headers[0].value);
 input.servers[0].headers[0].value='changed';assert.notEqual(out.upstream.headers.authorization,'changed');assert(Object.isFrozen(out));assert(Object.isFrozen(out.upstream));assert(Object.isFrozen(out.upstream.headers));
});
test('absent official paseo configuration is explicit and does not use global settings',()=>{
 const input=fixture();assert.equal(mcpOpenSnapshot({...input,servers:[]}),null);assert.equal(mcpOpenSnapshot({...input,servers:undefined}),null);
 assert.equal(mcpOpenSnapshot({...input,servers:[{name:'unrelated',command:'unused'}]}),null);
});
for(const mutation of ['duplicate paseo','case alias paseo','duplicate header','duplicate caller','caller case alias','wrong caller','wrong type','wrong port','remote host','userinfo','redirect path','header injection','hop header','missing agent','missing generation'])test('MCP open rejects '+mutation+' without echoing configuration',()=>{
 const input=fixture(),server=input.servers[0];
 if(mutation==='duplicate paseo')input.servers.push(structuredClone(server));
 if(mutation==='case alias paseo')server.name='PASEO';
 if(mutation==='duplicate header')server.headers.push({name:'authorization',value:'other'});
 if(mutation==='duplicate caller')server.url+='&callerAgentId=owned-actor';
 if(mutation==='caller case alias')server.url+='&CallerAgentId=owned-actor';
 if(mutation==='wrong caller')server.url=server.url.replace('owned-actor','other-owned');
 if(mutation==='wrong type')server.type='sse';
 if(mutation==='wrong port')server.url=server.url.replace('19660','16868');
 if(mutation==='remote host')server.url=server.url.replace('127.0.0.1','example.invalid');
 if(mutation==='userinfo')server.url=server.url.replace('http://','http://user:password@');
 if(mutation==='redirect path')server.url=server.url.replace('/mcp/agents','/elsewhere');
 if(mutation==='header injection')server.headers[0].value+='\r\nforged: value';
 if(mutation==='hop header')server.headers.push({name:'Host',value:'example.invalid'});
 if(mutation==='missing agent')delete input.agentId;
 if(mutation==='missing generation')delete input.generation;
 denied(input);
});
