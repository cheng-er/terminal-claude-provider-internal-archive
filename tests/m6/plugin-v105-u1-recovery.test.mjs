import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import fs, {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import fsp from 'node:fs/promises';
import {createServer} from 'node:http';
import {createRequire, registerHooks} from 'node:module';
import os, {tmpdir} from 'node:os';
import path, {join} from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {directFlag, directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {managedNoticeEvent} from '../../stage/terminal-chat/managed-notice.mjs';
import {withNativeRunLease} from '../../stage/terminal-chat/native-run-guard.mjs';
import {atomicJson, registrationPath, stagedRegistrationPath} from '../../stage/terminal-chat/registration.mjs';
import {SteerSession} from '../../stage/terminal-chat/server/steer.mjs';
import {withTerminalLease} from '../../stage/terminal-chat/terminal-lease.mjs';
import {projectRun, directServers, recordExitedDirectChild} from './project-run-fixture.mjs';

async function u1AcpFixture(t){
 const directory=fs.mkdtempSync(path.join(tmpdir(),'u1-acp-')),agentId=randomUUID(),sid='terminal-'+randomUUID(),bridges=[];
 const run=await projectRun(directory,{hiddenTerminal:true,agentId,sid});
 t.after(async()=>{
  for(const {child,closed} of bridges){if(child.exitCode===null&&child.signalCode===null)child.kill();await closed;}
  await run.owner.drain();
  fs.rmSync(directory,{recursive:true,force:true,maxRetries:15,retryDelay:100});
 });
 const binding=JSON.parse(fs.readFileSync(run.file)),transcript=run.event.transcript_path,sdk=path.join(directory,'sdk');
 const put=(name,data)=>fs.writeFileSync(path.join(directory,name),JSON.stringify(data));
 put('runtime.json',run.runtime);put('config.json',{});
 put('coordinator.lock',{...directProcessIdentity(process.pid),token:randomUUID(),directMcpReady:true});
 fs.mkdirSync(sdk);put('sdk/package.json',{type:'module'});put('echo-delay.json',0);
 fs.writeFileSync(path.join(directory,'writes.ndjson'),'');
 fs.writeFileSync(path.join(sdk,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(path.join(sdk,'daemon-client.js'),`
  import fs from 'node:fs';
  import path from 'node:path';
  import {randomUUID} from 'node:crypto';
  const {directory,bindingFile,transcript,agentId}=${JSON.stringify({directory,bindingFile:run.file,transcript,agentId})};
  process.on('message',message=>{
   if(Number.isInteger(message?.drainRemainingMs))fs.writeFileSync(path.join(directory,'drain-budget.json'),JSON.stringify(message));
  });
  const binding=()=>JSON.parse(fs.readFileSync(bindingFile));
  let draft='',pastedAt=0;
  export class DaemonClient{
   constructor(options){this.clientId=options.clientId;}
   async connect(){this.isConnected=true;}
   async close(){this.isConnected=false;}
   getLastServerInfoMessage(){return {version:'0.18.0'};}
   subscribeConnectionStatus(){return ()=>{};}
   async fetchAgent(){return this.clientId==='managed-start-check'?{}:{agent:{id:agentId,status:'idle'}};}
   async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}
   async listTerminals(){return {terminals:[{id:binding().terminalId,workspaceId:'background'}]};}
   async captureTerminal(){
    const show=Date.now()-pastedAt>=JSON.parse(fs.readFileSync(path.join(directory,'echo-delay.json')));
    return {lines:['─'.repeat(60),'❯ '+(show?draft:''),'─'.repeat(60),'']};
   }
   sendTerminalInput(id,{data}){
    const {terminalId,claudeSessionId:sessionId}=binding();
    if(id!==terminalId)throw Error('wrong terminal');
    fs.appendFileSync(path.join(directory,'writes.ndjson'),JSON.stringify(data)+'\\n');
    if(data.startsWith('\\x1b[200~')){draft=data.slice(6,-6);pastedAt=Date.now();}
    if(data==='\\r'&&draft){
     fs.appendFileSync(transcript,JSON.stringify({type:'user',uuid:randomUUID(),sessionId,timestamp:new Date().toISOString(),message:{role:'user',content:draft}})+'\\n');
     draft='';
    }
   }
   async updateAgent(){}
  }`);
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^(PASEO_|TERMINAL_CHAT_|CLAUDE_|NODE_TEST_|NODE_CHANNEL_)/i.test(k)));
 Object.assign(env,{HOME:directory,USERPROFILE:directory,PASEO_HOME:process.env.PASEO_HOME,NODE_OPTIONS:'',...run.intent.daemonEnv,TERMINAL_CHAT_NO_WATCH:'1',
  TERMINAL_CHAT_RUNTIME:path.join(directory,'runtime.json'),TERMINAL_CHAT_REGISTRY:directory,TERMINAL_CHAT_LOG_DIR:directory,
  TERMINAL_CHAT_SDK_DIST:sdk,TERMINAL_CHAT_DAEMON_URL:run.runtime.url,TERMINAL_CHAT_PASEO_CONFIG:path.join(directory,'config.json'),
  TERMINAL_CHAT_FORMAL_PROVIDER:'1',TERMINAL_CHAT_HOT_STATE_ROOT:directory,TERMINAL_CHAT_READY_TIMEOUT_MS:'50'});
 async function waitFor(fn,label='missing expected bridge event',timeout=12000){
  const end=performance.now()+timeout;
  while(performance.now()<end){const value=fn();if(value)return value;await delay(20);}
  assert.fail(label);
 }
 const launch={command:process.execPath,args:[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],env};
 function start(){
  const child=spawn(launch.command,[...launch.args,directFlag],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const messages=[],closed=once(child,'close');
  createInterface({input:child.stdout}).on('line',line=>messages.push(JSON.parse(line)));
  let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  const send=(id,method,params={})=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  const bridge={child,closed,messages,send,async request(id,method,params){send(id,method,params);return waitFor(()=>messages.find(m=>m.id===id&&!m.method),'missing '+method+' '+stderr);}};
  bridges.push(bridge);return bridge;
 }
 return {directory,run,binding,sid,agentId,transcript,launch,start,waitFor,writes:()=>fs.readFileSync(path.join(directory,'writes.ndjson'),'utf8').trimEnd().split('\n').filter(Boolean).map(JSON.parse),
  loadParams:{cwd:directory,sessionId:sid,mcpServers:directServers(run.runtime.url,agentId)},setEchoAfter:ms=>put('echo-delay.json',ms)};
}

async function openU1Aggregate(f) {
  const sdk = createRequire(path.resolve(process.env.P32_PLUGIN_ROOT,'package.json'));
  const modules = new Map(['@getpaseo/plugin','zod','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider']
    .map(key => [key, pathToFileURL(sdk.resolve(key)).href]));
  const roots = {registry:f.directory,runtimeFile:path.join(f.directory,'runtime.json')};
  const mocks = {
    './server/host-settings':'export function registerHostSettings(){}',
    './server/trusted-bootstrap':'export const runtime={protectedRoots:[]},resolveTrustedRuntime=()=>('+JSON.stringify(roots)+');',
  };
  const hooks = registerHooks({resolve(key, ctx, next) {
    if (modules.has(key)) return {url:modules.get(key),shortCircuit:true};
    if (Object.hasOwn(mocks,key)) return {url:'data:text/javascript,'+encodeURIComponent(mocks[key]),shortCircuit:true};
    return next(key,ctx);
  }});
  let contribute;
  try { ({default:contribute} = await import('../../stage/terminal-chat/index.server.ts?fixture='+f.sid)); }
  finally { hooks.deregister(); }
  let provider;
  const dispose = contribute({handle(){}, registerProvider(value){provider=value;}});
  const connection = await provider.connect({versions:[1],capabilities:['session.persistence'],launch:f.launch});
  const events = [];
  connection.onEvent(event=>events.push(event));
  try {
    await connection.send({type:'session.open',requestId:'open',sessionId:f.sid,history:'skip',
      persistence:{version:1,data:{sessionId:f.sid}},config:{cwd:f.directory,persist:true,settings:{},env:{},
        mcpServers:{paseo:{type:'http',url:f.loadParams.mcpServers[0].url,headers:{}}}}});
    const opened = await f.waitFor(()=>events.find(event => ['session.ready','request.failed'].includes(event.type)),'aggregate session open');
    assert.equal(opened.type,'session.ready',JSON.stringify(opened));
    return {connection,dispose};
  } catch (error) { await connection.close(); await dispose(); throw error; }
}

test('v105-t3/start-ack-lost claims the unique registered PTY after an ambiguous create',async t=>{
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'u1-owner-'));
 t.after(()=>fsp.rm(directory,{recursive:true,force:true}));
 const sid='terminal-'+randomUUID(),agentId=randomUUID(),uuid=randomUUID();
 const read=async file=>JSON.parse(await fsp.readFile(file));
 const file=path.join(directory,'managed',sid+'.json'),transcriptPath=path.join(directory,uuid+'.jsonl');
 await fsp.writeFile(transcriptPath,'');
 let original,jobBytes,job;
 const f=await projectRun(directory,{hiddenTerminal:true,sid,agentId,deferRegistration:true,onCreate:async terminalId=>{
  original=await read(file);job=path.join(directory,'launch',original.runId+'.json');jobBytes=await fsp.readFile(job);
  const result=await register(JSON.stringify({hook_event_name:'SessionStart',source:'startup',session_id:uuid,cwd:directory,transcript_path:transcriptPath}),{
   PASEO_TERMINAL_ID:terminalId,PASEO_WORKSPACE_ID:'background',TERMINAL_MIRROR_REGISTRY:directory,TERMINAL_CHAT_LAUNCH_CWD:directory,
   TERMINAL_CHAT_MANAGED_AGENT:agentId,TERMINAL_CHAT_MANAGED_SESSION:sid,TERMINAL_CHAT_MANAGED_RUN:original.runId
  });
  assert.equal(result.staged,true);
  throw Error('create acknowledgement lost after SessionStart');
 }});
 t.after(()=>f.owner.drain());
 const terminal={...f.terminals[0],name:original.launchName},observe=terminals=>f.owner.tick(f.client,terminals,f.state,f.save);
 let kills=0,renames=0;
 f.client.killTerminal=async()=>{kills++;};
 f.client.renameTerminal=async()=>{renames++;throw Error('rename acknowledgement lost');};
 await observe([]);
 const clock=t.mock.method(Date,'now',()=>Date.parse(original.startedAt)+31000);
 try{
  await observe([{...terminal,id:randomUUID()},terminal]);
  let b=await read(file);assert.equal(b.terminalId,null);assert.equal(b.state,'starting');
  const diagnostic=b.error;assert.ok(diagnostic?.includes(original.runId));
  await observe([]);b=await read(file);assert.equal(b.error,diagnostic);
 }finally{clock.mock.restore();}
 const staged=stagedRegistrationPath(directory,original.runId,terminal.id),evidence=await read(staged);
 await fsp.writeFile(staged,JSON.stringify({...evidence,record:{...evidence.record,sessions:[]}}));
 await observe([terminal]);
 await assert.rejects(fsp.access(registrationPath(directory,terminal.id)),{code:'ENOENT'});
 await fsp.writeFile(staged,JSON.stringify(evidence));
 await observe([{...terminal,workspaceId:'foreign'},terminal]);await observe([terminal]);
 const b=await read(file);
 assert.deepEqual([b.state,b.runId,b.epoch,b.terminalId,b.claudeSessionId],['running',original.runId,original.epoch,terminal.id,uuid]);
 assert.deepEqual(await fsp.readFile(job),jobBytes);assert.equal(f.creates(),1);assert.equal(kills,0);assert.equal(renames,1);
 const writes=[],queue=new DeliveryQueue({directory,terminalId:b.terminalId,runId:b.runId,
  inspect:async()=>{const reg=await read(path.join(directory,terminal.id+'.json'));return {ready:!reg.ended,sessionId:reg.sessionId,transcriptPath:reg.transcriptPath};},
  write:async(id,data)=>{assert.equal(id,terminal.id);writes.push(data);},pause:async()=>{},emit(){}});
 queue.kick=()=>{};t.after(()=>queue.close());
 const [entry]=queue.enqueue({messageId:randomUUID(),prompt:[{type:'text',text:'after reconnect'}]});
 await queue.step();assert.equal(entry.sessionId,uuid);assert.equal(entry.state,'verifying');assert.deepEqual(writes,['\x1b[200~after reconnect\x1b[201~','\r']);
});

test('v105-t3/start-ack-lost waits for a matching never-started receipt before retrying',async t=>{
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'u1-no-launch-'));
 t.after(()=>fsp.rm(directory,{recursive:true,force:true}));
 const f=await projectRun(directory,{deferRegistration:true,onCreate:async()=>{throw Error('lost ACK');}});
 t.after(()=>f.owner.drain());
 const read=async()=>JSON.parse(await fsp.readFile(f.file)),original=await read();
 const observe=()=>f.owner.tick(f.client,[],f.state,f.save);
 let retries=0;
 f.client.listTerminals=async()=>({terminals:[]});
 f.client.createTerminal=async()=>{retries++;return {terminal:{id:randomUUID()}};};
 const exit=path.join(directory,'launch',original.runId+'.exit.json');
 const proof={runId:original.runId,agentId:original.agentId,neverStarted:true,error:'ENOENT',exitedAt:new Date().toISOString()};
 await atomicJson(f.intentFile,{...f.intent,resumeRequest:randomUUID()});
 for(const row of [{...proof,agentId:'foreign'},{runId:original.runId,agentId:original.agentId,code:0}]){
  await atomicJson(exit,row);await observe();
  assert.equal((await read()).state,'starting');assert.equal(retries,0);
 }
 await atomicJson(exit,proof);await observe();assert.equal((await read()).state,'start-failed');assert.equal(retries,0);
 await observe();const next=await read();
 assert.equal(next.state,'starting');assert.notEqual(next.runId,original.runId);assert.equal(next.epoch,original.epoch+1);assert.equal(retries,1);
});

