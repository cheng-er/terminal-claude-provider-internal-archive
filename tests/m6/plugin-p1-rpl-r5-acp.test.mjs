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
import {withNativeRunLease} from '../../stage/terminal-chat/native-run-guard.mjs';

const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const bridgePath=path.join(stage,'bridge.mjs');
const roots=[];
test.after(()=>{for(const root of roots)fs.rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));fs.renameSync(temp,file);};
const waitFor=async(fn,label,ms=15000)=>{const end=Date.now()+ms;for(;;){const value=await fn();if(value)return value;if(Date.now()>=end)throw Error('timed out: '+label);await delay(20);}};
const textOf=message=>message.params?.update?.content?.text;
const staleError={code:-32603,message:'STALE_SESSION',data:{code:'STALE_SESSION'}};
let stamp=Date.now();
const at=()=>new Date(stamp+=1000).toISOString();
const assistantRecord=(sessionId,uuid,text)=>({type:'assistant',uuid,sessionId,timestamp:at(),message:{role:'assistant',id:'msg-'+uuid,content:[{type:'text',text}]}});

function base(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-r5-'));
 roots.push(root);
 const dist=path.join(root,'sdk');
 const entered=path.join(root,'host-check-entered'),release=path.join(root,'host-check-release');
 fs.mkdirSync(dist);
 fs.writeFileSync(path.join(dist,'package.json'),'{"type":"module"}');
 fs.writeFileSync(path.join(dist,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(path.join(dist,'daemon-client.js'),`import fs from 'node:fs';
export class DaemonClient{
  constructor(options){this.clientId=options?.clientId;}
  async connect(){}
  async close(){
   if(!String(this.clientId).startsWith('terminal-chat-ready-')||!fs.existsSync(${JSON.stringify(path.join(root,'host-check-hold'))}))return;
   fs.writeFileSync(${JSON.stringify(entered)},'');
   for(let i=0;i<2000&&!fs.existsSync(${JSON.stringify(release)});i++)await new Promise(resolve=>setTimeout(resolve,20));
  }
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
 return {root,dist,runtimeFile:path.join(root,'runtime.json'),hostCheck:{hold:path.join(root,'host-check-hold'),entered,release}};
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
 const closed=once(child,'close');
 t.after(async()=>{try{child.stdin.end();}catch{}const timer=setTimeout(()=>child.kill(),5000);try{await closed;}catch{}finally{clearTimeout(timer);}});
 const send=(method,params={})=>{const id=++sequence;child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');return id;};
 const reply=id=>messages.find(message=>message.id===id&&message.method===undefined);
 const answer=(id,ms=25000)=>waitFor(()=>reply(id),'reply '+id,ms);
 const request=(method,params)=>answer(send(method,params));
 return {child,messages,closed,stderr:()=>stderr,send,reply,answer,request};
}

async function managed(t){
 const fixture=base();
 const {root,runtimeFile}=fixture;
 const sid='terminal-'+randomUUID(),agentId=randomUUID();
 const run=await projectRun(root,{hiddenTerminal:true,sid,agentId});
 fs.writeFileSync(run.event.transcript_path,JSON.stringify(assistantRecord(run.event.session_id,'first-history','FIRST-HISTORY'))+'\n');
 put(runtimeFile,{...run.runtime,registry:root});
 put(path.join(root,'coordinator.lock'),{...directProcessIdentity(process.pid),token:randomUUID(),directMcpReady:true});
 return {...fixture,sid,agentId,run,url:run.runtime.url};
}

async function stoppedSession(first,label,history){
 const sid='terminal-'+randomUUID(),claude=randomUUID(),terminal='pty-'+randomUUID(),run=randomUUID();
 const transcript=path.join(first.root,'transcript-'+label+'.jsonl');
 fs.writeFileSync(transcript,JSON.stringify(assistantRecord(claude,label+'-history',history))+'\n');
 const upstream='http://127.0.0.1:1/mcp/agents?callerAgentId='+first.agentId;
 const directMcp=prepareDirectOpen(first.run.runtime.nativeMcpPrivateRoot,sid,{url:upstream,headers:{}});
 put(path.join(first.root,'intents',sid+'.json'),{agentId:first.agentId,acpSessionId:sid,pendingOptions:defaults(),activateRequest:randomUUID(),directMcp});
 put(path.join(first.root,'managed',sid+'.json'),{v:1,agentId:first.agentId,acpSessionId:sid,runId:run,terminalId:terminal,state:'stopped',epoch:1,
  workspaceId:'project',terminalWorkspaceId:'background',pendingOptions:defaults(),effectiveOptions:defaults(),claudeSessionId:claude,
  transcriptPath:transcript,startedAt:new Date().toISOString(),directMcp});
 await writeRegistration(first.root,{v:1,terminalId:terminal,runId:run,managedAgentId:first.agentId,managedSessionId:sid,workspaceId:'background',
  sessionId:claude,transcriptPath:transcript,cwd:first.root,event:'SessionStart',source:'resume',startId:'start-'+run,generation:1,
  updatedAt:new Date().toISOString(),ended:false,sessions:[{sessionId:claude,transcriptPath:transcript}]});
 return {sid,run,terminal,history};
}

async function switchWhileAHeld(engine,first,a,b,startA,releaseA){
 const cwd=first.root,servers=directServers(first.url,first.agentId);
 assert.ok((await engine.request('initialize',{})).result);
 const aId=await startA(cwd,servers);
 const started=Date.now();
 const bId=engine.send('session/load',{sessionId:b.sid,cwd,mcpServers:servers});
 const bReply=await Promise.race([engine.answer(bId),delay(3000).then(()=>null)]);
 const historyOf=(sid,text)=>engine.messages.filter(m=>m.params?.sessionId===sid&&textOf(m)===text).length;
 const whileHeld={elapsed:Date.now()-started,bReply:bReply?.result?true:bReply?.error??null,bHistory:historyOf(b.sid,b.history),aReply:engine.reply(aId)??null};
 const afterSwitch=engine.messages.length;
 await releaseA();
 const aReply=await engine.answer(aId,20000);
 await delay(300);
 const late=engine.messages.slice(afterSwitch);
 const result={whileHeld,aReply,bHistoryAfter:historyOf(b.sid,b.history),lateForA:late.filter(m=>m.params?.sessionId===a.sid),lateForB:late.filter(m=>m.params?.sessionId===b.sid&&textOf(m)!==undefined)};
 console.log(JSON.stringify(result));
 assert.equal(whileHeld.aReply,null,'A must still be held when B is answered');
 assert.equal(whileHeld.bReply,true,'B load must be answered within 3 seconds while A is held');
 assert.equal(whileHeld.bHistory,1,'B history must reach ACP while A is held');
 assert.deepEqual(aReply,{jsonrpc:'2.0',id:aId,error:staleError});
 assert.equal(result.bHistoryAfter,1);
 assert.deepEqual(result.lateForA,[]);
 assert.deepEqual(result.lateForB,[]);
 assert.equal(engine.messages.filter(m=>m.id===bId).length,1);
}

test('R5-1 B load is answered while A waits for its previous direct terminal to exit',{timeout:90000},async t=>{
 const first=await managed(t);
 const a=await stoppedSession(first,'a','A-STOPPED-HISTORY');
 const b=await stoppedSession(first,'b','B-STOPPED-HISTORY');
 const engine=launch(t,{...first,daemonUrl:first.url});
 const archive=path.join(first.root,'terminal-writes',a.terminal+'.archive');
 await switchWhileAHeld(engine,first,a,b,async(cwd,servers)=>{
  const rotated=servers.map(server=>({...server,headers:[{name:'x-rotation',value:randomUUID()}]}));
  const id=engine.send('session/load',{sessionId:a.sid,cwd,mcpServers:rotated});
  await waitFor(()=>fs.existsSync(archive),'A asked its previous direct terminal to stop');
  return id;
 },async()=>put(path.join(first.root,'launch',a.run+'.exit.json'),{runId:a.run,agentId:first.agentId,neverStarted:true,exitedAt:new Date().toISOString()}));
});

test('R5-2 B load is answered while A waits for its recovery lease',{timeout:90000},async t=>{
 const first=await managed(t);
 const a=await stoppedSession(first,'a','A-STOPPED-HISTORY');
 const b=await stoppedSession(first,'b','B-STOPPED-HISTORY');
 const held=Promise.withResolvers(),release=Promise.withResolvers();
 const lease=withNativeRunLease({directory:first.root,sessionId:a.sid},async()=>{held.resolve();await release.promise;});
 t.after(()=>release.resolve());
 await held.promise;
 const engine=launch(t,{...first,daemonUrl:first.url});
 await switchWhileAHeld(engine,first,a,b,async(cwd,servers)=>{
  const id=engine.send('session/load',{sessionId:a.sid,cwd,mcpServers:servers});
  await delay(500);
  return id;
 },async()=>{release.resolve();await lease;});
});

test('R5-4 stdin EOF keeps the process until a load that released the queue for the host check has written its reply',{timeout:90000},async t=>{
 const first=await managed(t);
 const a=await stoppedSession(first,'a','A-STOPPED-HISTORY');
 fs.rmSync(path.join(first.root,'coordinator.lock'));
 fs.writeFileSync(first.hostCheck.hold,'');
 const engine=launch(t,{...first,daemonUrl:first.url});
 assert.ok((await engine.request('initialize',{})).result);
 const aId=engine.send('session/load',{sessionId:a.sid,cwd:first.root,mcpServers:directServers(first.url,first.agentId)});
 await waitFor(()=>fs.existsSync(first.hostCheck.entered),'A entered the host check');
 engine.child.stdin.end();
 await delay(1000);
 const beforeRelease={exitCode:engine.child.exitCode,signal:engine.child.signalCode,aReply:engine.reply(aId)??null};
 fs.writeFileSync(first.hostCheck.release,'');
 const [code]=await Promise.race([engine.closed,delay(30000).then(()=>['timeout'])]);
 const aReply=engine.reply(aId)??null;
 console.log(JSON.stringify({beforeRelease,code,aReply}));
 assert.deepEqual(beforeRelease,{exitCode:null,signal:null,aReply:null});
 assert.equal(code,0);
 assert.equal(aReply?.error?.data?.code,'DIRECT_MCP_COORDINATOR_NOT_READY',JSON.stringify(aReply));
});
