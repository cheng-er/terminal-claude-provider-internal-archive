import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry'),fake=path.join(root,'pty-fake'),results=[];
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-native-mcp-product',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const wait=async(label,read)=>{const end=Date.now()+60000;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);};
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
let parent,child;
try{
 await client.connect();const cwd=path.join(root,'native-mcp-project');fs.mkdirSync(cwd,{recursive:true});
 parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 run-bound MCP parent'}});
 const binding=()=>read(path.join(registry,'managed',terminalSessionId(parent.persistence)+'.json'));
 const execute=async(request,label)=>{
  const resultFile=path.join(fake,'mcp-result-'+parent.id+'.json');try{fs.unlinkSync(resultFile);}catch(error){if(error.code!=='ENOENT')throw error;}
  fs.mkdirSync(fake,{recursive:true});fs.writeFileSync(path.join(fake,'mcp-request-'+parent.id+'.json'),JSON.stringify(request));
  await client.sendAgentMessage(parent.id,'M6_RUN_MCP');await wait(label+' running',async()=>(await client.fetchAgent(parent.id)).agent.status==='running');
  const result=await wait(label+' terminal result',()=>read(resultFile));assert.equal(result.code,0,result.stderr);assert.equal(result.sourceAgentId,parent.id);assert.equal(result.hasNativeMcpConfig,true);const output=JSON.parse(result.stdout);assert(output.tools.includes('send_agent_prompt'));assert(output.tools.includes('create_agent'));if(request.tool)assert(!output.result.isError);return output;
 };
 await execute({},'initial local MCP');const first=await wait('parent SessionStart after launcher verify',()=>{const b=binding();return b?.state==='running'&&b.nativeMcpLaunchContext?b:null;});
 await wait('initial parent idle',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');
 const rows=nativeRunStatus({directory:registry,sessionId:first.acpSessionId});assert(rows.length>0);assert(rows.every(row=>row.channel==='mcp'&&row.phase==='complete'));results.push({label:'actual MCP initialize/list settled under physical run',passed:true,receiptCount:rows.length});
 await client.refreshAgent(parent.id);const refreshed=await wait('fresh open updates formal generation',()=>{const b=binding();return b?.nativeMcpLaunchContext?.openGeneration!==first.nativeMcpLaunchContext.openGeneration?b:null;});assert.equal(refreshed.runId,first.runId);assert.deepEqual(refreshed.nativeMcpLaunchContext.runConfig,first.nativeMcpLaunchContext.runConfig);
 child=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 local MCP send target'}});
 await execute({tool:'send_agent_prompt',arguments:{agentId:child.id,prompt:'M6 child local MCP completion',notifyOnFinish:true}},'refreshed local MCP send');
 const childBinding=await wait('child launched from original official MCP',()=>{const files=path.join(registry,'managed');return fs.readdirSync(files).map(name=>read(path.join(files,name))).find(b=>b?.agentId===child.id&&b.state==='running');});
 await wait('child source preserves parent identity',()=>read(path.join(registry,'delivery',childBinding.runId+'.json'))?.entries.some(row=>row.source===parent.id&&row.human===false));
 await wait('child completion wakes parent',()=>read(path.join(registry,'delivery',first.runId+'.json'))?.entries.some(row=>row.source===child.id&&row.kind==='agent-notification'&&row.display.includes('event="finished"')&&row.state==='delivered'));
 await wait('parent finishes continuation',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');
 const created=await execute({tool:'create_agent',arguments:{provider:'terminal-claude/claude-opus-5-5',workspaceId:parent.workspaceId,title:'M6 local MCP owned child',initialPrompt:'M6 local owned child task',notifyOnFinish:true}},'local MCP create');
 const ownedId=created.result.structuredContent?.agentId;assert(ownedId);const owned=(await client.fetchAgent(ownedId)).agent;assert.equal(owned.labels['paseo.parent-agent-id'],parent.id);results.push({label:'actual local MCP create has correct native parent',passed:true,agentId:ownedId});
 await wait('created child completion wakes original parent',()=>read(path.join(registry,'delivery',first.runId+'.json'))?.entries.some(row=>row.source===ownedId&&row.kind==='agent-notification'&&row.state==='delivered'));
 await wait('created child callback parent idle',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');
 fs.writeFileSync(path.join(root,'native-mcp-owned-agents.json'),JSON.stringify({parentId:parent.id,childId:child.id,ownedId,sessionId:first.acpSessionId,runId:first.runId}));console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'native-mcp-results.json'),JSON.stringify({results,parentId:parent?.id,childId:child?.id},null,2));await client.close();}