test('v105-t3/start-ack-lost keeps an acknowledged PTY isolated across timeout and late staging',async t=>{
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'u1-acknowledged-'));
 t.after(()=>fsp.rm(directory,{recursive:true,force:true}));
 const f=await projectRun(directory,{deferRegistration:true}),read=async()=>JSON.parse(await fsp.readFile(f.file));
 t.after(()=>f.owner.drain());
 const b=await read(),stage=stagedRegistrationPath(directory,b.runId,b.terminalId);
 const exit=path.join(directory,'launch',b.runId+'.exit.json'),terminal={...f.terminals[0],name:b.launchName};
 const observe=rows=>f.owner.tick(f.client,rows,f.state,f.save);
 let kills=0;f.client.killTerminal=async()=>{kills++;return {};};
 await atomicJson(exit,{runId:b.runId,agentId:'foreign',code:0,pid:5555,exitedAt:new Date().toISOString()});
 await observe([terminal]);assert.equal(kills,0);assert.equal((await read()).state,'starting');
 await fsp.unlink(exit);
 assert.equal((await register(JSON.stringify(f.event),f.env)).staged,true);
 const staged=await fsp.readFile(stage);await fsp.unlink(stage);
 const late=Date.parse(b.startedAt)+31000,clock=t.mock.method(Date,'now',()=>late);
 try{
  await observe([terminal]);const timed=await read();assert.equal(timed.state,'start-failed');
  const notice=managedNoticeEvent(timed);assert.ok(notice.text.includes(b.runId));
  f.client.listTerminals=async()=>({terminals:[]});
  await atomicJson(f.intentFile,{...f.intent,resumeRequest:'followup'});
  await observe([]);assert.equal((await read()).runId,b.runId);assert.equal(f.creates(),1);
  assert.equal((await read()).state,'start-failed');assert.equal(f.owner.registrationTimedOut(await read()),false);
  await fsp.writeFile(stage,staged);
  f.client.listTerminals=async()=>({terminals:[{...terminal,id:'decoy'},terminal]});
  await observe([terminal]);const running=await read();
  assert.equal(running.state,'running');assert.equal(running.terminalId,b.terminalId);assert.equal(running.claudeSessionId,f.event.session_id);
  assert.equal(kills,0);assert.equal(f.creates(),1);
 }finally{clock.mock.restore();}
});

