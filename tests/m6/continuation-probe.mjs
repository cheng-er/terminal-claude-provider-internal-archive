import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6');
const saved=JSON.parse(fs.readFileSync(path.join(root,'pty-agent.json'),'utf8'));
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-continuation',clientType:'cli',appVersion:'0.16.0-beta.1',reconnect:{enabled:false}});
const results=[];
setTimeout(()=>{console.error('Continuation exceeded deadline');process.exit(1);},70000).unref();
async function wait(label,read){for(let i=0;i<500;i++){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);}
try{
 await client.connect();const current=()=>client.fetchAgent(saved.id);
 const before=(await current()).agent;
 const sid=terminalSessionId(before.persistence);
 const bindingFile=path.join(root,'pty-registry/managed',sid+'.json');
 const binding=()=>JSON.parse(fs.readFileSync(bindingFile,'utf8'));
 const original=binding();
 await client.sendAgentMessage(saved.id,'/take-over');
 const visible=await wait('takeover visible terminal',()=>{const row=binding();return row.state==='running'&&row.terminalVisible===true&&row.runId!==original.runId?row:null;});
 assert.equal(visible.agentId,saved.id);assert.equal(visible.acpSessionId,sid);assert.equal(visible.claudeSessionId,original.claudeSessionId);
 results.push({label:'takeover preserves agent and Claude identity',passed:true});
 await client.sendAgentMessage(saved.id,'M6 visible terminal task');
 await wait('visible running',async()=>(await current()).agent.status==='running');
 await wait('visible task idle',async()=>(await current()).agent.status==='idle');
 await client.refreshAgent(saved.id);
 await client.sendAgentMessage(saved.id,'M6 after refresh');
 await wait('refresh running',async()=>(await current()).agent.status==='running');
 await wait('refresh idle',async()=>(await current()).agent.status==='idle');
 assert.equal(terminalSessionId((await current()).agent.persistence),sid);
 results.push({label:'refresh preserves original agent and ACP sid',passed:true});
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'continuation-results.json'),JSON.stringify(results,null,2));await client.close();}
