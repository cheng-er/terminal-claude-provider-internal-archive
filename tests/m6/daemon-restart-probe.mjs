import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),version=JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname,'../../stage/terminal-chat/vendor/VERSION.json'))).paseoVersion;
const create=()=>new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-daemon-restart-'+randomUUID(),clientType:'cli',appVersion:version,reconnect:{enabled:false}});
let client=create();const results=[],snapshots=[];
setTimeout(()=>{console.error('Daemon restart deadline');process.exit(1);},70000).unref();
async function wait(label,test){for(let i=0;i<250;i++){const value=await test();if(value){results.push({label,passed:true});return value;}await new Promise(r=>setTimeout(r,100));}throw Error('Timed out '+label);}
try{
 await client.connect();const cwd=path.join(root,'daemon-restart-project');fs.mkdirSync(cwd,{recursive:true});
 const agent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 daemon restart work'}}),sid=terminalSessionId(agent.persistence),messageId='restart-'+randomUUID();
 const events=()=>fs.existsSync(path.join(root,'pty-fake/process.ndjson'))?fs.readFileSync(path.join(root,'pty-fake/process.ndjson'),'utf8').trim().split('\n').map(JSON.parse).filter(x=>x.agentId===agent.id):[];
 const state=async()=>{const a=(await client.fetchAgent(agent.id)).agent;snapshots.push({at:new Date().toISOString(),agent:a});return a;};
 await client.sendAgentMessage(agent.id,'M6_LONG_TASK',{messageId});await wait('physical task started before daemon restart',()=>events().some(x=>x.event==='started'));
 const response=await client.restartServer('M6 isolated synthetic restart',undefined,{killTerminals:false,timeout:10000});assert.equal(response.status,'restart_requested');results.push({label:'official restart acknowledged',passed:true});
 await client.close();
 await new Promise(r=>setTimeout(r,1800));
 await wait('daemon client reconnects',async()=>{const next=create();try{await next.connect();client=next;return true;}catch{await next.close();return false;}});
 await client.refreshAgent(agent.id);
 await wait('live physical work restores running',async()=>(await state()).status==='running');
 assert.equal(terminalSessionId((await state()).persistence),sid);assert.equal(events().filter(x=>x.event==='started').length,1);results.push({label:'same agent and session without replaying submitted input',passed:true});
 await client.cancelAgent(agent.id);await wait('stop after daemon restart physically confirmed',()=>events().some(x=>x.event==='interrupted'));await wait('native idle after confirmed stop',async()=>(await state()).status==='idle');
 await client.refreshAgent(agent.id);await new Promise(r=>setTimeout(r,500));assert.equal((await state()).status,'idle');assert.equal(events().filter(x=>x.event==='started').length,1);results.push({label:'history refresh remains idle without a repeated task',passed:true});
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'daemon-restart-results.json'),JSON.stringify({results,snapshots},null,2));await client.close();}