test('v105-t3/start-ack-lost reconciles a reopened v1 failed creation with its original job',async t=>{
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'u1-v1-start-'));
 t.after(()=>fsp.rm(directory,{recursive:true,force:true}));
 const f=await projectRun(directory,{deferRegistration:true,onCreate:async()=>{throw Error('lost ACK');}});
 t.after(()=>f.owner.drain());
 const read=async()=>JSON.parse(await fsp.readFile(f.file)),b=await read();
 await atomicJson(f.file,{...b,state:'start-failed',terminalAt:b.startedAt,error:'启动失败，可重试：Connection lost'});
 await atomicJson(f.intentFile,{...f.intent,resumeRequest:'new-message'});
 let terminals=[];
 f.client.listTerminals=async()=>({terminals});
 await f.tick();assert.equal((await read()).runId,b.runId);assert.equal((await read()).state,'starting');
 assert.equal((await register(JSON.stringify(f.event),f.env)).staged,true);
 terminals=[{...f.terminals[0],name:b.launchName}];
 await f.tick();assert.equal((await read()).state,'running');assert.equal((await read()).claudeSessionId,f.event.session_id);assert.equal(f.creates(),1);
});

test('v105-t3/history-promote accepts only a new Prompt with the original completed MCP evidence',async t=>{
 const f=await u1AcpFixture(t),{sid,agentId,binding,run,directory}=f;
 const original='guarded history marker',next='fresh prompt after completion';
 fs.appendFileSync(f.transcript,JSON.stringify({type:'assistant',uuid:randomUUID(),sessionId:run.event.session_id,timestamp:new Date().toISOString(),message:{role:'assistant',id:'before',content:[{type:'text',text:original}]}})+'\n');
 const row={version:1,channel:'mcp',attemptId:randomUUID(),sessionId:sid,agentId,runId:binding.runId,epoch:binding.epoch,generation:'open:1',requestRef:randomUUID(),httpMethod:'POST',rpcMethod:'tools/call',ownerPid:process.pid,phase:'unknown',startedAt:new Date().toISOString()};
 const receipts=path.join(directory,'native-send-receipts',sid);fs.mkdirSync(receipts,{recursive:true});
 const file=path.join(receipts,row.attemptId+'.json'),put=(p,v)=>fs.writeFileSync(p,JSON.stringify(v));
 put(file,row);
 const acp=f.start();await acp.request(1,'initialize');
 assert.ok((await acp.request(2,'session/load',f.loadParams)).result);
 const before=fs.readFileSync(run.intentFile);
 const prompt=(id,text)=>({sessionId:sid,messageId:'history-'+id,prompt:[{type:'text',text}]});
 const completed={...row,phase:'complete',result:'mcp-complete',evidence:{kind:'rpc-result',httpStatus:200,rpcId:'original'}};
 const second={...row,attemptId:randomUUID(),requestRef:randomUUID()},secondFile=path.join(receipts,second.attemptId+'.json');
 const blocked=async id=>{
  const reply=await acp.request(id,'session/prompt',prompt(id,'blocked '+id));assert.ok(reply.result||reply.error);
  assert.deepEqual(fs.readFileSync(run.intentFile),before);assert.deepEqual(f.writes(),[]);
 };
 fs.unlinkSync(file);await blocked(3);
 put(file,{...completed,generation:'foreign:2'});await blocked(4);
 put(file,completed);put(secondFile,second);await blocked(5);
 fs.unlinkSync(secondFile);
 const waitForeground=()=>f.waitFor(()=>fs.existsSync(path.join(directory,'foreground'))&&fs.readdirSync(path.join(directory,'foreground')).some(name=>name.endsWith('.json')));
 await withNativeRunLease({directory,sessionId:sid},async()=>{
  acp.send(7,'session/prompt',prompt(7,'cancelled before commit'));
  await waitForeground();
  assert.ok((await acp.request(8,'session/cancel',{sessionId:sid})).result);
 });
 await f.waitFor(()=>acp.messages.some(m=>m.id===7&&m.result?.stopReason==='cancelled'));
 assert.deepEqual(fs.readFileSync(run.intentFile),before);assert.deepEqual(f.writes(),[]);
 const successor={...JSON.parse(before),activateRequest:randomUUID()};
 await withNativeRunLease({directory,sessionId:sid},async()=>{
  acp.send(9,'session/prompt',prompt(9,'superseded before commit'));
  await waitForeground();
  put(run.intentFile,successor);
 });
 await f.waitFor(()=>acp.messages.some(m=>m.id===9&&!m.method));
 assert.deepEqual(JSON.parse(fs.readFileSync(run.intentFile)),successor);
 assert.deepEqual(f.writes(),[]);
 fs.writeFileSync(run.intentFile,before);
 acp.send(6,'session/prompt',prompt(6,next));
 await f.waitFor(()=>f.writes().includes('\r')||acp.messages.some(m=>m.id===6&& !m.method));
 assert.deepEqual(f.writes(),['\x1b[200~'+next+'\x1b[201~','\r']);
 assert.equal(acp.messages.filter(m=>m.params?.update?.content?.text===original).length,1);
 assert.equal(acp.messages.filter(m=>m.method==='_terminal_chat/permission_bind').length,1);
 assert.notDeepEqual(fs.readFileSync(run.intentFile),before);
 assert.equal(JSON.parse(fs.readFileSync(run.file)).claudeSessionId,binding.claudeSessionId);
});

