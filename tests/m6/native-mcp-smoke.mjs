import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry'),fake=path.join(root,'pty-fake'),results=[];
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-ownership-lease-smoke',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const wait=async(label,read)=>{const end=Date.now()+45000;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);};
try{
 await client.connect();const cwd=path.join(root,'native-mcp-project');const parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 final ownership lease smoke'}});
 fs.writeFileSync(path.join(fake,'mcp-request-'+parent.id+'.json'),'{}');await client.sendAgentMessage(parent.id,'M6_RUN_MCP');
 const resultFile=path.join(fake,'mcp-result-'+parent.id+'.json'),result=await wait('final normal PTY local MCP tools respond',()=>fs.existsSync(resultFile)?JSON.parse(fs.readFileSync(resultFile,'utf8')):null);assert.equal(result.code,0,result.stderr);assert.equal(result.sourceAgentId,parent.id);assert(JSON.parse(result.stdout).tools.includes('send_agent_prompt'));
 await wait('final parent completes truthfully',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');const rows=nativeRunStatus({directory:registry,sessionId:terminalSessionId(parent.persistence)});assert(rows.length>0&&rows.every(row=>row.phase==='complete'));results.push({label:'final current coordinator ownership accepts and settles original MCP',passed:true,receiptCount:rows.length});console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'native-mcp-ownership-smoke-results.json'),JSON.stringify(results,null,2));await client.close();}
