import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {projectRun,directServers} from './project-run-fixture.mjs';
import {directFlag,directProcessIdentity,prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {writeRegistration} from '../../stage/terminal-chat/registration.mjs';

const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const bridgePath=path.join(stage,'bridge.mjs');
const roots=[];
test.after(()=>{for(const root of roots)fs.rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));fs.renameSync(temp,file);};
const waitFor=async(fn,label,ms=10000)=>{const end=Date.now()+ms;for(;;){const value=await fn();if(value)return value;if(Date.now()>=end)throw Error('timed out: '+label);await delay(25);}};
const updateOf=message=>message.params?.update;
const textOf=message=>updateOf(message)?.content?.text;
const blockText=update=>Array.isArray(update?.content)?update.content.flatMap(item=>typeof item?.content?.text==='string'?[item.content.text]:[]).join('\n'):'';

let stamp=Date.now();
const at=()=>new Date(stamp+=1000).toISOString();

function base(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-rp-'));
 roots.push(root);
 const dist=path.join(root,'sdk');
 fs.mkdirSync(dist);
 fs.writeFileSync(path.join(dist,'package.json'),'{"type":"module"}');
 fs.writeFileSync(path.join(dist,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(path.join(dist,'daemon-client.js'),`export class DaemonClient{
  constructor(options){this.clientId=options?.clientId;}
  async connect(){}
  async close(){}
  getLastServerInfoMessage(){return {version:'0.16.0-beta.2'};}
  async fetchAgent(){return this.clientId==='managed-start-check'?{}:{agent:{id:process.env.PASEO_AGENT_ID,status:'idle'}};}
  async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}
  async listTerminals(){return {terminals:[]};}
  async captureTerminal(){return {lines:['❯ ']};}
  async sendTerminalInput(){}
  async updateAgent(){}
  async respondToPermissionAndWait(){}
 }`);
 fs.writeFileSync(path.join(root,'config.json'),'{}');
 return {root,dist,runtimeFile:path.join(root,'runtime.json')};
}

function launch(t,{root,dist,agentId,runtimeFile,daemonUrl}){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(key)));
 Object.assign(env,{NODE_OPTIONS:'',HOME:root,USERPROFILE:root,TERMINAL_CHAT_SDK_DIST:dist,TERMINAL_CHAT_RUNTIME:runtimeFile,
  TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_DAEMON_URL:daemonUrl,TERMINAL_CHAT_LOG_DIR:root,PASEO_AGENT_ID:agentId,
  TERMINAL_CHAT_PASEO_CONFIG:path.join(root,'config.json'),TERMINAL_CHAT_NO_WATCH:'1'});
 const child=spawn(process.execPath,[bridgePath,directFlag],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
 const messages=[];let stderr='';let sequence=0;
 readline.createInterface({input:child.stdout}).on('line',line=>messages.push(JSON.parse(line)));
 child.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
 t.after(async()=>{try{child.stdin.end();}catch{}const timer=setTimeout(()=>child.kill(),5000);try{await once(child,'close');}catch{}finally{clearTimeout(timer);}});
 const send=message=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
 const request=async(method,params={})=>{const id=++sequence;send({id,method,params});return waitFor(()=>messages.find(message=>message.id===id),method);};
 return {child,messages,stderr:()=>stderr,request};
}

async function managed(t,makeRecords,{hiddenTerminal=true}={}){
 const {root,dist,runtimeFile}=base();
 const sid='terminal-'+randomUUID(),agentId=randomUUID();
 const run=await projectRun(root,{hiddenTerminal,sid,agentId});
 const claudeUuid=run.event.session_id,transcriptPath=run.event.transcript_path;
 fs.writeFileSync(transcriptPath,makeRecords(claudeUuid).map(record=>JSON.stringify(record)+'\n').join(''));
 put(runtimeFile,{...run.runtime,registry:root});
 put(path.join(root,'coordinator.lock'),{...directProcessIdentity(process.pid),token:randomUUID(),directMcpReady:true});
 return {root,dist,runtimeFile,sid,agentId,run,claudeUuid,transcriptPath,url:run.runtime.url};
}

async function openSession(engine,sid,cwd,mcpServers){
 await engine.request('initialize',{});
 return engine.request('session/load',{sessionId:sid,cwd,mcpServers});
}

async function nextRun(f,{transcriptPath=f.transcriptPath,claudeUuid=f.claudeUuid,sessions}={}){
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const runId=randomUUID(),terminalId='pty-'+randomUUID();
 const next={...binding,runId,terminalId,epoch:(binding.epoch??0)+1,state:'running',claudeSessionId:claudeUuid,transcriptPath,startedAt:new Date().toISOString(),error:null};
 delete next.recoveryStart;delete next.notice;
 put(f.run.file,next);
 await writeRegistration(f.root,{v:1,terminalId,runId,managedAgentId:f.agentId,managedSessionId:f.sid,
  workspaceId:next.terminalWorkspaceId??next.workspaceId??'background',sessionId:claudeUuid,transcriptPath,cwd:f.root,
  event:'SessionStart',source:'resume',startId:'start-'+runId,generation:1,updatedAt:new Date().toISOString(),ended:false,
  sessions:sessions??[{sessionId:claudeUuid,transcriptPath}]});
 return {runId,terminalId};
}

const userRecord=(sessionId,uuid,text)=>({type:'user',uuid,sessionId,timestamp:at(),message:{role:'user',content:text}});
const assistantRecord=(sessionId,uuid,text)=>({type:'assistant',uuid,sessionId,timestamp:at(),message:{role:'assistant',id:'msg-'+uuid,content:[{type:'text',text}]}});
const toolUseRecord=(sessionId,uuid,toolId,name,input)=>({type:'assistant',uuid,sessionId,timestamp:at(),message:{role:'assistant',id:'msg-'+toolId,content:[{type:'tool_use',id:toolId,name,input}]}});
const toolResultRecord=(sessionId,uuid,toolId,text)=>({type:'user',uuid,sessionId,timestamp:at(),message:{role:'user',content:[{type:'tool_result',tool_use_id:toolId,content:text}]}});

function history(sessionId){
 return [
  userRecord(sessionId,'u-1','USER-MARKER'),
  assistantRecord(sessionId,'a-1','ASSISTANT-MARKER'),
  toolUseRecord(sessionId,'a-tool','tool-1','Bash',{command:'echo TOOL-CARD-MARKER',description:'TOOL-CARD-MARKER'}),
  toolResultRecord(sessionId,'u-result','tool-1','TOOL-RESULT-MARKER'),
  toolUseRecord(sessionId,'a-agent','tool-agent','Agent',{description:'SUBAGENT-PARENT',subagent_type:'general'}),
  {type:'system',subtype:'local_command',uuid:'cmd-1',sessionId,timestamp:at(),content:'<command-name>/context</command-name>'},
  {type:'user',uuid:'u-local',sessionId,timestamp:at(),isMeta:true,message:{role:'user',content:'## LOCAL-OUTPUT-MARKER'}}
 ];
}

function writeSubagent(f){
 const directory=path.join(path.dirname(f.transcriptPath),path.basename(f.transcriptPath,'.jsonl'),'subagents');
 fs.mkdirSync(directory,{recursive:true});
 fs.writeFileSync(path.join(directory,'agent-agent1.meta.json'),JSON.stringify({toolUseId:'tool-agent'}));
 fs.writeFileSync(path.join(directory,'agent-agent1.jsonl'),JSON.stringify({type:'assistant',uuid:'sub-1',sessionId:f.claudeUuid,isSidechain:true,agentId:'agent1',
  timestamp:new Date().toISOString(),message:{role:'assistant',id:'msg-sub-1',content:[{type:'text',text:'SUBAGENT-MARKER'}]}})+'\n');
}

function seedDelivery(f){
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const entry={id:'entry-1',state:'delivered',sessionId:f.claudeUuid,display:'DELIVERY-MARKER',body:'DELIVERY-MARKER',
  createdAt:Date.now(),recordId:'u-1',cardClosed:true,cardSnapshot:{sessionUpdate:'tool_call',toolCallId:'delivery-entry-1',
   title:'送入终端 · 已送达',kind:'other',status:'completed',content:[{type:'content',content:{type:'text',text:'DELIVERY-MARKER'}}]}};
 put(path.join(f.root,'delivery',binding.runId+'.json'),{v:1,terminalId:binding.terminalId,runId:binding.runId,entries:[entry],
  recordMap:{'u-1':'entry-1'},rate:{events:[],pausedUntil:0}});
}

test('RPL B6 session switch preserves the new session history',{timeout:45000},async t=>{
 const first=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-1','SESSION-A')]);
 const agentB=first.agentId,sidB='terminal-'+randomUUID(),claudeB=randomUUID(),terminalB='pty-'+randomUUID(),runB=randomUUID();
 const transcriptB=path.join(first.root,'transcript-b.jsonl');
 fs.writeFileSync(transcriptB,JSON.stringify(assistantRecord(claudeB,'b-1','SESSION-B'))+'\n');
 const upstream='http://127.0.0.1:1/mcp/agents?callerAgentId='+agentB;
 const directMcp=prepareDirectOpen(first.run.runtime.nativeMcpPrivateRoot,sidB,{url:upstream,headers:{}});
 put(path.join(first.root,'intents',sidB+'.json'),{agentId:agentB,acpSessionId:sidB,pendingOptions:defaults(),activateRequest:randomUUID(),directMcp});
 put(path.join(first.root,'managed',sidB+'.json'),{v:1,agentId:agentB,acpSessionId:sidB,runId:runB,terminalId:terminalB,state:'running',epoch:1,
  workspaceId:'project',terminalWorkspaceId:'background',pendingOptions:defaults(),effectiveOptions:defaults(),claudeSessionId:claudeB,
  transcriptPath:transcriptB,startedAt:new Date().toISOString(),directMcp});
 await writeRegistration(first.root,{v:1,terminalId:terminalB,runId:runB,managedAgentId:agentB,managedSessionId:sidB,workspaceId:'background',
  sessionId:claudeB,transcriptPath:transcriptB,cwd:first.root,event:'SessionStart',source:'resume',startId:'start-'+runB,generation:1,
  updatedAt:new Date().toISOString(),ended:false,sessions:[{sessionId:claudeB,transcriptPath:transcriptB}]});
 const engine=launch(t,{...first,daemonUrl:first.url});
 const opened=await openSession(engine,first.sid,first.root,directServers(first.url,first.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='SESSION-A'),'session A');
 const switched=await engine.request('session/load',{sessionId:sidB,cwd:first.root,mcpServers:directServers(first.url,agentB)});
 assert.ok(switched.result,JSON.stringify(switched.error));
 try{await waitFor(()=>engine.messages.some(message=>textOf(message)==='SESSION-B'),'session B');}catch(error){console.error('RPL-EVIDENCE',JSON.stringify({messages:engine.messages,stderr:engine.stderr()}));throw error;}
 await delay(300);
 const texts=engine.messages.map(textOf).filter(Boolean);
 assert.equal(texts.filter(text=>text==='SESSION-A').length,1);
 assert.equal(texts.filter(text=>text==='SESSION-B').length,1);
});