test('v105-t3/stop-stale-frame revalidates the original sample inside the PTY lease',async t=>{
 for(const change of ['uuid','connection','menu','submission','none']){
  await t.test(change,async t=>{
   const root=fs.mkdtempSync(path.join(os.tmpdir(),'u1-stop-'));
   const writes=[];
   let generation=0;
   let frame={sessionId:'A',transcriptPath:'A.jsonl',busy:true,box:true,reason:'busy'};
   const queue=new DeliveryQueue({directory:root,terminalId:'pty',runId:'run',inspect:async()=>frame,
    write:async(_,bytes)=>{writes.push(bytes);activity.hook({hook_event_name:'Stop',turn_id:'original'});},
    watchWriteConnection:()=>{const initial=generation;return ()=>initial!==generation;},emit(){}});
   const activity=new Activity({formal:true,queue,emit(){},stopTimeoutMs:1000});
   activity.external={id:'original',hookTurnId:'original'};
   t.after(async()=>{await activity.close();await queue.close();fs.rmSync(root,{recursive:true,force:true});});
   const waiting=Promise.withResolvers(),escape=queue.escape.bind(queue);
   queue.escape=(...args)=>{const work=escape(...args);waiting.resolve();return work;};
   let pending;
   await withTerminalLease(root,'pty',async()=>{
    pending=activity.cancel().then(()=>null,error=>error.code);
    await waiting.promise;
    if(change==='connection')generation++;
    if(change==='submission')activity.hook({hook_event_name:'UserPromptSubmit',turn_id:'next'});
    if(change==='uuid')frame={...frame,sessionId:'B',transcriptPath:'B.jsonl'};
    if(change==='menu')frame={...frame,reason:'menu'};
   });
   assert.equal(await pending,change==='none'?null:'STOP_UNCONFIRMED');
   assert.deepEqual(writes,change==='none'?['\x1b']:[]);
   if(change!=='none')assert.equal(activity.external.id,'original');
  });
 }
});

