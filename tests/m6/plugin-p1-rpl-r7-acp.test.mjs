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
import {directFlag,directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';

const stage=path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const bridgePath=path.join(stage,'bridge.mjs');
const roots=[];
test.after(()=>{for(const root of roots)fs.rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100});});
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));fs.renameSync(temp,file);};
const waitFor=async(fn,label,ms=15000)=>{const end=Date.now()+ms;for(;;){const value=await fn();if(value)return value;if(Date.now()>=end)throw Error('timed out: '+label);await delay(20);}};
let stamp=Date.now();
const at=()=>new Date(stamp+=1000).toISOString();
const assistantRecord=(sessionId,uuid,text)=>({type:'assistant',uuid,sessionId,timestamp:at(),message:{role:'assistant',id:'msg-'+uuid,content:[{type:'text',text}]}});

function base(){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-r7-'));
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
  async listTerminals(){try{return JSON.parse(fs.readFileSync(${JSON.stringify(path.join(root,'terminals.json'))},'utf8'));}catch{return {terminals:[]};}}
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

test('R7-2 stdin EOF settles the held RPC and preserves the queued entry and card through load',{timeout:90000},async t=>{
 const first=await managed(t);
 const binding=JSON.parse(fs.readFileSync(first.run.file,'utf8'));
 put(path.join(first.root,'terminals.json'),{terminals:[{id:binding.terminalId,workspaceId:'background'}]});
 const engine=launch(t,{...first,daemonUrl:first.url});
 assert.ok((await engine.request('initialize',{})).result);
 const opened=await engine.request('session/load',{sessionId:first.sid,cwd:first.root,mcpServers:directServers(first.url,first.agentId)});
 assert.ok(opened.result,JSON.stringify(opened.error));
 await waitFor(()=>engine.messages.some(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===binding.runId),'bind');
 const before=engine.messages.length;
 const id=engine.send('session/prompt',{sessionId:first.sid,prompt:[{type:'text',text:'R7 recovered card'}]});
 await waitFor(()=>engine.messages.slice(before).some(m=>m.params?.update?.sessionUpdate==='tool_call_update'&&String(m.params.update.toolCallId).startsWith('delivery-')),'prompt handed to the terminal Activity');
 const handedOff={reply:engine.reply(id)??null,exitCode:engine.child.exitCode};
 const atEof=engine.messages.length;
 engine.child.stdin.end();
 const [code]=await Promise.race([engine.closed,delay(30000).then(()=>['timeout'])]);
 const answers=engine.messages.filter(m=>m.id===id&&m.method===undefined);
 const afterEof=engine.messages.slice(atEof).map(m=>m.method===undefined?{id:m.id,result:m.result,error:m.error}:{update:m.params?.update?.sessionUpdate,title:m.params?.update?.title,status:m.params?.update?.status,toolCallId:m.params?.update?.toolCallId});
 const state=JSON.parse(fs.readFileSync(path.join(first.root,'delivery',binding.runId+'.json'),'utf8'));
 const durable=state.entries.map(e=>({state:e.state,cardClosed:e.cardClosed===true,reason:e.reason,title:e.cardSnapshot?.title,status:e.cardSnapshot?.status}));
 console.log(JSON.stringify({handedOff,code,answers,afterEof,durable}));
 assert.deepEqual(handedOff,{reply:null,exitCode:null},'the prompt must still be held by the Activity at EOF');
 assert.notEqual(code,'timeout');
 assert.deepEqual(answers,[{jsonrpc:'2.0',id,result:{stopReason:'cancelled'}}]);
 assert.deepEqual(afterEof[0],{id,result:{stopReason:'cancelled'},error:undefined},'the reply must be written before the close sequence emits anything');
 assert.equal(fs.existsSync(path.join(first.root,'terminal-writes',binding.terminalId+'.archive')),false);
 assert.equal(durable.length,1);
 assert.equal(durable[0].state,'queued');
 assert.equal(durable[0].cardClosed,false);
 assert.equal(durable[0].status,'in_progress');
 const restarted=launch(t,{...first,daemonUrl:first.url});
 assert.ok((await restarted.request('initialize',{})).result);
 const loaded=await restarted.request('session/load',{sessionId:first.sid,cwd:first.root,mcpServers:directServers(first.url,first.agentId)});
 assert.ok(loaded.result,JSON.stringify(loaded.error));
 await waitFor(()=>restarted.messages.some(m=>m.params?.update?.toolCallId==='delivery-'+state.entries[0].id),'recovered delivery card');
});
