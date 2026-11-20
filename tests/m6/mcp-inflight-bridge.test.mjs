import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {recordMcpObservation} from '../../stage/terminal-chat/native-mcp-observation.mjs';
import {createNativeMcpPrivateStore} from '../../stage/terminal-chat/native-mcp-private-config.mjs';

const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(fn,ms=8000){const end=Date.now()+ms;while(Date.now()<end){const value=await fn();if(value)return value;await pause(25);}throw Error('inflight bridge wait timed out');}
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.'+randomUUID()+'.tmp';fs.writeFileSync(temp,JSON.stringify(value));fs.renameSync(temp,file);};

function fixture(){
 const dir=path.resolve('artifacts/m6/inflight-bridge-'+randomUUID()),sid='terminal-inflight',agentId='fixture-agent',sessionId=randomUUID(),transcript=path.join(dir,'transcript.jsonl');
 fs.mkdirSync(dir,{recursive:true});
 fs.writeFileSync(transcript,JSON.stringify({type:'assistant',uuid:'before-uuid',sessionId,timestamp:new Date().toISOString(),message:{role:'assistant',id:'message-before',content:[{type:'text',text:'BEFORE canonical'}]}})+'\n');
 const b={v:1,acpSessionId:sid,agentId,cwd:dir,workspaceId:'project',terminalWorkspaceId:'background',terminalId:'hidden',runId:'hidden-run',state:'running',claudeSessionId:sessionId,transcriptPath:transcript,effectiveOptions:defaults(),pendingOptions:defaults(),epoch:1};
 const reg={v:1,managedSessionId:sid,managedAgentId:agentId,terminalId:'hidden',runId:'hidden-run',sessionId,cwd:dir,workspaceId:'background',startId:'start-hidden',transcriptPath:transcript,sessions:[{sessionId,transcriptPath:transcript}]};
 put(path.join(dir,'managed',sid+'.json'),b);put(path.join(dir,'intents',sid+'.json'),{acpSessionId:sid,agentId,pendingOptions:defaults()});
 put(path.join(dir,'hidden.json'),reg);put(path.join(dir,'runs/hidden-run.json'),reg);
 put(path.join(dir,'runtime.json'),{managedEnabled:true,hiddenTerminal:true,url:'ws://127.0.0.1:9/ws',registry:dir,claudePath:process.execPath});
 put(path.join(dir,'coordinator.lock'),{pid:process.pid,token:randomUUID(),startedAt:new Date().toISOString()});
 put(path.join(dir,'agent.json'),{id:agentId,provider:'terminal-claude',title:'Inflight fixture',cwd:dir,workspaceId:'project',status:'idle',persistence:{sessionId:sid}});
 put(path.join(dir,'frame.json'),{lines:['─'.repeat(60),'❯ ','─'.repeat(60),'']});put(path.join(dir,'config.json'),{});put(path.join(dir,'timeline.json'),[]);
 const dist=path.join(dir,'sdk');fs.mkdirSync(dist);fs.writeFileSync(path.join(dist,'package.json'),'{"type":"module"}');
 fs.writeFileSync(path.join(dist,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(path.join(dist,'daemon-client.js'),`import fs from 'node:fs';const d=process.env.M6_INFLIGHT_FIXTURE,read=n=>JSON.parse(fs.readFileSync(d+'/'+n,'utf8'));export class DaemonClient{constructor(options){this.clientId=options.clientId;}async connect(){}getLastServerInfoMessage(){return {version:'0.16.0-beta.2'};}async fetchAgent(){return this.clientId==='managed-start-check'?{}:{agent:read('agent.json')};}async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}async listTerminals(){return {terminals:[{id:'hidden',workspaceId:'background'},{id:'visible',workspaceId:'project'}]};}async captureTerminal(){return read('frame.json');}sendTerminalInput(id,{data}){fs.appendFileSync(d+'/writes.ndjson',JSON.stringify({id,data,at:Date.now()})+'\\n');if(data.startsWith('\\x1b[200~'))this.body=data.slice(6,-6);if(data==='\\r'&&this.body){fs.appendFileSync(d+'/transcript.jsonl',JSON.stringify({type:'user',uuid:'receipt-'+Date.now(),sessionId:read('managed/terminal-inflight.json').claudeSessionId,message:{role:'user',content:this.body}})+'\\n');this.body='';}}async close(){}async updateAgent(){}async respondToPermissionAndWait(){}}`);
 return {dir,sid,agentId,sessionId,transcript,b,dist};
}
const mcpRow=f=>({version:1,channel:'mcp',attemptId:randomUUID(),sessionId:f.sid,agentId:f.agentId,runId:'hidden-run',epoch:1,generation:'open:1',requestRef:'req-'+randomUUID(),httpMethod:'POST',rpcMethod:'initialize',ownerPid:process.pid,phase:'in-flight',startedAt:new Date().toISOString()});
function receiptFile(f,row){return path.join(f.dir,'native-send-receipts',f.sid,row.attemptId+'.json');}

function launch(t,f){
 const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|M6_INFLIGHT_)/.test(key))),NODE_OPTIONS:'',M6_INFLIGHT_FIXTURE:f.dir,TERMINAL_CHAT_SDK_DIST:f.dist,TERMINAL_CHAT_RUNTIME:path.join(f.dir,'runtime.json'),TERMINAL_CHAT_REGISTRY:f.dir,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:9/ws',TERMINAL_CHAT_LOG_DIR:f.dir,PASEO_AGENT_ID:f.agentId,TERMINAL_CHAT_PASEO_CONFIG:path.join(f.dir,'config.json'),TERMINAL_CHAT_NO_WATCH:'1'}});
 const messages=[],writes=()=>fs.existsSync(path.join(f.dir,'writes.ndjson'))?fs.readFileSync(path.join(f.dir,'writes.ndjson'),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 let buffer='',stderr='';child.stdout.on('data',chunk=>{buffer+=chunk;let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);if(line)messages.push(JSON.parse(line));}});child.stderr.on('data',chunk=>stderr+=chunk);
 t.after(async()=>{child.stdin.end();await waitFor(()=>child.exitCode!==null,10000);if(child.exitCode!==0)throw Error(stderr||'bridge child failed');});
 const send=message=>child.stdin.write(JSON.stringify(message)+'\n');
 const request=async(id,method,params={})=>{send({jsonrpc:'2.0',id,method,params});return waitFor(()=>messages.find(message=>message.id===id));};
 return {messages,writes,send,request};
}
const timeoutRow=f=>({...mcpRow(f),requestRef:randomUUID(),rpcMethod:'tools/call',phase:'unknown',errorCode:'MCP_UPSTREAM_TIMEOUT'});
for(const state of ['in flight','timed out'])test('a prompt is accepted after access renewal with MCP '+state,async t=>{
 const f=fixture(),row=state==='timed out'?timeoutRow(f):mcpRow(f);
 const runtimeFile=path.join(f.dir,'runtime.json'),runtime=JSON.parse(fs.readFileSync(runtimeFile,'utf8'));
 runtime.nativeMcpPrivateRoot=path.join(f.dir,'private');put(runtimeFile,runtime);
 const store=await createNativeMcpPrivateStore({directory:f.dir,privateRoot:runtime.nativeMcpPrivateRoot});
 const runConfig=await store.createRunConfig({owner:{agentId:f.agentId,sessionId:f.sid,runId:f.b.runId,epoch:f.b.epoch,generation:randomUUID()},serverName:'paseo',localUrl:'http://127.0.0.1:9/native-mcp/abc12345',existingServerNames:[]});
 f.b.nativeMcpLaunchContext={version:1,runConfig,openGeneration:row.generation};
 put(path.join(f.dir,'managed',f.sid+'.json'),f.b);
 for(const rpcMethod of ['initialize','tools/list']){
  const handshake={...mcpRow(f),requestRef:randomUUID(),rpcMethod,phase:'complete',result:'mcp-complete',evidence:{kind:'rpc-result',httpStatus:200,rpcId:1,responseBytes:2}};
  put(receiptFile(f,handshake),handshake);
  recordMcpObservation(f.dir,{...handshake,handshake:true});
 }
 const {messages,writes,send,request}=launch(t,f);
 await request(1,'initialize');await request(2,'session/load',{sessionId:f.sid,cwd:f.dir});
 await waitFor(()=>messages.some(message=>message.params?.update?.content?.text==='BEFORE canonical'));
 await waitFor(()=>messages.some(message=>message.params?.update?.sessionUpdate==='config_option_update'));
 put(receiptFile(f,row),row);
 const modeMethod=state==='timed out'?'session/set_mode':'session/set_config_option';
 const refused=await request(4,modeMethod,{sessionId:f.sid,modeId:'acceptEdits',configId:'mode',value:'acceptEdits'});
 assert.equal(refused.error?.data?.code,'NATIVE_RUN_SEND_UNRESOLVED');
 const updates=messages.map(message=>message.params?.update);
 assert.equal(updates.filter(update=>/工具调用结果未确认.*当前仍是/.test(update?.content?.text??'')).length,1);
 assert(updates.some(update=>update?.sessionUpdate==='current_mode_update'&&update.currentModeId==='default'));
 await pause(10400);
 send({jsonrpc:'2.0',id:5,method:'session/prompt',params:{sessionId:f.sid,prompt:[{type:'text',text:'DURING INFLIGHT'}]}});
 await waitFor(()=>writes().some(entry=>String(entry.data).includes('DURING INFLIGHT'))||messages.some(message=>message.id===5),8000);
 await pause(1000);
 const logFile=fs.readdirSync(f.dir).find(name=>/^terminal-chat-bridge-.*\.ndjson$/.test(name));
 assert.ok(logFile,'bridge log must exist');
 const rows=fs.readFileSync(path.join(f.dir,logFile),'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
 assert.equal(rows.filter(entry=>entry.event==='managed-poll-error').length,0,'normal in-flight MCP polling must not log an error every 250 ms');
 assert.equal(messages.find(message=>message.id===5)?.error,undefined,'prompt must not be rejected');
 assert.ok(writes().some(entry=>String(entry.data).includes('DURING INFLIGHT')),'prompt must be delivered');
 assert.equal(nativeRowPhase(f,row),row.phase);
});

function nativeRowPhase(f,row){return JSON.parse(fs.readFileSync(receiptFile(f,row),'utf8')).phase;}

test('history load replays one durable MCP timeout notice without activating a run',async t=>{
 const f=fixture(),row=timeoutRow(f);
 put(receiptFile(f,row),row);
 recordMcpObservation(f.dir,{...row,toolName:'list_agents'});
 const intent=path.join(f.dir,'intents',f.sid+'.json'),before=fs.readFileSync(intent);
 const {messages,writes,request}=launch(t,f);
 await request(1,'initialize');
 const loaded=await request(2,'session/load',{sessionId:f.sid,cwd:f.dir});
 assert.ok(loaded.result,JSON.stringify(loaded.error));
 assert(loaded.result.configOptions.some(option=>option.category==='model'),'ACP must see the persisted model in read-only load');
 assert.ok(messages.some(message=>message.params?.update?.content?.text==='BEFORE canonical'));
 const warnings=messages.map(message=>message.params?.update).filter(update=>update?.messageId==='paseo-mcp-timeout-'+row.attemptId);
 assert.equal(warnings.length,1);
 assert.match(warnings[0].content.text,/list_agents.+已超过等待上限.+联系维护/);
 assert(warnings[0].content.text.includes(row.startedAt));
 const configured=await request(3,'session/set_config_option',{sessionId:f.sid,configId:'model',value:f.b.pendingOptions.model});
 assert.ok(configured.result,JSON.stringify(configured.error));
 const changed=await request(4,'session/set_mode',{sessionId:f.sid,modeId:'acceptEdits'});
 assert.equal(changed.error?.data?.code,'NATIVE_RUN_SEND_UNRESOLVED');
 assert.deepEqual(fs.readFileSync(intent),before);
 assert.equal(writes().length,0);
 assert.equal(nativeRowPhase(f,row),'unknown');
});

test('guarded history errors present Chinese text and retain the original diagnostic code',async t=>{
 const f=fixture(),row={...mcpRow(f),channel:undefined,phase:'unknown'};
 put(receiptFile(f,row),row);
 const {request}=launch(t,f);
 await request(1,'initialize');
 const loaded=await request(2,'session/load',{sessionId:f.sid,cwd:f.dir});
 assert.match(loaded.error?.message??'',/未确认/);
 assert.equal(loaded.error.data.code,'NATIVE_RUN_SEND_UNRESOLVED');
});

for(const corrupt of [false,true])test('same hidden identity replayed in two ACP connections is idempotent'+(corrupt?' with corrupt projection':''),async t=>{
 const f=fixture(),row=timeoutRow(f);
 if(corrupt)fs.writeFileSync(path.join(f.dir,'bindings.json'),'{');
 put(receiptFile(f,row),row);
 recordMcpObservation(f.dir,{...row,toolName:'list_agents'});
 const original=()=>['intents/'+f.sid+'.json','managed/'+f.sid+'.json','runs/hidden-run.json','transcript.jsonl'].map(name=>fs.readFileSync(path.join(f.dir,name)));
 const before=original();
 async function replay(){
  const after=[],{request,messages,writes}=launch({after:fn=>after.push(fn)},f);
  try{
   await request(1,'initialize');
   const opened=await request(2,'session/load',{sessionId:f.sid,cwd:f.dir});
   assert.ok(opened.result);
   const notices=messages.map(m=>m.params?.update).filter(u=>u?.messageId==='paseo-mcp-timeout-'+row.attemptId);
   assert.equal(notices.length,1);assert.equal(writes().length,0);assert.deepEqual(original(),before);
   return {options:opened.result.configOptions,notice:notices[0].content,canonical:messages.filter(m=>m.params?.update?.content?.text==='BEFORE canonical').length};
  }finally{for(const fn of after)await fn();}
 }
 const first=await replay();assert.equal(first.canonical,1);assert.deepEqual(await replay(),first);
});
