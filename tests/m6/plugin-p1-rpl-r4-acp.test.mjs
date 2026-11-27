import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import vm from 'node:vm';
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
 const request=async(method,params={})=>{const id=++sequence;send({id,method,params});return waitFor(()=>messages.find(message=>message.id===id),method,25000);};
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

const assistantRecord=(sessionId,uuid,text)=>({type:'assistant',uuid,sessionId,timestamp:at(),message:{role:'assistant',id:'msg-'+uuid,content:[{type:'text',text}]}});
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

for(const repeatA of [false,true]){
 test(repeatA?'A repeated load must not block B behind A stalled bind':'control: B can load while A bind is stalled without an earlier repeated A load',{timeout:45000},async t=>{
  const first=await managed(t,claude=>[assistantRecord(claude,'a-first','A-HISTORY')]);
  const b=await stoppedSession(first);
  const entered=path.join(first.root,'a-bind-entered');
  const release=path.join(first.root,'a-bind-release');
  const returned=path.join(first.root,'a-bind-returned');
  const sdk=path.join(first.dist,'daemon-client.js');
  const original=fs.readFileSync(sdk,'utf8');
  const body=[
   'if(!fs.existsSync('+JSON.stringify(entered)+')){',
   ' fs.writeFileSync('+JSON.stringify(entered)+',"");',
   ' for(let i=0;i<1600&&!fs.existsSync('+JSON.stringify(release)+');i++) await new Promise(resolve=>setTimeout(resolve,20));',
   ' fs.writeFileSync('+JSON.stringify(returned)+',"");',
   '}',
   'return {terminals:[]};'
  ].join('\n');
  assert.ok(original.includes('return {terminals:[]};'));
  fs.writeFileSync(sdk,"import fs from 'node:fs';\n"+original.replace('return {terminals:[]};',body));
  t.after(()=>fs.writeFileSync(release,''));
  const engine=launch(t,{...first,daemonUrl:first.url,formal:true});
  const mcpServers=directServers(first.url,first.agentId),cwd=first.root;
  const firstReply=await openSession(engine,first.sid,cwd,mcpServers);
  assert.ok(firstReply.result,JSON.stringify(firstReply.error));
  await waitFor(()=>fs.existsSync(entered),'A formal bind entered listTerminals');
  let resultA,resultB;
  const a=repeatA?engine.request('session/load',{sessionId:first.sid,cwd,mcpServers}).then(value=>{resultA=value;}):Promise.resolve();
  const switching=engine.request('session/load',{sessionId:b.sid,cwd,mcpServers}).then(value=>{resultB=value;});
  const started=Date.now();
  let deadline;
  try{await Promise.race([switching,new Promise(resolve=>{deadline=setTimeout(resolve,10000);})]);}
  finally{clearTimeout(deadline);}
  const bHistory=()=>engine.messages.some(m=>m.params?.sessionId===b.sid&&textOf(m)==='B-STOPPED-HISTORY');
  const held={sameSidReply:!!resultA?.result,bReply:!!resultB?.result,bHistory:bHistory(),sdkReturned:fs.existsSync(returned),elapsed:Date.now()-started};
  fs.writeFileSync(release,'');
  await Promise.all([a,switching]);
  await waitFor(()=>fs.existsSync(returned),'A sdk eventually returned');
  console.log(JSON.stringify({repeatA,whileHeld:held,afterRelease:{a:!!resultA?.result,b:!!resultB?.result,bHistory:bHistory()}}));
  assert.ok(resultB?.result,JSON.stringify(resultB?.error));
  if(repeatA)assert.ok(resultA?.result,JSON.stringify(resultA?.error));
  assert.equal(held.sdkReturned,false);
  if(repeatA)assert.equal(held.sameSidReply,true,'A reload must reply while its bind is held');
  assert.ok(held.elapsed<=10000,'both replies and history must arrive within 10 seconds');
  assert.equal(held.bHistory,true,'B history must arrive while old A work is held');
  assert.equal(held.bReply,true,'B response must arrive while old A work is held');
 });
}

test('ACP dispatcher releases host waits and starts another session without waiting for the old request lane',async()=>{
 const source=fs.readFileSync(bridgePath,'utf8');
 const from=source.indexOf('function dispatchSessionRequest('),to=source.indexOf('async function handleSessionRequest(',from);
 assert.ok(from>=0&&to>from);
 const held=Promise.withResolvers(),entered=Promise.withResolvers(),events=[];
 const a={requests:{pending:null,unanswered:new Set()}},b={requests:{pending:null,unanswered:new Set()}};
 const dispatch=vm.runInNewContext(source.slice(from,to)+'\ndispatchSessionRequest',{
  promptRun:value=>value,
  async handleSessionRequest(ctx,message,_p,_epoch,allowHostWait){
   events.push(message.id);
   if(message.id==='A'){
    allowHostWait();
    entered.resolve();
    await held.promise;
   }
  },
  exitOnError(error){throw error;}
 });
 const first=dispatch(a,{id:'A'},{},0);
 await entered.promise;
 await first;
 assert.equal(dispatch(a,{id:'A2'},{},0),undefined);
 await dispatch(b,{id:'B'},{},0);
 assert.deepEqual(events,['A','B']);
 held.resolve();
 await a.requests.pending;
 assert.deepEqual(events,['A','B','A2']);
});
