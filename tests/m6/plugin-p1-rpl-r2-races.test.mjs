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

test('review: session/new must retire old activity before assigning fresh sid',{timeout:45000},async t=>{
 const first=await managed(t,claude=>[userRecord(claude,'a-pending','A-PENDING')]);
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
 const request=engine.request('session/new',{cwd:first.root,mcpServers:directServers(first.url,first.agentId)});
 const switched=await Promise.race([request,delay(10000).then(()=>null)]);
 assert.equal(fs.existsSync(release),false,'A capture must remain blocked until B answers');
 assert.ok(switched?.result?.sessionId,JSON.stringify(switched?.error));
 fs.writeFileSync(release,'');
 const b={sid:switched.result.sessionId};
 assert.notEqual(b.sid,first.sid);
 await waitFor(()=>fs.existsSync(returned),'old activity capture returned');
 await delay(400);
 const leaked=engine.messages.filter(m=>m.params?.sessionId===b.sid&&updateOf(m)?.toolCallId==='recovered-a-pending');
 console.log('review-event old activity tagged as B',JSON.stringify(leaked));
 assert.deepEqual(leaked,[]);
});

test('review: repeated load after loss of legacy registration with no sessions array must not duplicate same-file history',{timeout:45000},async t=>{
 const f=await managed(t,claude=>[assistantRecord(claude,'same-file','SAME-FILE-HISTORY')]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 seedDelivery(f);
 const registration=path.join(f.root,'runs',binding.runId+'.json');
 const oldRecord=JSON.parse(fs.readFileSync(registration,'utf8'));
 delete oldRecord.sessions;
 const original=JSON.stringify(oldRecord);
 fs.writeFileSync(registration,original);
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

test('review R3 cold protected load keeps local choices and delivery read-only',{timeout:45000},async t=>{
 const f=await managed(t,sid=>[
  {type:'system',subtype:'local_command',uuid:'guarded-command',sessionId:sid,timestamp:at(),content:'<command-name>/context</command-name>'},
  {type:'user',uuid:'guarded-local-output',sessionId:sid,timestamp:at(),isMeta:true,message:{role:'user',content:'## GUARDED-LOCAL-OUTPUT'}}
 ]);
 const binding=JSON.parse(fs.readFileSync(f.run.file,'utf8'));
 put(f.run.file,{...binding,state:'stopped'});
 seedDelivery(f);
 const attemptId=randomUUID();
 const receipt={version:1,channel:'mcp',attemptId,sessionId:f.sid,agentId:f.agentId,runId:binding.runId,epoch:binding.epoch,
  generation:'open:1',requestRef:'req-'+randomUUID(),httpMethod:'POST',rpcMethod:'initialize',ownerPid:process.pid,phase:'unknown',startedAt:new Date().toISOString()};
 put(path.join(f.root,'native-send-receipts',f.sid,attemptId+'.json'),receipt);
 const notice=path.join(f.root,'notifications',binding.runId,randomUUID()+'.json');
 put(notice,{id:randomUUID(),terminalId:binding.terminalId,runId:binding.runId,sessionId:f.claudeUuid});
 const files=[path.join(f.root,'runs',binding.runId+'.json'),path.join(f.root,binding.terminalId+'.json'),
  path.join(f.root,'delivery',binding.runId+'.json'),notice];
 const before=files.map(file=>fs.readFileSync(file));
 const engine=launch(t,{...f,daemonUrl:f.url});
 const loaded=await openSession(engine,f.sid,f.root,directServers(f.url,f.agentId));
 assert.ok(loaded.result,JSON.stringify(loaded.error));
 const prior=engine.messages.slice(0,engine.messages.indexOf(loaded));
 assert.ok(prior.some(m=>textOf(m)?.includes('GUARDED-LOCAL-OUTPUT')));
 assert.equal(prior.filter(m=>updateOf(m)?.toolCallId==='delivery-entry-1').length,1);
 const guarded=await engine.request('session/set_mode',{sessionId:f.sid,modeId:'different-mode'});
 assert.match(JSON.stringify(guarded.error??{}),/NATIVE_RUN_SEND_UNRESOLVED/);
 assert.equal(fs.existsSync(path.join(f.root,'local-command-output')),false);
 assert.deepEqual(files.map(file=>fs.readFileSync(file)),before);
});
