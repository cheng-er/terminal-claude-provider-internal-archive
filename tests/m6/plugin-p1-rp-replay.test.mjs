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

test('B1 restarting the same ACP session does not replay delivered history',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>history(claudeUuid));
 writeSubagent(f);seedDelivery(f);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>updateOf(message)?.messageId==='entry-1'),'initial delivery replay');
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='ASSISTANT-MARKER'),'initial assistant');
 await waitFor(()=>engine.messages.some(message=>blockText(updateOf(message)).includes('SUBAGENT-MARKER')),'initial subagent');
 await waitFor(()=>engine.messages.some(message=>textOf(message)?.includes('LOCAL-OUTPUT-MARKER')),'initial local output');
 const initial=engine.messages.slice();
 assert.equal(initial.filter(message=>textOf(message)==='ASSISTANT-MARKER').length,1);
 assert.equal(initial.filter(message=>updateOf(message)?.toolCallId==='tool-1'&&updateOf(message)?.sessionUpdate==='tool_call').length,1);
 assert.equal(initial.filter(message=>updateOf(message)?.toolCallId==='delivery-entry-1').length,1);
 assert.equal(initial.filter(message=>blockText(updateOf(message)).includes('SUBAGENT-MARKER')).length,1);
 assert.equal(initial.filter(message=>textOf(message)?.includes('LOCAL-OUTPUT-MARKER')).length,1);
 const before=engine.messages.length;
 fs.appendFileSync(f.transcriptPath,JSON.stringify(assistantRecord(f.claudeUuid,'a-new-1','NEW-ONE'))+'\n');
 fs.appendFileSync(f.transcriptPath,JSON.stringify(userRecord(f.claudeUuid,'u-new','NEW-USER'))+'\n');
 fs.appendFileSync(f.transcriptPath,JSON.stringify(assistantRecord(f.claudeUuid,'a-new-2','NEW-TWO'))+'\n');
 const started=await nextRun(f);
 await waitFor(()=>engine.messages.some(message=>message.method==='_terminal_chat/permission_bind'&&message.params.runId===started.runId),'second bind');
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='NEW-TWO'),'new tail');
 await delay(500);
 const after=engine.messages.slice(before);
 assert.equal(after.filter(message=>textOf(message)==='ASSISTANT-MARKER').length,0);
 assert.equal(after.filter(message=>updateOf(message)?.messageId==='u-1'||updateOf(message)?.messageId==='entry-1').length,0);
 assert.equal(after.filter(message=>updateOf(message)?.toolCallId==='tool-1').length,0);
 assert.equal(after.filter(message=>updateOf(message)?.toolCallId==='delivery-entry-1').length,0);
 assert.equal(after.filter(message=>blockText(updateOf(message)).includes('SUBAGENT-MARKER')).length,0);
 assert.equal(after.filter(message=>textOf(message)?.includes('LOCAL-OUTPUT-MARKER')).length,0);
 assert.deepEqual(after.map(textOf).filter(text=>['NEW-ONE','NEW-USER','NEW-TWO'].includes(text)),['NEW-ONE','NEW-USER','NEW-TWO']);
});

test('B2 a session switch resends only unseen records and one structured notice',{timeout:45000},async t=>{
 const first=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-1','OLD-INITIAL')]);
 const engine=launch(t,{...first,daemonUrl:first.url});
 const opened=await openSession(engine,first.sid,first.root,directServers(first.url,first.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='OLD-INITIAL'),'initial history');
 const before=engine.messages.length;
 const secondUuid=randomUUID(),secondPath=path.join(first.root,'transcript-second.jsonl');
 fs.appendFileSync(first.transcriptPath,JSON.stringify(assistantRecord(first.claudeUuid,'a-2','OLD-TAIL'))+'\n');
 fs.writeFileSync(secondPath,JSON.stringify(assistantRecord(secondUuid,'b-1','NEW-SESSION-ONE'))+'\n');
 const sessions=[{sessionId:first.claudeUuid,transcriptPath:first.transcriptPath},{sessionId:secondUuid,transcriptPath:secondPath}];
 const switchedRun=await nextRun(first,{transcriptPath:secondPath,claudeUuid:secondUuid,sessions});
 await waitFor(()=>engine.messages.some(message=>message.method==='_terminal_chat/permission_bind'&&message.params.runId===switchedRun.runId),'switch bind');
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='NEW-SESSION-ONE'),'new session record');
 await delay(500);
 const switched=engine.messages.slice(before);
 assert.equal(switched.filter(message=>textOf(message)==='OLD-INITIAL').length,0);
 assert.equal(switched.filter(message=>textOf(message)==='OLD-TAIL').length,1);
 assert.equal(switched.filter(message=>textOf(message)==='NEW-SESSION-ONE').length,1);
 const switchNotice=message=>message.method==='_terminal_chat/notice'&&message.params?.level==='info'&&message.params.message==='会话已切换。';
 assert.equal(switched.filter(switchNotice).length,1);
 const noticeAt=switched.findIndex(switchNotice);
 assert.ok(switched.findIndex(message=>textOf(message)==='OLD-TAIL')<noticeAt);
 assert.ok(noticeAt<switched.findIndex(message=>textOf(message)==='NEW-SESSION-ONE'));
 const beforeSecond=engine.messages.length;
 fs.appendFileSync(secondPath,JSON.stringify(assistantRecord(secondUuid,'b-2','NEW-SESSION-TWO'))+'\n');
 const switchedAgain=await nextRun(first,{transcriptPath:secondPath,claudeUuid:secondUuid,sessions});
 await waitFor(()=>engine.messages.some(message=>message.method==='_terminal_chat/permission_bind'&&message.params.runId===switchedAgain.runId),'second switch bind');
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='NEW-SESSION-TWO'),'second new record');
 await delay(400);
 const secondSlice=engine.messages.slice(beforeSecond);
 assert.equal(secondSlice.filter(message=>textOf(message)==='NEW-SESSION-TWO').length,1);
 assert.equal(secondSlice.filter(message=>textOf(message)==='OLD-TAIL').length,0);
 assert.equal(secondSlice.filter(message=>textOf(message)==='NEW-SESSION-ONE').length,0);
 assert.equal(engine.messages.filter(switchNotice).length,1);
});

