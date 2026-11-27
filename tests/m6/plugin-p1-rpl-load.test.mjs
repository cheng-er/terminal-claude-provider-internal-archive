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

function launch(t,{root,dist,agentId,runtimeFile,daemonUrl,formal=false}){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(key)));
 Object.assign(env,{NODE_OPTIONS:'',HOME:root,USERPROFILE:root,TERMINAL_CHAT_SDK_DIST:dist,TERMINAL_CHAT_RUNTIME:runtimeFile,
  TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_DAEMON_URL:daemonUrl,TERMINAL_CHAT_LOG_DIR:root,PASEO_AGENT_ID:agentId,
  TERMINAL_CHAT_PASEO_CONFIG:path.join(root,'config.json'),TERMINAL_CHAT_NO_WATCH:'1',...(formal?{TERMINAL_CHAT_FORMAL_PROVIDER:'1'}:{})});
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


test('RPL1 stopped session projects history before the load reply',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[
  userRecord(claudeUuid,'u-first','第一条用户消息'),
  assistantRecord(claudeUuid,'a-first','收到，开始执行。'),
  toolUseRecord(claudeUuid,'a-parent','parent-tool','Agent',{description:'Subagent task'}),
  userRecord(claudeUuid,'u-second','第二条用户消息'),
  assistantRecord(claudeUuid,'a-second','第二轮回复完成。')
 ]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 put(f.run.file,{...binding,state:'stopped'});
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 const history=engine.messages.slice(0,engine.messages.indexOf(opened));
 assert.deepEqual(history.filter(m=>updateOf(m)?.sessionUpdate==='user_message_chunk').map(textOf),['第一条用户消息','第二条用户消息']);
 assert.deepEqual(history.filter(m=>['收到，开始执行。','第二轮回复完成。'].includes(textOf(m))).map(textOf),['收到，开始执行。','第二轮回复完成。']);
 assert.ok(history.some(m=>updateOf(m)?.toolCallId==='parent-tool'));
});
test('RPL3 stopped load reads without consuming notices, recording transcript or choosing local output',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[
  {type:'system',subtype:'local_command',uuid:'cmd-readonly',sessionId:claudeUuid,timestamp:at(),content:'<command-name>/context</command-name>'},
  {type:'user',uuid:'output-readonly',sessionId:claudeUuid,timestamp:at(),isMeta:true,message:{role:'user',content:'## READ-ONLY-OUTPUT'}}
 ]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 put(f.run.file,{...binding,state:'stopped'});
 const runFile=path.join(f.root,'runs',binding.runId+'.json');
 const terminalFile=path.join(f.root,binding.terminalId+'.json');
 for(const file of [runFile,terminalFile])if(fs.existsSync(file)){const reg=JSON.parse(fs.readFileSync(file,'utf8'));for(const session of reg.sessions??[])session.awaitingTranscript=true;put(file,reg);}
 const beforeRun=fs.readFileSync(runFile,'utf8');
 const beforeTerminal=fs.existsSync(terminalFile)?fs.readFileSync(terminalFile,'utf8'):null;
 const notice=path.join(f.root,'notifications',binding.runId,randomUUID()+'.json');
 put(notice,{id:randomUUID(),terminalId:binding.terminalId,runId:binding.runId,sessionId:f.claudeUuid});
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 assert.ok(engine.messages.slice(0,engine.messages.indexOf(opened)).some(m=>textOf(m)?.includes('READ-ONLY-OUTPUT')));
 assert.equal(fs.existsSync(path.join(f.root,'local-command-output')),false);
 assert.equal(fs.existsSync(notice),true);
 assert.equal(fs.readFileSync(runFile,'utf8'),beforeRun);
 assert.equal(fs.existsSync(terminalFile)?fs.readFileSync(terminalFile,'utf8'):null,beforeTerminal);
});

