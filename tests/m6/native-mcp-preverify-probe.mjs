import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {nativeRunStatus} from '../../stage/terminal-chat/native-run-guard.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),registry=path.join(root,'pty-registry'),fake=path.join(root,'pty-fake'),results=[];
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-before-verify-fault',clientType:'cli',appVersion:'0.16.0-beta.2',reconnect:{enabled:false}});
const read=file=>{try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const wait=async(label,read)=>{const end=Date.now()+45000;while(Date.now()<end){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,75));}throw Error('Timed out '+label);};
let gate,parent;
try{
 await client.connect();const cwd=path.join(root,'mcp-preverify-project');fs.mkdirSync(cwd,{recursive:true});parent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 before verify refresh rejection'}});
 const sid=terminalSessionId(parent.persistence),binding=()=>read(path.join(registry,'managed',sid+'.json')),row=()=>read(path.join(registry,'takeover',sid+'.json'));
 await client.sendAgentMessage(parent.id,'M6 preverify warmup');await wait('source running',async()=>(await client.fetchAgent(parent.id)).agent.status==='running');await wait('source idle',async()=>(await client.fetchAgent(parent.id)).agent.status==='idle');const source=binding();
 gate=path.join(fake,'mcp-launcher-gate-'+parent.id+'.json');await atomicJson(gate,{hold:true});await client.sendAgentMessage(parent.id,'/take-over');const paused=await wait('owned launcher paused before MCP verify',()=>read(path.join(fake,'mcp-launcher-paused-'+parent.id+'.json')));
 const jobFile=path.join(registry,'launch',paused.runId+'.json'),jobBefore=fs.readFileSync(jobFile),old=JSON.parse(jobBefore);assert.equal(paused.phase,'before-mcp-verify');assert.equal(row().launch.runId,paused.runId);
 await client.refreshAgent(parent.id);await wait('fresh open invalidates old startup generation',()=>binding().nativeMcpLaunchContext.openGeneration!==source.nativeMcpLaunchContext.openGeneration);
 await atomicJson(gate,{hold:false});const exit=await wait('real B launcher rejects stale MCP context',()=>read(path.join(registry,'launch',paused.runId+'.exit.json')));assert.match(exit.error,/MCP_PRIVATE_LAUNCH_CONTEXT_MISMATCH/);assert.equal(exit.pid,undefined);assert.deepEqual(fs.readFileSync(jobFile),jobBefore);
 const events=()=>fs.readFileSync(path.join(fake,'process.ndjson'),'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(e=>e.agentId===parent.id&&e.runId===paused.runId);
 assert.equal(events().length,0);assert.equal(nativeRunStatus({directory:registry,sessionId:sid}).length,0);results.push({label:'target program never spawned and no MCP receipt was issued',passed:true,runId:paused.runId,launcherError:exit.error});
 await wait('rejected attempt remains an explicit failed takeover',()=>row()?.state==='failed');assert.equal(row().launch.runId,old.runId);assert.equal(events().length,0);assert(read(path.join(registry,'intents',sid+'.json')));results.push({label:'rejected attempt retained without implicit restart or resend',passed:true});console.log(JSON.stringify(results,null,2));
}finally{if(gate)await atomicJson(gate,{hold:false});fs.writeFileSync(path.join(root,'native-mcp-preverify-results.json'),JSON.stringify({parentId:parent?.id,results},null,2));await client.close();}
