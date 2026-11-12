import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const moduleUrl=file=>pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/'+file);
const {DaemonClient}=await import(moduleUrl('@getpaseo/client/dist/daemon-client.js'));
const {Client}=await import(moduleUrl('@modelcontextprotocol/sdk/dist/esm/client/index.js'));
const {StreamableHTTPClientTransport}=await import(moduleUrl('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry');
const daemon=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-native-task-closure',clientType:'cli',appVersion:'0.16.0-beta.1',reconnect:{enabled:false}});
const mcp=new Client({name:'M6 synthetic closure',version:'1.0.0'});
const results=[];
const capabilities=new Map();
const receiver=http.createServer(async(req,res)=>{
 if(req.method!=='POST'){res.writeHead(405).end();return;}
 try{let body='';for await(const chunk of req)body+=chunk;const value=JSON.parse(body);capabilities.set(value.agentId,value.capability);res.writeHead(204).end();}catch{res.writeHead(400).end();}
});
setTimeout(()=>{console.error('Closure deadline');process.exit(1);},110000).unref();
async function wait(label,read){for(let i=0;i<400;i++){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);}
async function create(title){const cwd=path.join(root,'closure-project');fs.mkdirSync(cwd,{recursive:true});return daemon.createAgent({config:{provider:'terminal-claude',cwd,title}});}
function entries(agent){try{const binding=JSON.parse(fs.readFileSync(path.join(registry,'managed',terminalSessionId(agent.persistence)+'.json'),'utf8'));return JSON.parse(fs.readFileSync(path.join(registry,'delivery',binding.runId+'.json'),'utf8')).entries;}catch(error){if(error.code==='ENOENT')return [];throw error;}}
try{
 await new Promise((resolve,reject)=>{receiver.once('error',reject);receiver.listen(19662,'127.0.0.1',resolve);});
 await daemon.connect();const parent=await create('M6 closure parent');
 const capability=capabilities.get(parent.id);assert(capability);
 await mcp.connect(new StreamableHTTPClientTransport(new URL(capability.url),{requestInit:{headers:capability.headers}}));
 const children=[];
 for(const [label,prompt,event] of [['completed','M6 child completion','finished'],['failed','M6_FAIL','errored'],['permission','M6_PERMISSION','permission-required']]){
  const child=await create('M6 child '+label);children.push(child);
  const result=await mcp.callTool({name:'send_agent_prompt',arguments:{agentId:child.id,prompt,notifyOnFinish:true}});
  assert(!result.isError);
  await wait(label+' notification reaches parent',()=>entries(parent).some(row=>row.source===child.id&&row.kind==='agent-notification'&&row.display.includes('event="'+event+'"')&&row.state==='delivered'));
  assert(entries(parent).filter(row=>row.source===child.id).every(row=>row.human===false));
  await wait(label+' parent continuation running',async()=>(await daemon.fetchAgent(parent.id)).agent.status==='running');
  if(label==='permission'){
   const snapshot=(await daemon.fetchAgent(child.id)).agent;
   assert(snapshot.pendingPermissions.length>0);
   await daemon.respondToPermission(child.id,snapshot.pendingPermissions[0].id,{behavior:'allow'});
   await wait('permission child resumes and completes',async()=>(await daemon.fetchAgent(child.id)).agent.status==='idle');
   await wait('permission child final completion callback',()=>entries(parent).some(row=>row.source===child.id&&row.display.includes('event="finished"')&&row.state==='delivered'));
   await wait('permission completion wakes parent',async()=>(await daemon.fetchAgent(parent.id)).agent.status==='running');
  }
  await wait(label+' parent continuation idle',async()=>(await daemon.fetchAgent(parent.id)).agent.status==='idle');
 }
 const created=await mcp.callTool({name:'create_agent',arguments:{provider:'terminal-claude/claude-opus-5-5',workspaceId:parent.workspaceId,title:'M6 owned child',initialPrompt:'M6 owned child task',notifyOnFinish:true}});
 assert(!created.isError);const ownedId=created.structuredContent?.agentId;assert(ownedId);
 const owned=(await daemon.fetchAgent(ownedId)).agent;
 assert.equal(owned.labels['paseo.parent-agent-id'],parent.id);children.push(owned);
 results.push({label:'native child parent ownership retained',passed:true});
 await wait('created child completion callback',()=>entries(parent).some(row=>row.source===owned.id&&row.display.includes('event="finished"')&&row.state==='delivered'));
 await wait('created child callback parent idle',async()=>(await daemon.fetchAgent(parent.id)).agent.status==='idle');
 const notices=entries(parent).filter(row=>row.kind==='agent-notification').map(row=>row.id).sort();
 for(let replay=0;replay<2;replay++){
  await daemon.refreshAgent(parent.id);
  for(const child of children)await daemon.refreshAgent(child.id);
  await new Promise(resolve=>setTimeout(resolve,1500));
  assert.deepEqual(entries(parent).filter(row=>row.kind==='agent-notification').map(row=>row.id).sort(),notices);
 }
 results.push({label:'two refresh replays add no completion notice',passed:true,noticeCount:notices.length});
 fs.writeFileSync(path.join(root,'closure-agents.json'),JSON.stringify({parent,children},null,2));
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'closure-results.json'),JSON.stringify(results,null,2));capabilities.clear();receiver.close();await mcp.close();await daemon.close();}