test('v105-t3/stop-stale-frame the stop budget includes a pending writer',async()=>{
 const gate=Promise.withResolvers();
 const writes=[];
 const queue={state:{entries:[]},pauseQueue:()=>gate.promise,resumeQueue(){},inspect:()=>({box:true,busy:true}),escape(){writes.push('Esc');return false;}};
 const activity=new Activity({formal:true,queue,emit(){},stopTimeoutMs:30});
 activity.external={id:'original'};
 try{
  const stopped=activity.cancel().then(()=>null,error=>error.code);
  assert.equal(await Promise.race([stopped,delay(150,'hung')]),'STOP_UNCONFIRMED');
 }finally{gate.resolve();await activity.close();}
 assert.deepEqual(writes,[]);
});

test('v105-t3/steer-lost-ack distinguishes committed and unsent messages across owners', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'u1-steer-'));
  const transcriptPath = join(directory, 'transcript.jsonl');
  writeFileSync(transcriptPath, '');
  const writes = [], events = [], replay = [];
  const options = {
    directory, runId: 'run-a', terminalId: 'pty-a', managed: true,
    inspect: async () => ({ready: true, busy: true, box: true, sessionId: 'uuid-a', transcriptPath}),
    write: async (id, data) => writes.push([id, data]), emit: row => replay.push(row), pause: async () => {},
  };
  const queue = new DeliveryQueue(options);
  let recovered;
  t.after(async () => {
    await queue.close();
    await recovered?.close();
    rmSync(directory, {recursive: true, force: true});
  });
  await queue.pauseQueue();
  const steer = new SteerSession('a', event => events.push(event), {enabled: true});
  const committed = Promise.withResolvers();
  const send = ({params}) => {
    queue.enqueue({messageId: params.clientMessageId, prompt: params.prompt}, params.expectedTurnId);
    committed.resolve();
  };
  steer.open('native-a', send);
  steer.observeTurn({type: 'session.turn', sessionId: 'a', turnId: 'turn-a', state: 'started'});
  const submit = (session, id) => session.submit({prompt: {clientMessageId: id, input: {type: 'message', content: [{type: 'text', text: id}]}}});
  const ids = ['one', 'two', 'three', 'four', 'five'];
  const all = Promise.all(ids.map(id => submit(steer, id)));
  await committed.promise;
  steer.close(send);
  await all;
  assert.deepEqual(events.map(e => [e.clientMessageId, e.result.error.code]), ids.map(id => [id, 'STEER_UNAVAILABLE']));
  assert.match(events[0].result.error.message, /结果待确认.*原消息记录/);
  for (const event of events.slice(1)) assert.match(event.result.error.message, /未插入/);
  await queue.close();
  recovered = new DeliveryQueue(options);
  assert.deepEqual(recovered.allEntries().map(e => [e.id, e.turnId]), [['one', 'turn-a']]);
  recovered.replay();
  assert.deepEqual(replay.filter(e => e.sessionUpdate === 'user_message_chunk').map(e => e.messageId), ['one']);
  await recovered.step();
  await recovered.step();
  assert.deepEqual(writes, [['pty-a', '\x1b[200~one\x1b[201~'], ['pty-a', '\r']]);

  const dispatched = Promise.withResolvers();
  const next = t.mock.fn(() => dispatched.resolve());
  steer.open('native-a', next);
  await submit(steer, 'one');
  assert.equal(next.mock.callCount(), 0);
  const pending = submit(steer, 'new');
  await dispatched.promise;
  const reply = {sessionId: 'native-a', clientMessageId: 'new', accepted: true};
  const resultMethod = '_terminal_chat/steer_result';
  steer.receive(resultMethod, reply, send);
  steer.receive(resultMethod, {...reply, sessionId: undefined}, next);
  steer.receive(resultMethod, {...reply, accepted: undefined}, next);
  await Promise.resolve();
  assert.equal(events.length, 5);
  steer.receive(resultMethod, {...reply, accepted: false, reason: '轮次已结束'}, next);
  await pending;
  assert.equal(events.at(-1).result.error.message, '轮次已结束');

  const second = new SteerSession('b', event => events.push(event), {enabled: true});
  second.open('native-b', ({params}) => second.receive(resultMethod, {...params, accepted: true}));
  second.observeTurn({type: 'session.turn', sessionId: 'b', turnId: 'turn-b', state: 'started'});
  await submit(second, 'one');
  assert.deepEqual(events.at(-1).result, {type: 'steer', turnId: 'turn-b'});
});