test('RPL4 load and bind deliver mapped and unmatched cards once',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>history(claudeUuid));
 seedDelivery(f);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const deliveryFile=path.join(f.root,'delivery',binding.runId+'.json');
 const state=JSON.parse(fs.readFileSync(deliveryFile,'utf8'));
 state.entries.push({id:'tail-entry',state:'delivered',sessionId:f.claudeUuid,display:'TAIL-DELIVERY',body:'TAIL-DELIVERY',createdAt:Date.now()+10000,cardClosed:true,cardSnapshot:{sessionUpdate:'tool_call',toolCallId:'delivery-tail-entry',title:'送入终端 · 已送达',kind:'other',status:'completed',content:[{type:'content',content:{type:'text',text:'TAIL-DELIVERY'}}]}});
 put(deliveryFile,state);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'same run bind');
 await delay(500);
 for(const id of ['delivery-entry-1','delivery-tail-entry'])assert.equal(engine.messages.filter(m=>updateOf(m)?.toolCallId===id&&updateOf(m)?.sessionUpdate==='tool_call').length,1,id);
});
test('RPL5 a different run may reuse an earlier tool id without inheriting its state',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[toolUseRecord(claudeUuid,'old-use','shared-tool','Bash',{command:'echo old'})]);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>updateOf(m)?.toolCallId==='shared-tool'),'old tool');
 const before=engine.messages.length;
 const next=await nextRun(f);
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===next.runId),'new run');
 fs.appendFileSync(f.transcriptPath,JSON.stringify(toolUseRecord(f.claudeUuid,'new-use','shared-tool','Bash',{command:'echo new'}))+'\n');
 await waitFor(()=>engine.messages.slice(before).some(m=>updateOf(m)?.toolCallId==='shared-tool'),'new tool');
 const updates=engine.messages.slice(before).map(updateOf).filter(u=>u?.toolCallId==='shared-tool');
 assert.equal(updates[0].sessionUpdate,'tool_call');
 assert.equal(updates[0].rawInput.command,'echo new');
});
test('RPL2 a repeated load leaves an already bound run able to read new records',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-initial','BEFORE-RELOAD')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'initial bind');
 const before=engine.messages.length;
 const reloaded=await engine.request('session/load',{sessionId:f.sid,cwd:f.root,mcpServers:directServers(f.url,f.agentId)});
 assert.ok(reloaded.result,JSON.stringify(reloaded.error));
 fs.appendFileSync(f.transcriptPath,JSON.stringify(assistantRecord(f.claudeUuid,'a-later','AFTER-RELOAD'))+'\n');
 await waitFor(()=>engine.messages.slice(before).some(m=>textOf(m)==='AFTER-RELOAD'),'after reload');
 assert.equal(engine.messages.filter(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId).length,1);
 assert.equal(engine.messages.filter(m=>textOf(m)==='BEFORE-RELOAD').length,1);
});
for(const invalid of ['missing','json','agent','sid','cursor'])test('RPL6 invalid registration '+invalid+' rebuilds without repeating projected history',{timeout:45000},async t=>{
 const f=await managed(t,claudeUuid=>[assistantRecord(claudeUuid,'a-six','SIX-HISTORY')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 put(f.run.file,{...binding,state:'stopped'});
 const regPath=path.join(f.root,'runs',binding.runId+'.json');
 const valid=fs.readFileSync(regPath,'utf8');
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 assert.ok(engine.messages.slice(0,engine.messages.indexOf(opened)).some(m=>textOf(m)==='SIX-HISTORY'));
 if(invalid==='missing')fs.unlinkSync(regPath);
 else if(invalid==='json')fs.writeFileSync(regPath,'{');
 else {const reg=JSON.parse(valid);if(invalid==='agent')reg.managedAgentId='other';if(invalid==='sid')reg.managedSessionId='other';if(invalid==='cursor')reg.sessions=[];put(regPath,reg);}
 put(f.run.file,{...binding,state:'running'});
 await delay(800);
 fs.writeFileSync(regPath,valid);
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'bind after registration restored');
 await delay(500);
 assert.equal(engine.messages.filter(m=>textOf(m)==='SIX-HISTORY').length,1);
});
for(const [label,make,expected] of [
 ['ordinary user',sid=>userRecord(sid,'recovery-user','ordinary user message'),true],
 ['interrupt',sid=>userRecord(sid,'recovery-interrupt','[Request interrupted by user]'),false],
 ['assistant end_turn',sid=>({...assistantRecord(sid,'recovery-end','done'),message:{role:'assistant',id:'msg-end',stop_reason:'end_turn',content:[{type:'text',text:'done'}]}}),false],
 ['local stdout',sid=>({type:'system',uuid:'recovery-stdout',sessionId:sid,timestamp:at(),content:'<local-command-stdout>done</local-command-stdout>'}),false],
])test('RPL8 formal recovery '+label,{timeout:45000},async t=>{
 const f=await managed(t,sid=>[userRecord(sid,'recovery-initial','pending message'),make(sid)]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 put(f.run.file,{...binding,state:'stopped'});
 const engine=launch(t,{...f,daemonUrl:f.url,formal:true});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 put(f.run.file,{...binding,state:'running'});
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'recovery bind');
 await delay(1000);
 assert.equal(engine.messages.some(m=>m.method==='_terminal_chat/turn'&&m.params.state==='started'),expected);
});
test('RPL2 repeated stopped load does not repeat already projected history',{timeout:45000},async t=>{
 const f=await managed(t,sid=>[userRecord(sid,'repeat-user','REPEAT-USER'),assistantRecord(sid,'repeat-answer','REPEAT-ANSWER')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));put(f.run.file,{...binding,state:'stopped'});seedDelivery(f);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const first=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));assert.ok(first.result,JSON.stringify(first.error));
 const second=await engine.request('session/load',{sessionId:f.sid,cwd:f.root,mcpServers:directServers(f.url,f.agentId)});assert.ok(second.result,JSON.stringify(second.error));
 assert.equal(engine.messages.filter(m=>textOf(m)==='REPEAT-USER').length,1);
 assert.equal(engine.messages.filter(m=>textOf(m)==='REPEAT-ANSWER').length,1);
 assert.equal(engine.messages.filter(m=>updateOf(m)?.toolCallId==='delivery-entry-1').length,1);
});
