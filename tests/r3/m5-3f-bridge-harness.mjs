import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';import {randomUUID} from 'node:crypto';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {fakeSdkEnv} from '../support/fake-sdk.mjs';
export const pause=ms=>new Promise(r=>setTimeout(r,ms));
export async function waitFor(fn,ms=6000){const end=Date.now()+ms;while(Date.now()<end){const x=await fn();if(x)return x;await pause(15);}throw Error('bridge harness wait timed out');}
export const FIXTURE_RENAME_MAX_RETRIES=20,FIXTURE_RENAME_RETRY_MS=50;
export function renameFixtureSync(from,to,{rename=fs.renameSync,pause=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms),onRetry=record=>fs.appendFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3i-fixture-rename-retries.ndjson'),JSON.stringify(record)+'\n')}={}){
 for(let retry=0;;retry++){try{return rename(from,to);}catch(error){if(process.platform!=='win32'||error.code!=='EPERM'||retry>=FIXTURE_RENAME_MAX_RETRIES)throw error;onRetry({event:'fixture-rename-retry',from,to,retry:retry+1,limit:FIXTURE_RENAME_MAX_RETRIES,delayMs:FIXTURE_RENAME_RETRY_MS,code:error.code});pause(FIXTURE_RENAME_RETRY_MS);}}
}
export async function bridgeHarness(t,{configure=()=>[]}={}){
 const dir=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3f-bridge-')),sid='terminal-fixture',agentId='fixture-agent',sessionId=randomUUID(),file=dir+'/transcript.jsonl',runtime=dir+'/runtime.json';
 const put=(f,value)=>{fs.mkdirSync(path.dirname(f),{recursive:true});const temp=f+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));renameFixtureSync(temp,f);};
 const record=(text,uuid,type='assistant')=>({type,uuid,sessionId,timestamp:new Date().toISOString(),message:{role:type,id:'message-'+uuid,content:[{type:'text',text}]}});
 fs.writeFileSync(file,JSON.stringify(record('BEFORE canonical','before-uuid'))+'\n');
 const b={v:1,acpSessionId:sid,agentId,cwd:dir,workspaceId:'project',terminalWorkspaceId:'background',terminalId:'hidden',runId:'hidden-run',state:'running',claudeSessionId:sessionId,transcriptPath:file,effectiveOptions:defaults(),pendingOptions:defaults(),epoch:1};
 const reg={v:1,managedSessionId:sid,managedAgentId:agentId,terminalId:b.terminalId,runId:b.runId,sessionId,cwd:dir,workspaceId:'background',startId:'start-hidden',transcriptPath:file,sessions:[{sessionId,transcriptPath:file}]};
 put(dir+'/managed/'+sid+'.json',b);put(dir+'/intents/'+sid+'.json',{acpSessionId:sid,agentId,pendingOptions:defaults(),recoveryRequired:true});put(dir+'/hidden.json',reg);put(dir+'/runs/hidden-run.json',reg);put(runtime,{managedEnabled:true,hiddenTerminal:true,url:'ws://127.0.0.1:6960/ws',registry:dir,claudePath:process.execPath});
 put(dir+'/coordinator.lock',{pid:process.pid,token:randomUUID(),startedAt:new Date().toISOString()});
 put(dir+'/agent.json',{id:agentId,provider:'terminal-claude',title:'Manual fixture',cwd:dir,workspaceId:'project',status:'idle',persistence:{sessionId:sid,metadata:{title:'Manual fixture'}}});put(dir+'/frame.json',{lines:['─'.repeat(60),'❯ ','─'.repeat(60),'']});put(dir+'/config.json',{});
 put(dir+'/timeline.json',[]);
 const dist=dir+'/sdk';fs.mkdirSync(dist);fs.writeFileSync(dist+'/package.json','{"type":"module"}');
 fs.writeFileSync(dist+'/index.js','export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(dist+'/daemon-client.js',`import fs from 'node:fs';const d=process.env.M5_3F_FIXTURE,read=n=>JSON.parse(fs.readFileSync(d+'/'+n,'utf8'));export class DaemonClient{constructor(options){this.clientId=options.clientId;}async connect(){}getLastServerInfoMessage(){return {version:'0.15.0-beta.1'};}async fetchAgent(){return this.clientId==='managed-start-check'?{}:{agent:read('agent.json')};}async fetchAgentTimeline(){return {entries:read('timeline.json').map(item=>({item})),hasOlder:false,hasNewer:false};}async listTerminals(){return {terminals:[{id:'hidden',workspaceId:'background'},{id:'visible',workspaceId:'project'}]};}async captureTerminal(){fs.appendFileSync(d+'/captures','x');return read('frame.json');}sendTerminalInput(id,{data}){fs.appendFileSync(d+'/writes.ndjson',JSON.stringify({id,data,at:Date.now()})+'\\n');if(data.startsWith('\\x1b[200~'))this.body=data.slice(6,-6);if(data==='\\r'&&this.body){const b=read('managed/terminal-fixture.json');fs.appendFileSync(b.transcriptPath,JSON.stringify({type:'user',uuid:'receipt-'+Date.now(),sessionId:b.claudeSessionId,message:{role:'user',content:this.body}})+'\\n');this.body='';}}async close(){}async updateAgent(){}async respondToPermissionAndWait(){}}`);
 const extraArgs=configure({dir,dist});
 // Fake daemon assigns envelope timestamps when ACP updates reach its timeline.
 fs.appendFileSync(dist+'/daemon-client.js',`
 const fetchTimeline=DaemonClient.prototype.fetchAgentTimeline;DaemonClient.prototype.fetchAgentTimeline=async function(...args){const page=await fetchTimeline.apply(this,args);return {...page,entries:page.entries.map(e=>({...e,timestamp:e.timestamp??new Date().toISOString()}))};};`);
 const child=spawn(process.execPath,[...extraArgs,path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,M5_3F_FIXTURE:dir,...fakeSdkEnv(dist),TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_REGISTRY:dir,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:6960/ws',PASEO_AGENT_ID:agentId,TERMINAL_CHAT_PASEO_CONFIG:dir+'/config.json',TERMINAL_CHAT_NO_WATCH:'1'}});
 const messages=[],timeline=[];let buffer='',stderr='';child.stdout.on('data',chunk=>{buffer+=chunk;let n;while((n=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,n);buffer=buffer.slice(n+1);if(line){const m=JSON.parse(line);messages.push(m);const u=m.params?.update;if(!u)continue;
  if(['agent_message_chunk','user_message_chunk'].includes(u.sessionUpdate)&&u.content?.text){const type=u.sessionUpdate==='user_message_chunk'?'user_message':'assistant_message',known=timeline.find(i=>i.type===type&&i.messageId===u.messageId);if(known)known.text+=u.content.text;else timeline.push({type,messageId:u.messageId,text:u.content.text});}
  else if(u.sessionUpdate==='agent_thought_chunk'&&u.content?.text){if(timeline.at(-1)?.type==='reasoning')timeline.at(-1).text+=u.content.text;else timeline.push({type:'reasoning',text:u.content.text});}
  else if(u.toolCallId){const item={type:'tool_call',callId:u.toolCallId,status:({in_progress:'running',pending:'running',completed:'completed',failed:'failed'})[u.status],...(u.rawOutput?.message?{error:{message:u.rawOutput.message}}:{})},i=timeline.findIndex(t=>t.callId===u.toolCallId);if(i<0)timeline.push(item);else timeline[i]=item;}
  put(dir+'/timeline.json',timeline);
 }}});child.stderr.on('data',chunk=>stderr+=chunk);
 const send=m=>child.stdin.write(JSON.stringify(m)+'\n'),request=async(id,method,params={})=>{send({jsonrpc:'2.0',id,method,params});return waitFor(()=>messages.find(m=>m.id===id));};
 t.after(async()=>{child.stdin.end();await waitFor(()=>child.exitCode!==null,10000);if(child.exitCode!==0)throw Error(stderr||'bridge child failed');fs.rmSync(dir,{recursive:true,force:true});});
 await request(1,'initialize');await request(2,'session/load',{sessionId:sid,cwd:dir});await waitFor(()=>messages.some(m=>m.params?.update?.content?.text==='BEFORE canonical'));
 return {dir,sid,agentId,sessionId,file,b,reg,put,record,messages,send,request,child,writes:()=>fs.existsSync(dir+'/writes.ndjson')?fs.readFileSync(dir+'/writes.ndjson','utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[]};
}