test('v105-t3/steer-lost-ack keeps a finite deadline after a completed or failed stdin write', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const events = [];
  const steer = new SteerSession('A', event => events.push(event), {enabled:true,timeoutMs:5000});
  const dispatch = Promise.withResolvers(), sent = [];
  const writer = ({params}) => {sent.push(params.clientMessageId);dispatch.resolve();};
  steer.open('native-a', writer);
  steer.observeTurn({type:'session.turn',sessionId:'A',state:'started',turnId:'turn-a'});
  const submit = id => steer.submit({prompt:{clientMessageId:id,input:{type:'message',content:[{type:'text',text:id}]}}});
  const requests = ['committed','queued','tail'].map(submit);
  await dispatch.promise;
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(5000);
  await Promise.all(requests);
  assert.deepEqual(sent,['committed']);
  assert.match(events[0].result.error.message,/超时.*结果待确认/);
  assert.ok(events.slice(1).every(e => /未插入/.test(e.result.error.message)));
  steer.open('native-a', () => Promise.reject(Error('stdin failed after write')));
  await submit('write-errored');
  assert.match(events.at(-1).result.error.message,/结果待确认.*原消息记录/);
  assert.equal(steer.pending.size,0);
});

test('v105-t3/steer-lost-ack an early application reply is retained while the current writer completes',async()=>{
 const events=[],started=Promise.withResolvers(),stdin=Promise.withResolvers();
 const steer=new SteerSession('host',event=>events.push(event),{enabled:true});
 const writer=message=>{started.resolve(message);return stdin.promise;};
 steer.open('native',writer);steer.observeTurn({type:'session.turn',sessionId:'host',state:'started',turnId:'turn'});
 const result=steer.submit({prompt:{clientMessageId:'one',input:{type:'message',content:[{type:'text',text:'one'}]}}});
 const {params}=await started.promise;
 steer.receive('_terminal_chat/steer_result',{sessionId:params.sessionId,clientMessageId:params.clientMessageId,accepted:true},writer);
 assert.deepEqual(events,[]);
 stdin.resolve();await result;
 steer.close(writer);
 assert.deepEqual(events.map(e=>e.result),[{type:'steer',turnId:'turn'}]);
});

test('v105-t3/detach-after-paste drains only the started write unit within the aggregate close budget', async t => {
  for (const late of [false,true]) await t.test(late?'late transcript after drain timeout':'stable echo at 625ms',async t => {
    const f=await u1AcpFixture(t),{terminalId,runId,claudeSessionId}=f.binding;
    f.setEchoAfter(late?10000:625);
    const ids=late?['first']:['first','second'];
    const paste=id=>'\x1b[200~'+id+'\x1b[201~';
    const seed=new DeliveryQueue({directory:f.directory,terminalId,runId,managed:true,emit(){}});
    await seed.pauseQueue();
    for(const id of ids)seed.enqueue({messageId:id,prompt:[{type:'text',text:id}]},'original-turn');
    await seed.close();
    const entries=()=>JSON.parse(fs.readFileSync(path.join(f.directory,'delivery',runId+'.json'))).entries;
    const {connection,dispose}=await openU1Aggregate(f);
    try {
      await f.waitFor(()=>f.writes().includes(paste('first')),'first paste');
      const start=performance.now();
      await connection.close();
      const elapsed=performance.now()-start;
      t.diagnostic('aggregate close elapsed '+elapsed.toFixed(1)+' ms');
      assert.ok(elapsed<=1500,'aggregate close exceeded 1500ms');
      const budget=JSON.parse(fs.readFileSync(path.join(f.directory,'drain-budget.json')));
      assert.ok(budget.drainRemainingMs>=0&&budget.drainRemainingMs<=1150,JSON.stringify(budget));
      if(late)assert.ok(elapsed<=1450,'forced close left less than 50ms of the 1500ms budget');
    } finally {await dispose();}
    assert.deepEqual(f.writes(),late?[paste('first')]:[paste('first'),'\r']);
    if(late)assert.equal(entries()[0].state,'writing');
    else assert.equal(entries()[1].state,'queued');
    f.setEchoAfter(0);
    const next=f.start();
    assert.ok((await next.request(1,'initialize')).result);
    assert.ok((await next.request(2,'session/load',f.loadParams)).result);
    if(late){
      await f.waitFor(()=>next.messages.some(m=>m.method==='_terminal_chat/permission_bind'),'recovered binding');
      assert.deepEqual(f.writes(),[paste('first')]);
      assert.notEqual(entries()[0].state,'delivered');
      fs.appendFileSync(f.transcript,JSON.stringify({type:'user',uuid:randomUUID(),sessionId:claudeSessionId,
        timestamp:new Date().toISOString(),message:{role:'user',content:'first'}})+'\n');
    }
    await f.waitFor(()=>entries().every(e=>e.state==='delivered'),'delivery verification after reload');
    assert.deepEqual(entries().map(e=>[e.id,e.sessionId]),ids.map(id=>[id,claudeSessionId]));
    assert.deepEqual(f.writes(),late?[paste('first')]:ids.flatMap(id=>[paste(id),'\r']));
    next.child.stdin.end();assert.deepEqual(await next.closed,[0,null]);
  });
});

