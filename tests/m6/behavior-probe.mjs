import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
const {DaemonClient}=await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'));
const root=path.resolve(import.meta.dirname,'../../artifacts/m6'),version=JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname,'../../stage/terminal-chat/vendor/VERSION.json'))).paseoVersion;
const create=()=>new DaemonClient({url:'ws://127.0.0.1:19660/ws',clientId:'m6-behavior-'+randomUUID(),clientType:'cli',appVersion:version,reconnect:{enabled:false}});
let client=create();const results=[];
setTimeout(()=>{console.error('Behavior deadline');process.exit(1);},65000).unref();
async function wait(label,test){for(let i=0;i<250;i++){const value=await test();if(value){results.push({label,passed:true});return value;}await new Promise(r=>setTimeout(r,100));}throw Error('Timed out '+label);}
try{
 await client.connect();const cwd=path.join(root,'behavior-project');fs.mkdirSync(cwd,{recursive:true});
 const agent=await client.createAgent({config:{provider:'terminal-claude',cwd,title:'M6 behavior and image reconnect'}}),sid=terminalSessionId(agent.persistence);
 const events=()=>fs.existsSync(path.join(root,'pty-fake/process.ndjson'))?fs.readFileSync(path.join(root,'pty-fake/process.ndjson'),'utf8').trim().split('\n').map(JSON.parse).filter(x=>x.agentId===agent.id):[];
 const entries=()=>{const b=JSON.parse(fs.readFileSync(path.join(root,'pty-registry/managed',sid+'.json')));return JSON.parse(fs.readFileSync(path.join(root,'pty-registry/delivery',b.runId+'.json'))).entries;};
 const first='long-'+randomUUID(),second='steer-'+randomUUID();
 await client.sendAgentMessage(agent.id,'M6_LONG_TASK',{messageId:first});await wait('first physical task started',()=>events().some(x=>x.event==='started'));
 await client.sendAgentMessage(agent.id,'M6 explicit steer fallback',{messageId:second,activeTurnBehavior:'steer'});
 await wait('official ACP unsupported steer falls back to confirmed interruption',()=>events().some(x=>x.event==='interrupted'));
 await wait('replacement message delivered with original id',()=>entries().some(x=>x.id===second&&x.state==='delivered'));
 assert.equal(entries().filter(x=>x.id===first||x.id===second).length,2);
 await wait('replacement physical task completes',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');assert.equal(events().filter(x=>x.event==='started').length,2);
 const imageId='reconnect-image-'+randomUUID(),images=[{data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',mimeType:'image/png'}];
 await client.sendAgentMessage(agent.id,'M6 reconnect image',{messageId:imageId,images});await wait('image physically delivered before disconnect',()=>entries().some(x=>x.id===imageId&&x.state==='delivered'&&x.attachmentPaths?.length===1));
 await client.close();client=create();await client.connect();await client.sendAgentMessage(agent.id,'M6 reconnect image',{messageId:imageId,images});
 await wait('image task idle after client reconnect',async()=>(await client.fetchAgent(agent.id)).agent.status==='idle');assert.equal(events().filter(x=>x.event==='started').length,3);
 await client.refreshAgent(agent.id);await client.sendAgentMessage(agent.id,'M6 reconnect image',{messageId:imageId,images});await new Promise(r=>setTimeout(r,1200));
 assert.equal(events().filter(x=>x.event==='started').length,3);assert.equal(entries().filter(x=>x.id===imageId).length,1);assert.equal(terminalSessionId((await client.fetchAgent(agent.id)).agent.persistence),sid);
 results.push({label:'same image id across client reconnect and provider refresh never resubmits',passed:true});console.log(JSON.stringify(results,null,2));
}finally{fs.writeFileSync(path.join(root,'behavior-results.json'),JSON.stringify(results,null,2));await client.close();}