test('B3 records written while bind is reading history appear once in order',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-1','BEFORE-BIND')]);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='BEFORE-BIND'),'initial history');
 const before=engine.messages.length,started=await nextRun(f);
 await waitFor(()=>engine.messages.some(message=>message.method==='_terminal_chat/permission_bind'&&message.params.runId===started.runId),'rebind');
 fs.appendFileSync(f.transcriptPath,JSON.stringify(userRecord(f.claudeUuid,'u-during','DURING-BIND-USER'))+'\n');
 fs.appendFileSync(f.transcriptPath,JSON.stringify(assistantRecord(f.claudeUuid,'a-during','DURING-BIND-ASSISTANT'))+'\n');
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='DURING-BIND-ASSISTANT'),'during append');
 await delay(500);
 const after=engine.messages.slice(before);
 assert.equal(after.filter(message=>textOf(message)==='BEFORE-BIND').length,0);
 assert.equal(after.filter(message=>textOf(message)==='DURING-BIND-USER').length,1);
 assert.equal(after.filter(message=>textOf(message)==='DURING-BIND-ASSISTANT').length,1);
 const texts=after.map(textOf).filter(Boolean);
 assert.ok(texts.indexOf('DURING-BIND-USER')<texts.indexOf('DURING-BIND-ASSISTANT'));
});

test('B4 restart recovers queued delivery, a frozen written card and one approval',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-1','COLD-B4')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const queueFile=path.join(f.root,'delivery',binding.runId+'.json');
 put(queueFile,{v:1,terminalId:binding.terminalId,runId:binding.runId,rate:{events:[],pausedUntil:0},recordMap:{},
  entries:[
   {id:'queued-1',state:'queued',sessionId:f.claudeUuid,display:'QUEUED-MARKER',body:'QUEUED-MARKER',createdAt:Date.now(),human:true},
   {id:'writing-1',state:'writing',sessionId:f.claudeUuid,display:'WRITING-MARKER',body:'WRITING-MARKER',createdAt:Date.now(),attemptAt:Date.now(),verifyDeadline:Date.now()+20000,startOffset:0,human:true,
    cardClosed:true,cardSnapshot:{sessionUpdate:'tool_call_update',toolCallId:'delivery-writing-1',
     title:'送入终端 · 已写入终端，结果见对话记录',kind:'other',status:'completed'}}
  ]});
 put(path.join(f.root,'interactions',binding.runId,'perm-1.json'),{id:'perm-1',state:'pending',questionIndex:0,
  context:{sessionId:f.sid,terminalId:binding.terminalId,runEpoch:binding.runId,claudeSessionId:f.claudeUuid},
  params:{sessionId:f.sid,toolCall:{toolCallId:'tool-perm',title:'PERMISSION-CARD'},options:[{optionId:'allow',name:'Allow',kind:'allow_once'}]},
  deadline:Date.now()+60000});
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 const permission=message=>message.method==='_terminal_chat/permission_requested'&&message.params?.requestId==='perm-1';
 const queuedCards=()=>engine.messages.map(updateOf).filter(update=>update?.toolCallId==='delivery-queued-1');
 await waitFor(()=>engine.messages.some(permission),'pending interaction recovery');
 await waitFor(()=>engine.messages.some(message=>updateOf(message)?.toolCallId==='delivery-writing-1'&&updateOf(message)?.title?.includes('已写入终端，结果见对话记录')),'writing card frozen');
 await waitFor(()=>queuedCards().some(card=>card.status==='in_progress'&&card.title.includes('处理完会自动发送')),'queued delivery resumed behind pending approval');
 const entries=JSON.parse(fs.readFileSync(queueFile,'utf8')).entries;
 assert.equal(entries.find(entry=>entry.id==='queued-1').state,'queued');
 const written=entries.find(entry=>entry.id==='writing-1');
 assert.equal(written.state,'verifying');
 assert.equal(written.cardClosed,true);
 assert.ok(queuedCards().every(card=>card.status==='in_progress'&&!card.title.includes('已取消')));
 assert.equal(engine.messages.filter(permission).length,1);
 assert.equal(engine.messages.some(message=>[textOf(message),message.params?.message]
  .some(text=>text?.includes('重启前有 1 条消息没有送出'))),false);
});

test('B5 cold open still projects the complete transcript',{timeout:30000},async t=>{
 const f=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-1','COLD-ONE'),assistantRecord(claudeUuid,'a-2','COLD-TWO')]);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='COLD-TWO'),'cold history tail');
 const texts=engine.messages.map(textOf).filter(Boolean);
 assert.equal(texts.filter(text=>text==='COLD-ONE').length,1);
 assert.equal(texts.filter(text=>text==='COLD-TWO').length,1);
 assert.ok(texts.indexOf('COLD-ONE')<texts.indexOf('COLD-TWO'));
});

test('B6 binding a different ACP session keeps its own full projection',{timeout:45000},async t=>{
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
 await waitFor(()=>engine.messages.some(message=>textOf(message)==='SESSION-B'),'session B');
 await delay(300);
 const texts=engine.messages.map(textOf).filter(Boolean);
 assert.equal(texts.filter(text=>text==='SESSION-A').length,1);
 assert.equal(texts.filter(text=>text==='SESSION-B').length,1);
});