test('v105-t3/three-sid-journey keeps a lost Steer ACK, pending permission and option restart independent', {timeout:60000}, async t => {
  const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
  const init = async f => {
    const bridge = f.start();
    assert.ok((await bridge.request(1, 'initialize')).result);
    const response = await bridge.request(2, 'session/load', f.loadParams);
    assert.ok(response.result, JSON.stringify(response));
    await f.waitFor(() => bridge.messages.some(m => m.method === '_terminal_chat/permission_bind'), 'permission binding');
    return bridge;
  };
  const ledger = f => {
    const file = path.join(f.directory, 'delivery', read(f.run.file).runId + '.json');
    return fs.existsSync(file) ? read(file).entries : [];
  };
  const paste = text => '\x1b[200~' + text + '\x1b[201~';
  const prompt = (f, bridge, id, text) => bridge.send(id, 'session/prompt', {
    sessionId:f.sid, messageId:text, turnId:'turn-' + text, prompt:[{type:'text', text}],
  });
  const detach = async bridge => {
    bridge.send(undefined, '_terminal_chat/detach');
    bridge.child.stdin.end();
    assert.deepEqual(await bridge.closed, [0, null]);
  };
  const [a,b,c] = await Promise.all(Array.from({length:3}, () => u1AcpFixture(t)));
  const [a0,b0,c0] = await Promise.all([a,b,c].map(init));
  const hooks = new HookInteractions({directory:b.directory, pollMs:20, recover:false});
  const server = createServer(createHookHandler({directory:b.directory, interactions:hooks}));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { hooks.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const decision = fetch('http://127.0.0.1:' + server.address().port + '/terminal-chat/PermissionRequest', {
    method:'POST', headers:{'x-paseo-terminal-id':b.binding.terminalId},
    body:JSON.stringify({hook_event_name:'PermissionRequest',session_id:b.binding.claudeSessionId,tool_name:'Read',tool_input:{file_path:'fixture'}}),
  }).then(r => r.json());
  const card = await b.waitFor(() => b0.messages.find(m => m.method === '_terminal_chat/permission_requested'), 'B permission');
  const aRound = async () => {
    const events = [];
    const host = new SteerSession(a.sid, e => events.push(e), {enabled:true});
    const writer = m => a0.send(undefined, m.method, m.params);
    host.open(a.sid, writer);
    prompt(a,a0,3,'A-original');
    await a.waitFor(() => ledger(a).some(e => e.id === 'A-original' && e.state === 'delivered'), 'A original delivered');
    host.observeTurn({type:'session.turn',sessionId:a.sid,turnId:'turn-A-original',state:'started'});
    for (const id of ['A-first','A-second']) {
      const result = host.submit({prompt:{clientMessageId:id,input:{type:'message',content:[{type:'text',text:id}]}}});
      const ack = await a.waitFor(() => a0.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === id), 'A app ACK '+id);
      assert.equal(ack.params.accepted, true, JSON.stringify(ack));
      if (id === 'A-first') host.receive(ack.method, ack.params, writer);
      else host.close(writer);
      await result;
      host.receive(ack.method, ack.params, writer);
      await a.waitFor(() => ledger(a).some(e => e.id === id && e.state === 'delivered'), id+' delivered');
    }
    assert.deepEqual(events.map(e => [e.clientMessageId,e.result.type]), [['A-first','steer'],['A-second','failed']]);
    assert.match(events[1].result.error.message,/结果待确认/);
    assert.equal(host.pending.size,0);
    const stopped = await a0.request(4,'session/cancel',{sessionId:a.sid});
    assert.ok(stopped.result,JSON.stringify(stopped));
    assert.deepEqual(a0.messages.filter(m => m.id === 3 && !m.method).map(m => m.result?.stopReason), ['cancelled']);
    await detach(a0);
    const next = await init(a);
    prompt(a,next,5,'A-reconnected');
    await a.waitFor(() => ledger(a).some(e => e.id === 'A-reconnected' && e.state === 'delivered'), 'A recovered');
    assert.equal(read(a.run.file).runId,a.binding.runId);
    assert.deepEqual(ledger(a).map(e => [e.id,e.sessionId,e.state]), ['A-original','A-first','A-second','A-reconnected'].map(id => [id,a.binding.claudeSessionId,'delivered']));
    assert.deepEqual(a.writes(), ['A-original','A-first','A-second','A-reconnected'].flatMap(id => [paste(id),'\r']));
    await detach(next);
  };
  const cRound = async () => {
    const before = c.binding.effectiveOptions;
    const configured = {};
    let menu = c0.messages.find(m => m.id === 2).result.configOptions;
    for (const id of ['model','effort','mode']) {
      const option = menu.find(o => o.id === id);
      const value = option.options.find(o => o.value !== before[id] && (id !== 'mode' || o.value === 'acceptEdits')).value;
      const updated = await c0.request(10+Object.keys(configured).length,'session/set_config_option',{sessionId:c.sid,configId:id,value});
      assert.ok(updated.result,JSON.stringify(updated));
      menu = updated.result.configOptions;
      configured[id] = value;
    }
    assert.deepEqual(read(c.run.intentFile).pendingOptions, configured);
    await recordExitedDirectChild(c.directory,c.binding);
    prompt(c,c0,15,'C-configured');
    await c.waitFor(() => read(c.run.intentFile).restartReason === 'options', 'C option restart request');
    const nextPty = randomUUID(), terms = [];
    Object.assign(c.run.client,{
      listTerminals:async () => ({terminals:terms}),
      createTerminal:async () => {terms.push({id:nextPty,workspaceId:'background'});return {terminal:{id:nextPty}};},
    });
    await c.run.owner.tick(c.run.client,[],c.run.state,c.run.save);
    const starting = read(c.run.file);
    assert.equal(starting.state,'starting',JSON.stringify(starting));
    assert.notEqual(starting.runId,c.binding.runId);
    assert.deepEqual(starting.effectiveOptions,configured);
    const reg = await register(JSON.stringify({...c.run.event,source:'resume'}), {
      ...c.run.env,PASEO_TERMINAL_ID:nextPty,TERMINAL_CHAT_MANAGED_RUN:starting.runId,
    });
    assert.ok(reg.written || reg.staged,JSON.stringify(reg));
    await c.run.owner.tick(c.run.client,terms,c.run.state,c.run.save);
    await c.waitFor(() => ledger(c).some(e => e.id === 'C-configured' && e.state === 'delivered'), 'C delivery after config restart');
    assert.deepEqual(c.writes(), [paste('C-configured'),'\r']);
    const stream = path.join(c.directory,'streams',nextPty+'.'+starting.runId+'.ndjson');
    fs.mkdirSync(path.dirname(stream),{recursive:true});
    fs.appendFileSync(stream,JSON.stringify({runId:starting.runId,session_id:c.binding.claudeSessionId,receivedAt:Date.now(),hook_event_name:'Stop',turn_id:'C-finished'})+'\n');
    await c.waitFor(() => c0.messages.some(m => m.id === 15 && m.result?.stopReason === 'end_turn'), 'C turn completed');
  };
  await Promise.all([aRound(),cRound()]);
  assert.deepEqual(b.writes(),[]);
  assert.equal(b0.messages.filter(m=>m.method === '_terminal_chat/permission_requested').length,1);
  const {sessionId,runId,requestId,questionIndex,options} = card.params;
  assert.deepEqual([sessionId,runId],[b.sid,b.binding.runId]);
  b0.send(undefined,'_terminal_chat/permission_reply',{sessionId,runId,requestId,questionIndex,result:{outcome:{outcome:'selected',optionId:options.find(o=>o.kind==='allow_once').optionId}}});
  assert.equal((await decision).hookSpecificOutput.decision.behavior,'allow');
  await Promise.all([detach(b0),detach(c0)]);
});

