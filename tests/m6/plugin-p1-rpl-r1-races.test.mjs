import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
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

function launch(t,{root,dist,agentId,runtimeFile,daemonUrl,formal=false,slowHub=false}){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(key)));
 Object.assign(env,{NODE_OPTIONS:'',HOME:root,USERPROFILE:root,TERMINAL_CHAT_SDK_DIST:dist,TERMINAL_CHAT_RUNTIME:runtimeFile,
  TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_DAEMON_URL:daemonUrl,TERMINAL_CHAT_LOG_DIR:root,PASEO_AGENT_ID:agentId,
  TERMINAL_CHAT_PASEO_CONFIG:path.join(root,'config.json'),TERMINAL_CHAT_NO_WATCH:'1',...(formal?{TERMINAL_CHAT_FORMAL_PROVIDER:'1'}:{})});
 const preload=path.join(root,'slow-hub.mjs');
 if(slowHub)fs.writeFileSync(preload,"const original=globalThis.setInterval;globalThis.setInterval=(fn,ms,...args)=>original(fn,ms===1000?5000:ms,...args);");
 const child=spawn(process.execPath,[...(slowHub?['--import',pathToFileURL(preload).href]:[]),bridgePath,directFlag],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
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


async function stoppedSession(first){
 const sid='terminal-'+randomUUID(),claude=randomUUID(),terminal='pty-'+randomUUID(),run=randomUUID();
 const transcript=path.join(first.root,'transcript-b.jsonl');
 fs.writeFileSync(transcript,JSON.stringify(assistantRecord(claude,'b-history','B-STOPPED-HISTORY'))+'\n');
 const upstream='http://127.0.0.1:1/mcp/agents?callerAgentId='+first.agentId;
 const directMcp=prepareDirectOpen(first.run.runtime.nativeMcpPrivateRoot,sid,{url:upstream,headers:{}});
 put(path.join(first.root,'intents',sid+'.json'),{agentId:first.agentId,acpSessionId:sid,pendingOptions:defaults(),activateRequest:randomUUID(),directMcp});
 put(path.join(first.root,'managed',sid+'.json'),{v:1,agentId:first.agentId,acpSessionId:sid,runId:run,terminalId:terminal,state:'stopped',epoch:1,
  workspaceId:'project',terminalWorkspaceId:'background',pendingOptions:defaults(),effectiveOptions:defaults(),claudeSessionId:claude,
  transcriptPath:transcript,startedAt:new Date().toISOString(),directMcp});
 await writeRegistration(first.root,{v:1,terminalId:terminal,runId:run,managedAgentId:first.agentId,managedSessionId:sid,workspaceId:'background',
  sessionId:claude,transcriptPath:transcript,cwd:first.root,event:'SessionStart',source:'resume',startId:'start-'+run,generation:1,
  updatedAt:new Date().toISOString(),ended:false,sessions:[{sessionId:claude,transcriptPath:transcript}]});
 return {sid,run};
}

test('review: old activity completing after switch must not emit under stopped B',{timeout:45000},async t=>{
 const first=await managed(t,claude=>[userRecord(claude,'a-pending','A-PENDING')]);
 const b=await stoppedSession(first);
 const binding=JSON.parse(fs.readFileSync(first.run.file,'utf8'));
 const entered=path.join(first.root,'old-activity-entered');
 const release=path.join(first.root,'release-old-activity');
 const returned=path.join(first.root,'old-activity-returned');
 const sdk=path.join(first.dist,'daemon-client.js');
 let stub=fs.readFileSync(sdk,'utf8');
 stub="import fs from 'node:fs'; let captures=0;\n"+stub.replace("return {terminals:[]};",
  'return {terminals:[{id:'+JSON.stringify(binding.terminalId)+'}]};').replace("return {lines:['❯ ']};", [
  'if(++captures===2){',
  ' fs.writeFileSync('+JSON.stringify(entered)+',"");',
  ' for(let i=0;i<1500&&!fs.existsSync('+JSON.stringify(release)+');i++)await new Promise(resolve=>setTimeout(resolve,20));',
  ' fs.writeFileSync('+JSON.stringify(returned)+',"");',
  '}',
  "return {lines:['──────────','❯','──────────','esc to interrupt']};"
 ].join('\n'));
 fs.writeFileSync(sdk,stub);
 const engine=launch(t,{...first,daemonUrl:first.url,formal:true});
 const opened=await openSession(engine,first.sid,first.root,directServers(first.url,first.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/turn'&&m.params.turnId==='recovered-a-pending'&&m.params.state==='started'),'old activity active');
 await waitFor(()=>fs.existsSync(entered),'old activity blocked in synthetic capture');
 t.after(()=>fs.writeFileSync(release,''));
 const request=engine.request('session/load',{sessionId:b.sid,cwd:first.root,mcpServers:directServers(first.url,first.agentId)});
 const switched=await Promise.race([request,delay(10000).then(()=>null)]);
 assert.equal(fs.existsSync(release),false,'A capture must remain blocked until B answers');
 assert.ok(switched?.result,JSON.stringify(switched?.error));
 fs.writeFileSync(release,'');
 await waitFor(()=>fs.existsSync(returned),'old activity capture returned');
 await delay(400);
 assert.ok(!engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===b.run),'B was never bound');
 const leaked=engine.messages.filter(m=>m.params?.sessionId===b.sid&&updateOf(m)?.toolCallId==='recovered-a-pending');
 console.log('review-event old activity tagged as B',JSON.stringify(leaked));
 assert.deepEqual(leaked,[]);
});

test('review: stopped B history must reach ACP while old poll is waiting on its SDK',{timeout:45000},async t=>{
 const first=await managed(t,claude=>[assistantRecord(claude,'a-old','A-HISTORY')]);
 const b=await stoppedSession(first);
 const entered=path.join(first.root,'old-poll-entered');
 const release=path.join(first.root,'release-old-poll');
 const sdk=path.join(first.dist,'daemon-client.js');
 const stub=fs.readFileSync(sdk,'utf8');
 const instrument=[
  "if(this.clientId==='managed-start-check'){",
  ' fs.writeFileSync('+JSON.stringify(entered)+',"");',
  ' for(let i=0;i<1500&&!fs.existsSync('+JSON.stringify(release)+');i++)await new Promise(resolve=>setTimeout(resolve,20));',
  ' return {};',
  "}return {agent:{id:process.env.PASEO_AGENT_ID,status:'idle'}};"
 ].join('\n');
 fs.writeFileSync(sdk,"import fs from 'node:fs';\n"+stub.replace("return this.clientId==='managed-start-check'?{}:{agent:{id:process.env.PASEO_AGENT_ID,status:'idle'}};",instrument));
 const engine=launch(t,{...first,daemonUrl:first.url});
 const opened=await openSession(engine,first.sid,first.root,directServers(first.url,first.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>fs.existsSync(entered),'old poll blocked in synthetic fetch');
 t.after(()=>fs.writeFileSync(release,''));
 const switchStarted=Date.now();
 const request=engine.request('session/load',{sessionId:b.sid,cwd:first.root,mcpServers:directServers(first.url,first.agentId)});
 const resultBeforeRelease=await Promise.race([request,delay(10000).then(()=>null)]);
 const historyBeforeRelease=engine.messages.some(m=>m.params?.sessionId===b.sid&&textOf(m)==='B-STOPPED-HISTORY');
 assert.equal(fs.existsSync(release),false,'A must remain blocked until B answers');
 assert.ok(resultBeforeRelease,'B load stayed pending until old fetch was released');
 assert.ok(historyBeforeRelease,'B history stayed pending until old fetch was released');
 fs.writeFileSync(release,'');
 const switched=resultBeforeRelease;
 assert.ok(switched.result,JSON.stringify(switched.error));
 const historyAfterRelease=engine.messages.some(m=>m.params?.sessionId===b.sid&&textOf(m)==='B-STOPPED-HISTORY');
 console.log('review-event poll blocking',JSON.stringify({resultBeforeRelease:!!resultBeforeRelease,historyBeforeRelease,historyAfterRelease,elapsed:Date.now()-switchStarted}));
 await delay(400);
 assert.ok(!engine.messages.some(m=>m.params?.sessionId===b.sid&&textOf(m)==='A-HISTORY'));
});

test('review: repeated load after transient registration loss must not duplicate same-file history',{timeout:45000},async t=>{
 const f=await managed(t,claude=>[assistantRecord(claude,'same-file','SAME-FILE-HISTORY')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 seedDelivery(f);
 const registration=path.join(f.root,'runs',binding.runId+'.json');
 const original=fs.readFileSync(registration);
 put(f.run.file,{...binding,state:'stopped'});
 const engine=launch(t,{...f,daemonUrl:f.url});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 assert.equal(engine.messages.filter(m=>textOf(m)==='SAME-FILE-HISTORY').length,1);
 assert.equal(engine.messages.filter(m=>updateOf(m)?.toolCallId==='delivery-entry-1').length,1);
 fs.unlinkSync(registration);
 put(f.run.file,{...binding,state:'running'});
 await delay(1200);
 put(f.run.file,{...binding,state:'stopped'});
 await delay(450);
 fs.writeFileSync(registration,original);
 const loaded=await engine.request('session/load',{sessionId:f.sid,cwd:f.root,mcpServers:directServers(f.url,f.agentId)});
 assert.ok(loaded.result,JSON.stringify(loaded.error));
 const history=engine.messages.filter(m=>textOf(m)==='SAME-FILE-HISTORY').length;
 const cards=engine.messages.filter(m=>updateOf(m)?.toolCallId==='delivery-entry-1').length;
 console.log('review-event history and delivery after repeat load',JSON.stringify({history,cards}));
 assert.deepEqual({history,cards},{history:1,cards:1});
});

test('review: a failed bind retry must not re-emit a card already shown in load',{timeout:45000},async t=>{
 const f=await managed(t,claude=>[userRecord(claude,'u-1','RETRY-DELIVERY')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 seedDelivery(f);
 const sdk=path.join(f.dist,'daemon-client.js');
 const stub=fs.readFileSync(sdk,'utf8');
 fs.writeFileSync(sdk,'let inspections=0;\n'+stub.replace('return {terminals:[]};',
  "if(++inspections===1)throw Error('SYNTHETIC_FIRST_INSPECT_FAILURE');return {terminals:[]};"));
 const engine=launch(t,{...f,daemonUrl:f.url,formal:true});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 const countCards=()=>engine.messages.filter(m=>updateOf(m)?.toolCallId==='delivery-entry-1').length;
 assert.equal(engine.messages.slice(0,engine.messages.indexOf(opened)).filter(m=>updateOf(m)?.toolCallId==='delivery-entry-1').length,1);
 const binds=()=>engine.messages.filter(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId).length;
 await waitFor(()=>binds()>=2,'bind retry after first inspect failure');
 await delay(700);
 const starts=engine.messages.filter(m=>m.method==='_terminal_chat/turn'&&m.params.state==='started'&&m.params.turnId==='recovered-u-1').length;
 const counts={cards:countCards(),starts};
 console.log('review-event bind retry',JSON.stringify({binds:binds(),...counts}));
 assert.deepEqual(counts,{cards:1,starts:1});
});

test('review: the cross-file deduplication limit can duplicate a copied record',{timeout:45000},async t=>{
 const f=await managed(t,claude=>[assistantRecord(claude,'copied-record','COPIED-HISTORY')]);
 const engine=launch(t,{...f,daemonUrl:f.url});
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'original bind');
 const copy=path.join(f.root,'copied-transcript.jsonl');
 fs.copyFileSync(f.transcriptPath,copy);
 const next=await nextRun(f,{transcriptPath:copy,claudeUuid:f.claudeUuid});
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===next.runId),'copy-file bind');
 await waitFor(()=>engine.messages.filter(m=>textOf(m)==='COPIED-HISTORY').length===2,'copied record repeats');
 console.log('review-event separate files with same record UUID',JSON.stringify({history:2}));
});
test('RPL R3 repeated load enters the real protected MCP history path without touching the active run',{timeout:45000},async t=>{
 const f=await managed(t,claude=>[assistantRecord(claude,'guarded-history','GUARDED-HISTORY')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 const engine=launch(t,{...f,daemonUrl:f.url,slowHub:true});
 const opened=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'initial bind');
 await delay(200);
 const attemptId=randomUUID(),requestRef='req-'+randomUUID();
 const row={version:1,channel:'mcp',attemptId,sessionId:f.sid,agentId:f.agentId,runId:binding.runId,epoch:binding.epoch,generation:'open:1',requestRef,httpMethod:'POST',rpcMethod:'initialize',ownerPid:process.pid,phase:'unknown',startedAt:new Date().toISOString()};
 put(path.join(f.root,'native-send-receipts',f.sid,attemptId+'.json'),row);
 const files=[path.join(f.root,'runs',binding.runId+'.json'),path.join(f.root,binding.terminalId+'.json')];
 const before=files.map(file=>fs.readFileSync(file));
 const notice=path.join(f.root,'notifications',binding.runId,randomUUID()+'.json');put(notice,{id:randomUUID(),terminalId:binding.terminalId,runId:binding.runId,sessionId:f.claudeUuid});
 const loaded=await engine.request('session/load',{sessionId:f.sid,cwd:f.root,mcpServers:directServers(f.url,f.agentId)});assert.ok(loaded.result,JSON.stringify(loaded.error));
 assert.equal(fs.existsSync(notice),true);
 const guarded=await engine.request('session/set_mode',{sessionId:f.sid,modeId:'different-mode'});
 assert.ok(guarded.error,'MCP pending receipt must activate the guarded history branch');
 assert.match(JSON.stringify(guarded.error),/NATIVE_RUN_SEND_UNRESOLVED/);
 assert.equal(engine.messages.filter(m=>textOf(m)==='GUARDED-HISTORY').length,1);
 assert.deepEqual(files.map(file=>fs.readFileSync(file)),before);
 assert.equal(fs.existsSync(path.join(f.root,'local-command-output')),false);
 fs.appendFileSync(f.transcriptPath,JSON.stringify(assistantRecord(f.claudeUuid,'guarded-later','GUARDED-LATER'))+'\n');
 await waitFor(()=>engine.messages.some(m=>textOf(m)==='GUARDED-LATER'),'active run remains attached',12000);
});
