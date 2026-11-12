import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6');
const client=new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-multi-session',clientType:'cli',appVersion:'0.16.0-beta.1',reconnect:{enabled:false}});
const results=[];
setTimeout(()=>{console.error('Multi-session deadline');process.exit(1);},65000).unref();
async function wait(label,read){for(let i=0;i<300;i++){const value=await read();if(value){results.push({label,passed:true});return value;}await new Promise(resolve=>setTimeout(resolve,100));}throw Error('Timed out '+label);}
try{
 await client.connect();
 const agents=await Promise.all(['a','b'].map(async label=>{const cwd=path.join(root,'multi-'+label);fs.mkdirSync(cwd,{recursive:true});return client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 concurrent '+label}});}));
 const messageId='shared-'+randomUUID();
 await Promise.all(agents.map(agent=>client.sendAgentMessage(agent.id,'M6 identical text',{messageId})));
 const binding=agent=>JSON.parse(fs.readFileSync(path.join(root,'pty-registry/managed',terminalSessionId(agent.persistence)+'.json'),'utf8'));
 const entries=agent=>JSON.parse(fs.readFileSync(path.join(root,'pty-registry/delivery',binding(agent).runId+'.json'),'utf8')).entries;
 await wait('both concurrent prompts delivered with same id',()=>agents.every(agent=>{try{return entries(agent).some(row=>row.id===messageId&&row.state==='delivered');}catch{return false;}}));
 assert.notEqual(binding(agents[0]).agentId,binding(agents[1]).agentId);
 await wait('both concurrent sessions idle',async()=>{const snapshots=await Promise.all(agents.map(agent=>client.fetchAgent(agent.id)));return snapshots.every(row=>row.agent.status==='idle');});
 const first=agents[0],nextId='different-'+randomUUID();
 await client.sendAgentMessage(first.id,'M6 identical text',{messageId:nextId});
 await wait('different id same text delivered separately',()=>entries(first).some(row=>row.id===nextId&&row.state==='delivered'));
 assert.equal(entries(first).filter(row=>row.id===messageId||row.id===nextId).length,2);
 await wait('same-text second task idle',async()=>(await client.fetchAgent(first.id)).agent.status==='idle');
 const target=agents[1],source=first;
 await client.sendAgentMessage(target.id,'M6 delegated source task',{messageId:'delegated-'+randomUUID(),sourceAgentId:source.id});
 await wait('agent provenance preserved',()=>entries(target).some(row=>row.source===source.id&&row.human===false&&row.state==='delivered'));
 await wait('delegated task idle',async()=>(await client.fetchAgent(target.id)).agent.status==='idle');
 console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'multi-session-results.json'),JSON.stringify(results,null,2));await client.close();}