for(const timedOut of [true,false])test('v105-t3/'+(timedOut?'P1c':'P1d')+' restarts one acknowledged vanished PTY after its recorded child exits',async t=>{
 const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'u1-vanished-start-'));
 t.after(()=>fsp.rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
 const f=await projectRun(directory,{deferRegistration:true}),read=async()=>JSON.parse(await fsp.readFile(f.file));
 t.after(()=>f.owner.drain());
 const original=await read();
 await recordExitedDirectChild(directory,original);
 await assert.rejects(fsp.access(path.join(directory,'launch',original.runId+'.exit.json')),{code:'ENOENT'});
 if(timedOut){
  await atomicJson(f.file,{...original,startedAt:new Date(Date.now()-31000).toISOString()});
  await f.tick();assert.equal((await read()).state,'start-failed');assert.equal(f.owner.registrationTimedOut(await read()),true);
 }
 let kills=0;
 f.client.killTerminal=async()=>{kills++;return {};};
 const observe=()=>f.owner.tick(f.client,[],f.state,f.save);
 await atomicJson(f.intentFile,{...f.intent,resumeRequest:'recover',restartRequest:'recover'});
 f.client.listTerminals=async()=>({error:'daemon offline',terminals:[]});
 const before=await fsp.readFile(f.file);
 await observe();assert.deepEqual(await fsp.readFile(f.file),before);
 f.client.listTerminals=async()=>({terminals:[]});
 await observe();
 const missing=await read();
 assert.equal(missing.state,'start-failed');assert.equal(f.owner.registrationTimedOut(missing),false);
 assert.equal(missing.runId,original.runId);assert.equal(f.creates(),1);
 const started=path.join(directory,'launch',original.runId+'.started.json'),proof=JSON.parse(await fsp.readFile(started));
 await atomicJson(started,{...proof,terminalId:'foreign-pty'});await observe();
 assert.equal((await read()).runId,original.runId);assert.equal(f.creates(),1);
 await atomicJson(started,proof);await observe();const recovered=await read();await observe();
 assert.equal(recovered.state,'starting');assert.equal(recovered.epoch,original.epoch+1);assert.notEqual(recovered.runId,original.runId);
 assert.equal((await read()).runId,recovered.runId);assert.equal(f.creates(),2);assert.equal(kills,0);
});


for(const [label,body] of [
 ['wrapped at 60 columns','An original long single line '.repeat(4)+'tail split across rows'],
 ['four-line placeholder','line one\nline two\nline three\nline four'],
]){
 test('v105-u1 drain accepts '+label,async t=>{
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'u1-drain-echo-'));
  const transcriptPath=path.join(directory,'transcript.jsonl');
  fs.writeFileSync(transcriptPath,'');
  const pasted=Promise.withResolvers(),inputs=[];
  const border='─'.repeat(60);
  const rows=body.includes('\n')?['❯ [Pasted text #1 +3 lines]']:
   body.match(/.{1,58}/gu).map((row,i)=>(i===0?'❯ ':'  ')+row);
  const queue=new DeliveryQueue({directory,terminalId:'pty',runId:'run',emit(){},
   inspect:async()=>({ready:true,sessionId:'claude',transcriptPath}),
   echo:async()=>({lines:[border,...rows,border,'']}),
   write:async(_,data)=>{inputs.push(data);pasted.resolve();}});
  t.after(async()=>{await queue.close();fs.rmSync(directory,{recursive:true,force:true});});
  queue.kick=()=>{};
  const [entry]=queue.enqueue({messageId:'original',prompt:[{type:'text',text:body}]});
  const running=queue.run();
  await pasted.promise;
  const end=performance.now()+1250;
  queue.drainExpired=()=>performance.now()>=end;
  queue.detachedInputCurrent=()=>true;
  await Promise.all([running,queue.close()]);
  assert.deepEqual(inputs,['\x1b[200~'+body+'\x1b[201~','\r']);
  assert.equal(entry.state,'verifying');
 });
}
