import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry'),fake=path.join(root,'pty-fake'),results=[],children=[];
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-local-mcp-events',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const wait=async(label,read)=>{const end=Date.now()+45000;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);};
try{
 await client.connect();const parent=(await client.fetchAgent(read(path.join(root,'native-mcp-takeover-results.json')).parentId)).agent;assert.equal(parent.title,'M6 pending MCP refresh');assert(parent.cwd.startsWith(root));const sid=terminalSessionId(parent.persistence),binding=read(path.join(registry,'managed',sid+'.json'));
 const entries=()=>read(path.join(registry,'delivery',binding.runId+'.json'))?.entries??[];
 for(const [label,prompt,event] of [['failure','M6_FAIL','errored'],['permission','M6_PERMISSION','permission-required']]){
  const child=await client.createAgent({config:{provider:'terminal-claude',cwd:parent.cwd,title:'M6 actual local MCP '+label}});children.push(child);
  const resultFile=path.join(fake,'mcp-result-'+parent.id+'.json');try{fs.unlinkSync(resultFile);}catch(error){if(error.code!=='ENOENT')throw error;}
  fs.writeFileSync(path.join(fake,'mcp-request-'+parent.id+'.json'),JSON.stringify({tool:'send_agent_prompt',arguments:{agentId:child.id,prompt,notifyOnFinish:true}}));await client.sendAgentMessage(parent.id,'M6_RUN_MCP');
  const result=await wait(label+' actual terminal MCP send',()=>read(resultFile));assert.equal(result.code,0,result.stderr);assert(!JSON.parse(result.stdout).result.isError);
  await wait(label+' callback delivered',()=>entries().some(row=>row.source===child.id&&row.kind==='agent-notification'&&row.display.includes('event="'+event+'"')&&row.state==='delivered'&&row.human===false));
  await wait(label+' callback parent continuation running',async()=>(await client.fetchAgent(parent.id)).agent.status==='running');
  if(label==='permission'){
   const snapshot=(await client.fetchAgent(child.id)).agent;assert(snapshot.pendingPermissions.length>0);await client.respondToPermission(child.id,snapshot.pendingPermissions[0].id,{behavior:'allow'});
   await wait('permission child completes after allow',async()=>(await client.fetchAgent(child.id)).agent.status==='idle');await wait('permission child completion callback delivered',()=>entries().some(row=>row.source===child.id&&row.kind==='agent-notification'&&row.display.includes('event="finished"')&&row.state==='delivered'));
   await wait('permission final callback parent running',async()=>(await client.fetchAgent(parent.id)).agent.status==='running');
  }
  await wait(label+' parent continuation idle',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');
 }
 const notices=entries().filter(row=>row.kind==='agent-notification').map(row=>row.id).sort();for(let replay=0;replay<2;replay++){await client.refreshAgent(parent.id);for(const child of children)await client.refreshAgent(child.id);await new Promise(resolve=>setTimeout(resolve,1500));assert.deepEqual(entries().filter(row=>row.kind==='agent-notification').map(row=>row.id).sort(),notices);}
 assert.equal(read(path.join(registry,'managed',sid+'.json')).runId,binding.runId);results.push({label:'two real formal refresh replays add no completion or permission callback',passed:true,noticeCount:notices.length});console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'native-mcp-events-results.json'),JSON.stringify(results,null,2));await client.close();}
