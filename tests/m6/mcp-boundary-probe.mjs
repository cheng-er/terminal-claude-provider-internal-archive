import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const url=file=>pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/'+file);
const {DaemonClient}=await import(url('@getpaseo/client/dist/daemon-client.js'));
const {Client}=await import(url('@modelcontextprotocol/sdk/dist/esm/client/index.js'));
const {StreamableHTTPClientTransport}=await import(url('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),capabilities=new Map(),results=[];
const receiver=http.createServer(async(req,res)=>{if(req.method!=='POST'){res.writeHead(405).end();return;}let body='';for await(const chunk of req)body+=chunk;const value=JSON.parse(body);capabilities.set(value.agentId,value.capability);res.writeHead(204).end();});
const daemon=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-mcp-boundary',clientType:'cli',appVersion:'0.16.0-beta.1',reconnect:{enabled:false}});
setTimeout(()=>{console.error('Boundary deadline');process.exit(1);},65000).unref();
try{
 await new Promise((resolve,reject)=>{receiver.once('error',reject);receiver.listen(19662,'127.0.0.1',resolve);});await daemon.connect();
 const cwd=path.join(root,'mcp-boundary-project');fs.mkdirSync(cwd,{recursive:true});
 const a=await daemon.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 MCP boundary caller A'}});
 const b=await daemon.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 MCP boundary caller B'}});
 const capability=capabilities.get(a.id);assert(capability);
 for(const item of [{name:'valid capability original caller',caller:a.id,headers:capability.headers},{name:'valid capability changed to owned caller B',caller:b.id,headers:capability.headers},{name:'no capability correct owned caller A',caller:a.id,headers:{}}]){
  const client=new Client({name:'M6 boundary fixture',version:'1.0.0'}),endpoint=new URL(capability.url),responses=[];
  endpoint.searchParams.set('callerAgentId',item.caller);
  const transport=new StreamableHTTPClientTransport(endpoint,{requestInit:{headers:item.headers},fetch:async(address,init)=>{const response=await fetch(address,init);let method;try{method=JSON.parse(init?.body??'{}').method;}catch{}responses.push({httpMethod:init?.method??'GET',rpcMethod:method??null,status:response.status});return response;}});
  try{
   await client.connect(transport);
   const result=await client.callTool({name:'create_agent',arguments:{provider:'terminal-claude/claude-opus-5-5',workspaceId:a.workspaceId,title:'M6 boundary child',initialPrompt:'M6 boundary fixture task',notifyOnFinish:false}});
   const childId=result.structuredContent?.agentId;
   const child=childId?(await daemon.fetchAgent(childId)).agent:null;
   results.push({name:item.name,rpcSucceeded:!result.isError,childCreated:!!child,parentMatchesQuery:child?.labels?.['paseo.parent-agent-id']===item.caller,responses});
  }catch(error){results.push({name:item.name,rpcSucceeded:false,errorCode:error.code??null,errorName:error.name,responses});}
  finally{await client.close();}
 }
 console.log(JSON.stringify(results,null,2));
}finally{capabilities.clear();receiver.close();await daemon.close();fs.writeFileSync(path.join(root,'mcp-boundary-results.json'),JSON.stringify(results,null,2));}
