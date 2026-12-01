import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {once,EventEmitter} from 'node:events';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {randomUUID} from 'node:crypto';
import {projectRun,directServers} from './project-run-fixture.mjs';
import {directFlag,directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {Streaming,streamFile} from '../../stage/terminal-chat/streaming.mjs';
import {ApprovalCards} from '../../stage/terminal-chat/server/approval.mjs';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
import {notifyPermission,fallbackNotice} from '../../stage/terminal-chat/hook/notify.mjs';
import fsp from 'node:fs/promises';
import {saveImages} from '../../stage/terminal-chat/attachments.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {imageBlock} from '../r3/m5-3e-image-fixtures.mjs';
import {Normalizer, collectLocalCommandOutputs} from '../../stage/terminal-chat/plugin/server/parser.mjs';
import {TranscriptReader,SubagentReader,ChangeHub} from '../../stage/terminal-chat/plugin/server/reader.mjs';
import {LocalOutputChoices, queueLocalOutput} from '../../stage/terminal-chat/local-command.mjs';
import {projectToolResult, toolDetailTransformer} from '../../stage/terminal-chat/server/tool-detail-transformer.mjs';
import {missingReplay} from '../../stage/terminal-chat/readiness.mjs';
import vm from 'node:vm';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {NativeCommands,discoverCommands} from '../../stage/terminal-chat/commands.mjs';

async function directFixture(t,{starting=false,prepare}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'u4b-acp-')),agentId=randomUUID(),sid='terminal-'+randomUUID();
 const run=await projectRun(root,{hiddenTerminal:true,deferRegistration:starting,sid,agentId});
 const binding=JSON.parse(fs.readFileSync(run.file)),reg=starting?null:JSON.parse(fs.readFileSync(path.join(root,binding.terminalId+'.json')));
 const sdk=path.join(root,'sdk'),msgs=[],events=[],diagnostics=[],cards=new ApprovalCards('host',e=>events.push(e),code=>diagnostics.push(code));
 const file=name=>path.join(root,name);
 fs.mkdirSync(sdk);
 await atomicJson(file('runtime.json'),{...run.runtime,registry:root});
 await atomicJson(file('config.json'),{});
 await atomicJson(file('coordinator.lock'),{...directProcessIdentity(process.pid),token:randomUUID(),directMcpReady:true});
 await atomicJson(path.join(sdk,'package.json'),{type:'module'});
 fs.writeFileSync(path.join(sdk,'index.js'),'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});');
 fs.writeFileSync(path.join(sdk,'daemon-client.js'),`
  import fs from 'node:fs';
  const link=fs.linkSync;
  fs.linkSync=(a,b)=>{if(b.endsWith('.answer')&&fs.existsSync(${JSON.stringify(file('busy'))}))throw Object.assign(Error('busy'),{code:'EBUSY'});return link(a,b);};
  export class DaemonClient {
   async connect(){this.isConnected=true;}
   async close(){this.isConnected=false;}
   getLastServerInfoMessage(){return {version:'0.18.2',serverId:'fixture',permissions:['daemon.read'],protocolVersion:1};}
   async getDaemonStatus(){return {serverId:'fixture'};}
   async fetchAgent(){return {agent:{id:${JSON.stringify(agentId)},status:'idle'}};}
   async fetchAgentTimeline(){return {entries:[],hasOlder:false,hasNewer:false};}
   async listCommands(){return {commands:[]};}
   async listTerminals(){return {terminals:[{id:${JSON.stringify(binding.terminalId)},workspaceId:'background'}]};}
   async captureTerminal(){
    if(${starting}){fs.appendFileSync(${JSON.stringify(file('captures'))},'x');return {lines:['Quick safety check: Is this a project you created or one you trust?','Yes, I trust this folder']};}
    return {lines:['─'.repeat(60),'❯ ','─'.repeat(60),'']};}
   sendTerminalInput(){fs.appendFileSync(${JSON.stringify(file('keys'))},'x');}
   async updateAgent(){}
  }`);
 const env={...process.env,...run.intent.daemonEnv,HOME:root,USERPROFILE:root,TERMINAL_CHAT_LOG_DIR:root,
  TERMINAL_CHAT_RUNTIME:file('runtime.json'),TERMINAL_CHAT_REGISTRY:root,TERMINAL_CHAT_PASEO_CONFIG:file('config.json'),
  TERMINAL_CHAT_SDK_DIST:sdk,TERMINAL_CHAT_DAEMON_URL:run.runtime.url,TERMINAL_CHAT_READY_TIMEOUT_MS:'50'};
 const instances=[];
 const start=async()=>{
  const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs'),directFlag],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});
  const closed=once(child,'close'),send=m=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n');
  let stderr='';child.stderr.on('data',c=>stderr+=c);
  cards.open(sid,send);
  createInterface({input:child.stdout}).on('line',line=>{const m=JSON.parse(line);msgs.push(m);cards.receive(m.method,m.params);});
  const wait=async(predicate,label)=>{
   const end=Date.now()+15000;
   while(Date.now()<end&&child.exitCode===null){const hit=predicate();if(hit)return hit;await delay(15);}
   assert.fail(label+' '+stderr+' '+JSON.stringify(msgs.slice(-4)));
  };
  instances.push(async()=>{
   if(child.exitCode!==null||child.signalCode!==null)return;
   cards.close();child.stdin.end();const timer=setTimeout(()=>child.kill(),4000);
   try{await closed;}finally{clearTimeout(timer);}
  });
  send({id:1,method:'session/load',params:{sessionId:sid,cwd:root,mcpServers:directServers(run.runtime.url,agentId)}});
  if(starting)await wait(()=>msgs.find(m=>m.id===1&&m.result),'open while waiting for registration');
  else await wait(()=>msgs.find(m=>m.method==='_terminal_chat/permission_bind'),'permission bind');
  if(!starting)assert.equal(cards.confirmResolution,true);
  return {wait,close:async()=>{cards.close();child.stdin.end();await closed;}};
 };
 t.after(async()=>{for(const stop of instances)await stop();await run.owner.drain();fs.rmSync(root,{recursive:true,force:true,maxRetries:15,retryDelay:100});});
 await prepare?.(root);
 const bridge=await start();
 return {root,file,reg,run,...bridge,cards,events,diagnostics,msgs,async reopen(){await bridge.close();msgs.length=0;return start();}};
}

test('Direct MCP resolves only published permission revisions after the hook consumes, cancels, or retries an answer',{timeout:90000},async t=>{
 const {root,file,reg,wait,cards,events,diagnostics,msgs}=await directFixture(t);
 const hook=new HookInteractions({directory:root,recover:false,pollMs:20,hookTimeoutSeconds:40});
 t.after(()=>hook.close());
 const questions={hook_event_name:'PreToolUse',tool_name:'AskUserQuestion',tool_input:{questions:[{question:'Which?',multiSelect:true,options:[{label:'A'},{label:'B'}]}]}};
 const permission={hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{command:'echo fixture'}};
 async function begin(event){
  const count=events.length;
  const res=Object.assign(new EventEmitter(),{writeHead(){},end(body){this.writableFinished=true;this.body=JSON.parse(body);this.emit('finish');}});
  const done=hook.handle(null,res,{...event,session_id:reg.sessionId},reg,Date.now());
  const request=await wait(()=>events.slice(count).find(e=>e.type==='session.permission')?.request,'missing action card');
  return {request,res,done};
 }
 const answer=(card,action)=>cards.answer({sessionId:'host',permissionId:card.id,response:action?{behavior:action.behavior,selectedActionId:action.id}:{behavior:'deny'}});
 for(const action of ['allow_once','reject_once','retry','cancel','multi']){
  const q=await begin(['cancel','multi'].includes(action)?questions:permission);
  if(action==='retry'){
   fs.writeFileSync(file('busy'),'busy');
   await assert.rejects(answer(q.request,q.request.actions[0]),/重试/);
   assert.equal(cards.pending.size,1);
   assert.equal(q.res.writableFinished,undefined);
   assert.ok(msgs.some(m=>m.params?.toolCall?._meta?.['terminal-chat/answer-failure']));
   fs.unlinkSync(file('busy'));
  }
  if(action==='multi'){
   const count=events.length;
   await answer(q.request,q.request.actions.find(a=>a.label==='选 A'));
   assert.equal(q.res.writableFinished,undefined);
   const next=await wait(()=>events.slice(count).find(e=>e.type==='session.permission')?.request,'missing next revision');
   assert.notEqual(next.id,q.request.id);
   await answer(next,next.actions.find(a=>a.label==='提交本题'));
  }else await answer(q.request,action==='cancel'?null:q.request.actions.find(a=>a.id===(action==='reject_once'?action:'allow_once')));
  await q.done;
  const output=q.res.body.hookSpecificOutput;
  if(action==='multi')assert.equal(output.updatedInput.answers['Which?'],'A');
  else if(action==='cancel')assert.equal(output.permissionDecision,'deny');
  else assert.equal(output.decision.behavior,action==='reject_once'?'deny':'allow');
  assert.equal(cards.pending.size,0);
 }
 const unopened={id:'never-published',state:'cancelled',questionIndex:0,invalidated:true,params:{},context:{sessionId:reg.managedSessionId,runEpoch:reg.runId,terminalId:reg.terminalId},completion:{update:{sessionUpdate:'tool_call_update',toolCallId:'unopened',status:'completed'}}};
 await atomicJson(file(path.join('interactions',reg.runId,unopened.id+'.json')),unopened);
 await wait(()=>msgs.some(m=>m.params?.update?.toolCallId==='unopened'),'completion');
 assert.deepEqual(diagnostics,[]);
 assert.equal(msgs.filter(m=>m.method==='_terminal_chat/permission_resolved').length,6);
});

test('Direct MCP retires answered and unanswered cards when the replacement run fails before binding',async t=>{
 const {reg,file,run,wait,cards,msgs,diagnostics}=await directFixture(t);
 const dir=file(path.join('interactions',reg.runId));
 const context={sessionId:reg.managedSessionId,claudeSessionId:reg.sessionId,terminalId:reg.terminalId,runEpoch:reg.runId};
 for(const id of ['answered','unanswered']){
  const params={toolCall:{toolCallId:id,title:'Bash'},options:[{optionId:'once',name:'Allow once',kind:'allow_once'}]};
  await atomicJson(path.join(dir,id+'.json'),{id,context,params,questionIndex:0,state:'pending'});
 }
 await wait(()=>cards.pending.size===2,'both approval cards were published');
 const answering=cards.answer({sessionId:'host',permissionId:'permission:'+reg.runId+':answered:0',response:{behavior:'allow',selectedActionId:'once'}});
 void answering.catch(()=>{});
 await wait(()=>fs.existsSync(path.join(dir,'answered.answer')),'durable answer awaiting consumption');
 assert.equal(cards.pending.size,2);
 const binding=JSON.parse(fs.readFileSync(run.file));
 await atomicJson(run.file,{...binding,runId:randomUUID(),epoch:binding.epoch+1});
 await wait(()=>cards.pending.size===0,'old cards closed despite missing replacement registration');
 assert.equal(msgs.filter(m=>m.method==='_terminal_chat/permission_bind').length,1);
 const resolved=msgs.filter(m=>m.method==='_terminal_chat/permission_resolved').map(m=>m.params);
 assert.deepEqual(resolved.map(r=>r.requestId).sort(),['answered','unanswered']);
 assert.ok(resolved.every(r=>r.sessionId===context.sessionId&&r.runId===reg.runId&&r.questionIndex===0));
 assert.equal(cards.pending.size,0);
 assert.deepEqual(diagnostics,[]);
 await answering;
});

test('Direct MCP reports one incomplete turn and records thinking divergence without recording its contents',{timeout:55000},async t=>{
 const {root,run,reg,msgs,wait,reopen}=await directFixture(t);
 const transcript=run.event.transcript_path,stream=streamFile(root,reg.terminalId,reg.runId);
 fs.mkdirSync(path.dirname(stream),{recursive:true});
 await wait(()=>msgs.some(m=>m.params?.update?.sessionUpdate==='available_commands_update'),'menu');
 await delay(1200);
 const ids=['first','second'],turn='turn-1';
 fs.appendFileSync(stream,ids.map(id=>JSON.stringify({hook_event_name:'MessageDisplay',runId:reg.runId,session_id:reg.sessionId,turn_id:turn,message_id:id,index:0,delta:'live-'+id,final:true})).join('\n')+'\n');
 await wait(()=>msgs.some(m=>m.params?.update?.content?.text==='live-second'),'live content');
 const record=(id,content)=>({sessionId:reg.sessionId,turn_id:turn,uuid:randomUUID(),type:'assistant',message:{id,role:'assistant',content}});
 const records=[...ids.map(id=>record(id,[{type:'text',text:'canonical-'+id}])),
  record('thought',[{type:'thinking',thinking:'shown'}]),record('thought',[{type:'thinking',thinking:'private-divergence'}])];
 fs.appendFileSync(transcript,records.map(r=>JSON.stringify(r)).join('\n')+'\n');
 await wait(()=>msgs.some(m=>m.params?.id?.startsWith?.('stream-conflict-')),'conflict notice');
 const logs=()=>fs.readdirSync(root).filter(n=>n.startsWith('terminal-chat-bridge-')).map(n=>fs.readFileSync(path.join(root,n),'utf8')).join('\n');
 await wait(()=>logs().includes('thinking-snapshot-conflict'),'thinking conflict diagnostic');
 assert.equal(msgs.filter(m=>m.params?.id?.startsWith?.('stream-conflict-')).length,1);
 const body=msgs.map(m=>m.params?.update?.content?.text).filter(Boolean);
 for(const id of ids){assert.equal(body.filter(value=>value==='live-'+id).length,1);assert.ok(!body.includes('canonical-'+id));}
 assert.ok(!logs().includes('private-divergence'));
 assert.ok(!JSON.stringify(msgs).includes('private-divergence'));
 assert.ok(fs.readFileSync(transcript,'utf8').includes('canonical-first'));
 assert.equal(await notifyPermission({hook_event_name:'Notification',notification_type:'permission_prompt',session_id:reg.sessionId},{directory:root,terminalId:reg.terminalId,managedRun:reg.runId,managedAgent:reg.managedAgentId}),true);
 await wait(()=>msgs.some(m=>m.params?.message===fallbackNotice),'terminal approval notice');
 assert.match(fallbackNotice,/到终端处理/);
 assert.equal(msgs.filter(m=>m.params?.message===fallbackNotice).length,1);
 const binding=JSON.parse(fs.readFileSync(run.file));
 const noticeId='one-restart';
 await atomicJson(run.file,{...binding,notice:{id:noticeId,operationId:'finished-operation',kind:'forced-restart',text:'legacy restart wording'}});
 await wait(()=>msgs.some(m=>m.params?.id==='managed-notice-'+noticeId),'restart notice');
 const intent=()=>JSON.parse(fs.readFileSync(run.intentFile,'utf8'));
 await wait(()=>intent().noticeAck===noticeId,'persisted notice acknowledgement');
 assert.equal(msgs.find(m=>m.params?.id==='managed-notice-'+noticeId).params.message,'终端已重开，可以继续发消息。');
 const cold=await reopen();
 await cold.wait(()=>msgs.some(m=>m.params?.update?.content?.text==='canonical-second'),'cold transcript');
 for(const id of ids)assert.ok(msgs.some(m=>m.params?.update?.content?.text==='canonical-'+id));
 assert.ok(!msgs.some(m=>m.params?.message===fallbackNotice||m.params?.id==='managed-notice-'+noticeId));

});

test('Direct MCP leaves an unregistered hidden trust screen untouched',{timeout:20000},async t=>{
 const {file,msgs,wait}=await directFixture(t,{starting:true});
 await wait(()=>msgs.some(m=>m.params?.id?.startsWith?.('folder-trust-')),'hidden folder trust notice');
 await delay(3100);
 assert.equal(msgs.filter(m=>m.params?.id?.startsWith?.('folder-trust-')).length,1);
 assert.equal(fs.readFileSync(file('captures'),'utf8'),'x');
 assert.equal(fs.existsSync(file('keys'))?fs.readFileSync(file('keys'),'utf8').length:0,0,'PTY input count');
});


async function imageWorkspace(t) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'u4b-images-'));
  t.after(() => fsp.rm(dir, {recursive: true, force: true}));
  const root = path.join(dir, 'attachments');
  const input = {agentId: 'agent', messageKey: 'two-images', blocks: [imageBlock(), imageBlock('gif')]};
  const names = () => fsp.readdir(path.join(root, input.agentId));
  return {dir, root, input, names};
}

for (const [suffix, code] of [['.gif', 'EBUSY'], ['.json', 'EPERM']]) {
  test('T3-7 rolls back and retries ' + suffix + ' rename twice under one lock', async t => {
    const {dir, root, input, names} = await imageWorkspace(t);
    const faults = [];
    const fs = {...fsp, async rename(from, to) {
      if (to.endsWith(suffix) && faults.length < 2) {
        faults.push(performance.now());
        throw Object.assign(Error('injected rename contention'), {code});
      }
      await fsp.rename(from, to);
    }};
    const [saved, replay] = await Promise.all([saveImages(input, {root, fs}), saveImages(input, {root, fs})]);
    assert.equal(faults.length, 2);
    assert.ok(faults[1] - faults[0] >= 45 && performance.now() - faults[1] >= 145);
    assert.deepEqual(saved, replay);
    const files = await names();
    assert.equal(files.length, 3);
    assert.equal(files.filter(name => name.endsWith('.json')).length, 1);
    for (const [i, file] of saved.paths.entries()) {
      assert.deepEqual(await fsp.readFile(file), Buffer.from(input.blocks[i].data, 'base64'));
    }
    const writes = [], transcriptPath = path.join(dir, 'transcript.jsonl');
    await fsp.writeFile(transcriptPath, '');
    const queue = new DeliveryQueue({directory: dir, terminalId: 'terminal', runId: 'run', lifecycle: true,
      inspect: async () => ({ready: true, sessionId: 'session', transcriptPath}),
      pause: async () => {}, write: async (_id, value) => writes.push(value), emit() {}});
    queue.kick = () => {};
    t.after(() => queue.close());
    const prompt = [{type:'text', text:'图片'}];
    const packet = {prompt, messageId: input.messageKey, attachmentPaths: saved.paths};
    const [entry] = queue.enqueue(packet);
    await queue.step();
    await fsp.appendFile(transcriptPath, JSON.stringify({type:'user', sessionId:'session', uuid:'receipt', message:{content:entry.body}})+'\n');
    await queue.step();
    queue.enqueue({...packet, attachmentPaths: replay.paths});
    await queue.step();
    assert.equal(entry.state, 'delivered');
    assert.equal(queue.state.entries.length, 1);
    assert.deepEqual(writes, ['\x1b[200~'+entry.body+'\x1b[201~', '\r']);
  });
}

for (const mode of ['cancel', 'ttl', 'permanent', 'rollback', 'ambiguous']) {
  test('T3-7 does not repeat a write after ' + mode, async t => {
    const {root, input, names} = await imageWorkspace(t);
    const controller = new AbortController();
    let renames = 0;
    const fs = {...fsp, async rename(from, to) {
      ++renames;
      if (!to.endsWith('.gif')) return fsp.rename(from, to);
      if (mode === 'cancel') controller.abort(Error('cancelled'));
      if (mode === 'ttl') setTimeout(() => controller.abort(Error('expired')), 5);
      if (mode === 'ambiguous') await fsp.unlink(from);
      throw Object.assign(Error('image rename failure'), {code: mode === 'permanent' ? 'EACCES' : 'EBUSY'});
    }, async unlink(file) {
      if (mode === 'rollback') throw Object.assign(Error('rollback failure'), {code:'EPERM'});
      await fsp.unlink(file);
    }};
    await assert.rejects(saveImages(input, {root, fs, signal: controller.signal}));
    assert.equal(renames, 2);
    if (mode !== 'rollback') assert.deepEqual(await names(), []);
  });
}

test('T3-7 reconciles a committed manifest and preserves it across replay and identity conflicts', async t => {
  const {root, input, names} = await imageWorkspace(t);
  let renames = 0;
  const fs = {...fsp, async rename(from, to) {
    ++renames;
    await fsp.rename(from, to);
    if (to.endsWith('.json')) throw Object.assign(Error('lost successful rename result'), {code:'EAGAIN'});
  }};
  const first = await saveImages(input, {root, fs});
  assert.deepEqual(await saveImages(input, {root, fs}), first);
  await assert.rejects(saveImages({...input, blocks: [imageBlock('webp')]}, {root, fs}), /messageKey/);
  assert.equal(renames, 3);
  assert.equal((await names()).length, 3);
});

test('T4-3 uses image ordinals across text blocks and excludes private data from the notice', async t => {
  const {root, input} = await imageWorkspace(t);
  const source = await fsp.readFile(new URL('../../stage/terminal-chat/bridge.mjs', import.meta.url), 'utf8');
  const formatter = Function('return ('+source.slice(source.indexOf('function imageRejectionMessage('), source.indexOf('async function discardPromptImages('))+')')();
  const archivedCard = Function('directory', 'path', 'return ('+source.slice(source.indexOf('function imageDeliveryCard('), source.indexOf('const deliveryUpdate='))+')')(path.dirname(root), path);
  const file = path.join(root, 'agent', 'original.png');
  const snapshot = {status:'failed', rawInput:{messageId:'old'}, title:file, content:[]};
  const replay = body => archivedCard({findEntry:()=>({state:'unverified', body})}, snapshot);
  const sanitized = replay('旧图片\n（附图：'+file+'）');
  assert.match(sanitized.title, /图片消息送达待核实/);
  assert.ok(!JSON.stringify(sanitized).includes(file));
  assert.equal(replay('普通文字'), snapshot);
  const blocks = [];
  for (let ordinal = 1; ordinal <= 8; ++ordinal) {
    const image = imageBlock();
    if (ordinal === 2) image.mimeType = root;
    if (ordinal === 5) image.data = 'private-image-content!';
    blocks.push({type:'text', text:'文字'}, image);
  }
  for (const count of [8, 9]) {
    if (count === 9) blocks.push(imageBlock());
    const request = {...input, messageKey:'partial-'+count, blocks};
    const saved = await saveImages(request, {root});
    assert.equal(saved.paths.length, 6);
    const ordinals = count === 8 ? [2, 5] : [2, 5, 9];
    assert.deepEqual(saved.rejected.map(row => row.index), ordinals);
    assert.deepEqual(await saveImages(request, {root}), saved);
    const message = formatter(6, saved.rejected, 'partial');
    assert.match(message, /已接受 6 张图片.*其余内容会继续尝试发送.*只补发失败/);
    for (const ordinal of ordinals) assert.ok(message.includes('第 '+ordinal+' 张'));
    for (const sensitive of [root, 'private-image-content!', imageBlock().data]) assert.ok(!message.includes(sensitive));
    assert.match(formatter(0, saved.rejected, 'unsent'), /整条消息未送出/);
    assert.match(formatter(6, saved.rejected, 'verify'), /核对原消息记录/);
  }
});


function projectionFixture(t,watch=false) {
  const source=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');
  const slice=(a,b)=>{const start=source.indexOf(a),end=source.indexOf(b,start);assert.ok(start>=0&&end>start,a);return source.slice(start,end);};
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'u4b-projection-'));
  const transcriptPath=path.join(directory,'s.jsonl'),regFile=path.join(directory,'registration.json');
  fs.writeFileSync(regFile,JSON.stringify({v:1,managedAgentId:'agent',managedSessionId:'acp',terminalId:'pty',runId:'run',sessionId:'s',transcriptPath}));
  const events=[];
  const ctx={regFile,managed:{intent:{agentId:'agent'},sid:'acp'},sessionId:'acp',terminalId:'pty',runId:'run',reader:new TranscriptReader({window:Infinity}),childReader:new SubagentReader(),
    normalizer:new Normalizer(),localOutputs:new Map(),localOutputSent:new Set(),readerTasks:new Map(),
    sentTools:new Set(),interactionCompletions:new Map(),exitPlans:new Map(),inputs:new Map(),outputs:new Map(),messageIds:new Map(),version:0};
  const dependencies={directory,fs:fs,path:path,collectLocalCommandOutputs:collectLocalCommandOutputs,queueLocalOutput:queueLocalOutput,
    projectToolResult:projectToolResult,localOutputChoices:new LocalOutputChoices({directory}),log:Object.assign(()=>{},{count(){}}),
    text:(_ctx,messageId,text)=>events.push({messageId,content:{text},at:performance.now()}),update:(_ctx,event)=>events.push(event),
    notice:(_ctx,_level,message,_code,id)=>{if(!id?.startsWith('segment-'))throw Error(message);events.push({id,message});},
    observeTranscript:async()=>{},flushTools(){},flushTitle(){},projectionCursor:()=>null};
  const refresh=new Function(...Object.keys(dependencies),slice('function showLocalOutput(','const emitUpdate=')+
    slice('function publish(ctx','function registrationSessions(')+'\nreturn refresh;')(...Object.values(dependencies));
  let observed;
  const hub=new ChangeHub(async()=>{
    try{if(await refresh(ctx,{readOnly:true}))observed?.resolve();}catch(error){observed?.reject(error);}
  },{interval:1000,coalesce:20});
  if(watch)hub.watch([directory]);
  t.after(async()=>{
    await hub.close();
    for(const pending of ctx.localOutputs.values())clearTimeout(pending.timer);
    await Promise.all([ctx.reader.close(),ctx.childReader.close()]);
    fs.rmSync(directory,{recursive:true,force:true});
  });
  let seq=0;
  const put=async records=>{
    if(watch)observed=Promise.withResolvers();
    fs.appendFileSync(transcriptPath,records.map(record=>JSON.stringify({sessionId:'s',uuid:'record-'+ ++seq,...record})).join('\n')+'\n');
    const start=performance.now();
    if(watch){
      const timer=setTimeout(()=>observed.reject(Error('JSONL watcher timed out')),2000);
      try{await observed.promise;}finally{clearTimeout(timer);}
    }else assert.ok(await refresh(ctx,{readOnly:true}),'record batch was consumed');
    return start;
  };
  return {ctx,events,put,refresh:()=>refresh(ctx)};
}

for(const keepPrevious of [true,false])test('clear drains live transcript and hook tails before switching sessions, retained history '+keepPrevious,async t=>{
 const {ctx,events,refresh}=projectionFixture(t);
 const reg=JSON.parse(fs.readFileSync(ctx.regFile)),directory=path.dirname(ctx.regFile);
 const conflicts=[],stream=streamFile(directory,reg.terminalId,reg.runId);
 ctx.streaming=new Streaming({directory,terminalId:reg.terminalId,runId:reg.runId,sessionId:reg.sessionId,
  emit:event=>events.push(event),activity:{hook(){}},onConflict:event=>conflicts.push(event)});
 fs.mkdirSync(path.dirname(stream));
 fs.writeFileSync(reg.transcriptPath,'');
 await refresh();
 const hooks=(session,id,delta)=>JSON.stringify({hook_event_name:'MessageDisplay',runId:reg.runId,session_id:session,turn_id:'turn-'+session,message_id:id,index:0,delta,final:true})+'\n';
 fs.appendFileSync(stream,hooks('s','match','matched live text'));
 await refresh();
 assert.equal(events.filter(e=>e.content?.text==='matched live text').length,1);
 const write=(session,id,text)=>JSON.stringify({sessionId:session,uuid:'record-'+id,type:'assistant',turn_id:'turn-'+session,
  message:{id,role:'assistant',content:[{type:'text',text}]}})+'\n';
 const next={sessionId:'s2',transcriptPath:path.join(directory,'s2.jsonl')};
 fs.appendFileSync(reg.transcriptPath,write('s','match','matched live text')+write('s','fork','canonical old tail'));
 fs.writeFileSync(next.transcriptPath,write('s2','first','first new text'));
 fs.appendFileSync(stream,hooks('s','fork','live old tail')+hooks('s2','first','first new text'));
 fs.writeFileSync(ctx.regFile,JSON.stringify({...reg,...next,sessions:[...(keepPrevious?[reg]:[]),next]}));
 assert.ok(await refresh());
 assert.equal(events.filter(e=>e.content?.text==='matched live text').length,1);
 assert.equal(events.filter(e=>e.content?.text==='live old tail').length,1);
 assert.equal(events.filter(e=>e.content?.text==='canonical old tail').length,0);
 assert.deepEqual(conflicts.map(c=>c.sessionId),['s']);
 const nextText=events.filter(e=>e.content?.text==='first new text');
 assert.equal(nextText.length,1);
 assert.match(nextText[0].messageId,/^stream-s2:/);
 const boundary=events.findIndex(e=>e.id==='segment-1');
 assert.ok(boundary>=0&&boundary<events.indexOf(nextText[0]));
});

test('U4b JSONL results keep call ownership, native details and replay equality',async t=>{
  const {put,events}=projectionFixture(t);
  const input=(id,name,input)=>({type:'tool_use',id,name,input});
  const result=(tool_use_id,content,fields={})=>({type:'tool_result',tool_use_id,content,...fields});
  const body=(type,content,fields={})=>({type,message:{role:type,content},...fields});
  await put([body('assistant',[
    input('e','Edit',{file_path:'one',old_string:'before',new_string:'after'}),
    input('m','MultiEdit',{file_path:'two',edits:[{old_string:'a',new_string:'b'},{old_string:'c',new_string:'d'}]}),
    input('s','Bash',{command:'check'}),input('g','Grep',{pattern:'x'}),input('f','WebFetch',{url:'https://example.invalid'})
  ]),body('user',[result('e','edited')],{toolUseResult:{unifiedDiff:'@@ -9 +9 @@\n-before\n+after'}}),
    body('user',[result('s','错误 😀',{is_error:true,toolUseResult:{exit_code:17}}),result('g','found')],{toolUseResult:{tool_use_id:'g',numMatches:12,filenames:['x.txt']}}),
    body('user',[result('m','两处离散修改'),result('f','界'.repeat(5400))],{toolUseResult:{diff:'cross-call',code:500}})]);
  const tools=events.filter(e=>e.toolCallId);
  const items=[];
  const get=id=>{
    const calls=tools.filter(e=>e.toolCallId===id);
    assert.equal(calls.filter(e=>e.sessionUpdate==='tool_call').length,1);
    const u=calls.at(-1),res=toolDetailTransformer().toolCall({title:u.title,input:u.rawInput,output:u.rawOutput,content:u.content,locations:[]});
    items.push({type:'tool_call',callId:id,status:u.status,detail:res.detail,error:u.status==='failed'?u.rawOutput:null});
    return {detail:res.detail,output:u.rawOutput};
  };
  assert.deepEqual(get('e').detail,{type:'edit',filePath:'one',unifiedDiff:'@@ -9 +9 @@\n-before\n+after'});
  assert.deepEqual(get('m').detail,{type:'plain_text',label:'two',text:'两处离散修改'});
  const shell=get('s');assert.deepEqual(shell.output,{exitCode:17,message:'错误 😀'});assert.equal(shell.detail.output,'错误 😀');
  assert.equal(shell.detail.exitCode,17);
  const search=get('g');assert.deepEqual(search.output,{numMatches:12,filePaths:['x.txt']});
  assert.deepEqual(search.detail,{type:'search',query:'x',toolName:'grep',content:'found',numMatches:12,filePaths:['x.txt']});
  const fetch=get('f');assert.equal(fetch.output,undefined);
  assert.ok(fetch.detail.result.startsWith('界'.repeat(5333)+'\n…（已截断'));assert.ok(!fetch.detail.result.includes('�'));
  assert.deepEqual(missingReplay(tools,items),[]);
  items.find(i=>i.callId==='s').detail.exitCode=0;
  assert.deepEqual(missingReplay(tools,items).map(u=>u.toolCallId),['s']);
});

test('U4b local command batches publish once at rich or human boundaries and retain the bounded plain wait',async t=>{
  const {ctx,events,put}=projectionFixture(t,true);
  const command=uuid=>({type:'system',subtype:'local_command',content:'<command-name>/context</command-name>',uuid});
  const stdout={type:'system',subtype:'local_command',content:'<local-command-stdout>\x1b[31m错误 🦊\x1b[0m</local-command-stdout>'};
  const rich={type:'user',isMeta:true,message:{content:'## 🦊\n\x07**详情**'}};
  const human={type:'user',message:{content:'下一条消息'}};
  const output=id=>events.filter(e=>e.messageId==='local-output:'+id);
  const samples=[];
  for(let i=0;i<30;i++){
    const id='cmd-'+i;
    const start=await put([command(id),stdout,...(i%2?[human]:[rich])]);
    const rows=output(id);
    assert.equal(rows.length,1);
    assert.equal(rows[0].content.text,i%2?'\x60\x60\x60\n错误 🦊\n\x60\x60\x60':'## 🦊\n**详情**');
    samples.push(rows[0].at-start);
  }
  samples.sort((a,b)=>a-b);
  const p95=samples[Math.ceil(samples.length*.95)-1];
  t.diagnostic('local command JSONL-to-event P95 '+p95.toFixed(2)+' ms (30 samples)');
  assert.ok(p95<=300);
  await put([command('slow'),stdout,{type:'assistant',message:{content:[{type:'text',text:'进度'}]}}]);
  assert.equal(output('slow').length,0);assert.ok(ctx.localOutputs.has('local-output:slow'));
  await new Promise(resolve=>setTimeout(resolve,1550));
  assert.equal(output('slow').length,1);
  await put([rich]);
  assert.equal(output('slow').length,1);
});

test('U4b native patch coordinates require an owned complete hunk',()=>{
  const block={tool_use_id:'edit',content:'Changed two lines'};
  const hunk={oldStart:9,oldLines:1,newStart:9,newLines:2,lines:['-old','+new','+extra']};
  const result=(shared,count)=>projectToolResult(block,{toolUseResult:shared},count).output;
  const valid={structuredPatch:[hunk]};
  assert.deepEqual(result(valid,1),{unifiedDiff:'@@ -9,1 +9,2 @@\n-old\n+new\n+extra'});
  assert.equal(result(valid,2),undefined);
  assert.equal(result({...valid,toolUseId:'other'},1),undefined);
  assert.equal(result({structuredPatch:[{...hunk,newLines:1}]},1),undefined);
});

test('U4b result metadata aliases agree on one owner even when only one result exists',()=>{
  const block={tool_use_id:'A',content:'文本'};
  const fields=(record,count=1,extras={})=>projectToolResult({...block,...extras},record,count).output;
  assert.deepEqual(fields({tool_use_result:{exit_code:0}}),{exitCode:0});
  assert.deepEqual(fields({tool_use_result:{tool_use_id:'A',numMatches:2}},3),{numMatches:2});
  assert.deepEqual(fields({},2,{tool_use_result:{toolUseId:'A',unifiedDiff:'diff'}}),{unifiedDiff:'diff'});
  for(const count of [1,3]){
    for(const record of [
      {toolUseId:'A',tool_use_result:{tool_use_id:'B',exitCode:99}},
      {tool_use_id:'B',toolUseResult:{toolUseId:'A',exitCode:99}},
      {toolUseId:'A',tool_use_id:'B',toolUseResult:{exitCode:99}},
      {toolUseResult:{toolUseId:'A',exitCode:99},tool_use_result:{tool_use_id:'B'}},
      {tool_use_result:{toolUseID:'A',tool_use_id:'B',exitCode:99}},
    ])assert.equal(fields(record,count),undefined);
  }
  const prefix='x'.repeat(15999);
  const meta=fields({tool_use_result:{unifiedDiff:prefix+'🦊x',filePaths:['ignored']}});
  assert.equal(meta.unifiedDiff,prefix+'\n…（已截断，共 15.6 KB，完整输出请看终端）');
  assert.deepEqual(meta.filePaths,[]);assert.equal(meta.truncated,true);
});

test('U4b lookahead never promotes Markdown from beyond a human or queued message',async t=>{
  const {events,put}=projectionFixture(t);
  const command=uuid=>({uuid,type:'system',subtype:'local_command',content:'<command-name>/context</command-name>'});
  const stdout={type:'system',subtype:'local_command',content:'<local-command-stdout>original</local-command-stdout>'};
  const late={type:'user',isMeta:true,message:{content:'## unrelated'}};
  const boundaries=[
    {type:'user',origin:{kind:'human'},message:{content:[{type:'text',text:'next human'}]}},
    {type:'attachment',attachment:{type:'queued_command',origin:{kind:'human'},prompt:'queued human'}},
  ];
  for(const [i,boundary] of boundaries.entries()){
    await put([command('boundary-'+i),stdout,boundary,late]);
    const outputs=events.filter(e=>e.messageId==='local-output:boundary-'+i);
    assert.deepEqual(outputs.map(e=>e.content.text),['\x60\x60\x60\noriginal\n\x60\x60\x60']);
  }
  assert.ok(!events.some(e=>e.content?.text==='## unrelated'));
});

const bridgeSource=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');
const getSource=(text,from,to)=>{const a=text.indexOf(from),b=text.indexOf(to,a);assert.ok(a>=0&&b>a,from);return text.slice(a,b);};
const managedWorkspace=t=>{fs.mkdirSync(process.env.PASEO_HOME,{recursive:true});const root=fs.mkdtempSync(path.join(process.env.PASEO_HOME,'u4b-managed-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;};
const percentile95=samples=>[...samples].sort((a,b)=>a-b)[Math.ceil(samples.length*.95)-1];
test('U4b 首送与后台复用在途绑定，旧代际和已取消调用者无法获得绑定',async()=>{
 const owner=Object.assign(Object.create(ManagedBridge.prototype),{sid:'terminal-test',intent:{agentId:'a',activateRequest:'one'}});
 const gates=[];owner.readBinding=async({isCurrent})=>{const gate=Promise.withResolvers();gates.push(gate);await gate.promise;return isCurrent()?{runId:'r'}:null;};
 let live=true;const a=owner.binding({isCurrent:()=>live}),b=owner.binding();live=false;
 assert.equal(gates.length,1);gates[0].resolve();assert.equal(await a,null);assert.equal((await b).runId,'r');
 const old=owner.binding();owner.intent.activateRequest='two';const next=owner.binding();
 gates[1].resolve();gates[2].resolve();assert.equal(await old,null);assert.equal((await next).runId,'r');
});
test('U4b 已提交登记唤醒首送，30 组同机基线和当前桥前排队 P95',async(t)=>{
 const root=managedWorkspace(t),managed=path.join(root,'managed'),sid='terminal-bench';
 fs.mkdirSync(managed);const file=path.join(managed,sid+'.json');
 const base=execFileSync('git',['show','e59137a9:stage/terminal-chat/bridge.mjs'],{encoding:'utf8'});
 async function run(source,watch){
  const samples=[];
  const transcriptPath=path.join(root,'trace.jsonl');fs.writeFileSync(transcriptPath,'');
  for(let i=0;i<30;i++){
   fs.rmSync(file,{force:true});
   const registered={state:'running',runId:(watch?'u':'b')+i,agentId:'a',acpSessionId:sid,terminalId:'t'};
   let committed=0;
   const read=()=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file)):null;
   const owner={sid,intent:{agentId:'a'},binding:async()=>read()};
   const ctx={managed:owner},writes=[];
   const frame=()=>({ready:read()?.runId===registered.runId,sessionId:sid,transcriptPath});
   const delivery=new DeliveryQueue({directory:root,runId:registered.runId,terminalId:'t',managed:true,emit(){},inspect:frame,pause:async()=>{},
    async write(id,data){assert.equal(id,'t');assert.deepEqual(read(),registered);writes.push(data);if(writes.length===1)samples.push(performance.now()-committed);}});
   delivery.kick=()=>{};
   const pollManaged=async()=>{const b=read();if(b?.acpSessionId===sid&&b.agentId==='a')Object.assign(ctx,{bound:true,runId:b.runId,activity:{},delivery});};
   const target=vm.runInNewContext((watch?getSource(source,'function observeManagedBinding(','function watchManaged('):'')+
    getSource(source,'function promptRun(','let queue=')+'\n({readyManaged,observe:typeof observeManagedBinding==="function"?observeManagedBinding:null})',
    {setTimeout,clearTimeout,throwIfCancelled:s=>s?.throwIfAborted(),pauseControl:ms=>new Promise(r=>setTimeout(r,ms)),pollManaged,transportClosed:false,process:{env:{}},
     directory:root,fs,path,managedPath:()=>file,log(){}});
   target.observe?.(ctx);
   const timer=setTimeout(()=>{fs.writeFileSync(file+'.tmp',JSON.stringify(registered));fs.renameSync(file+'.tmp',file);committed=performance.now();},8);
   try{
    const result=await target.readyManaged(ctx);
    assert.deepEqual(JSON.parse(JSON.stringify(result.b)),registered);
    assert.equal(result.ctx.runId,read().runId);
    result.ctx.delivery.enqueue({messageId:'first',prompt:[{type:'text',text:'hello'}]});
    await result.ctx.delivery.step();
    assert.deepEqual(writes,['\x1b[200~hello\x1b[201~','\r']);
   }finally{clearTimeout(timer);ctx.bindingWatcher?.close();await delivery.close();}
  }
  return percentile95(samples);
 }
 const before=await run(base,false),after=await run(bridgeSource,true);
 t.diagnostic('30 samples baseline P95 '+before.toFixed(2)+' ms, U4b P95 '+after.toFixed(2)+' ms, reduction '+((1-after/before)*100).toFixed(1)+'%');
 assert.ok(after<=before*.5);
});
test('U4b 取消首送、二次捕获失联和场景切换均无 PTY 写入',async t=>{
 const root=managedWorkspace(t),transcriptPath=path.join(root,'trace');fs.writeFileSync(transcriptPath,'');
 for(const reason of ['cancel','disconnect','switch']){
  let count=0,writes=0;
  const q=new DeliveryQueue({directory:root,terminalId:'t',runId:reason,managed:true,pause:async()=>{},emit(){},write(){writes++;},
   inspect:async()=>{count++;if(count===2&&reason==='disconnect')throw Error('connection lost');
    if(count===1&&reason==='cancel')q.cancelQueued('已取消');
    return {ready:true,sessionId:count===2&&reason==='switch'?'new':'old',transcriptPath};}});
  q.kick=()=>{};try{q.enqueue({messageId:'m',prompt:[{type:'text',text:'hi'}]});await q.step();assert.equal(writes,0,reason);}finally{await q.close();}
 }
});
test('U4b 隐藏目录信任读屏去重，失联、运行切换及手动信任提示期间 PTY 写入均为零',async t=>{
 const root=managedWorkspace(t),sid='terminal-trust',file=path.join(root,'managed',sid+'.json');
 fs.mkdirSync(path.dirname(file));const b={state:'starting',epoch:1,runId:'one',agentId:'agent',acpSessionId:sid,workspaceId:'w',terminalId:'t'};
 fs.writeFileSync(file,JSON.stringify(b));let writes=0,captures=0,closed=0,ready=true,switchRun=false;
 const owner=Object.assign(Object.create(ManagedBridge.prototype),{directory:root,sid,runtime:{hiddenTerminal:true,url:'ws://127.0.0.1:2'},intent:{agentId:'agent'}});
 const observe=()=>({ready:ready?Promise.resolve():Promise.reject(Error('disconnected')),async close(){closed++;},client:{
  listTerminals:async()=>({terminals:[{id:'t',workspaceId:'w'}]}),async captureTerminal(id,options){captures++;assert.equal(id,'t');assert.equal(options.stripAnsi,true);
   if(switchRun)fs.writeFileSync(file,JSON.stringify({...b,runId:'two'}));
   return {lines:['Quick safety check: Is this a project you created or one you trust?','❯ 1. Yes, I trust this folder']};},
  sendTerminalInput(){writes++;}}});
 owner.waitingForFolderTrust=(binding,current)=>ManagedBridge.prototype.waitingForFolderTrust.call(owner,binding,current,observe);
 const shown=[],probe=vm.runInNewContext(getSource(bridgeSource,'async function probeDirectoryTrust(','function observeManagedBinding(')+'\nprobeDirectoryTrust',
  {transportClosed:false,displayNotice:async(_,id,level,message)=>shown.push({id,level,message}),log(){}});
 const ctx={managed:owner};
 ready=false;await probe(ctx,b);assert.equal(shown.length,0);
 ready=true;ctx.nextTrustProbe=0;switchRun=true;await probe(ctx,b);assert.equal(shown.length,0);
 fs.writeFileSync(file,JSON.stringify(b));switchRun=false;ctx.nextTrustProbe=0;
 await Promise.all([probe(ctx,b),probe(ctx,b)]);await probe(ctx,b);
 assert.equal(shown.length,1);assert.match(shown[0].message,/在终端.*claude.*手动确认信任/);assert.equal(captures,2);assert.equal(closed,3);assert.equal(writes,0);
});
test('U4b 菜单立即显示，旧 cwd 和 run 的迟到扫描无效；隐藏推荐与参数路由共用策略',async t=>{
 const pending=[],outputs=[],samples=[];
 const start=vm.runInNewContext(getSource(bridgeSource,'async function startCommandMenu(','const managedRuntime=')+'\nstartCommandMenu',
  {os:{homedir:()=>''},transportClosed:false,nativeCommands:null,log(){},notice(){},update:(_,u)=>outputs.push(u),
   discoverCommands:options=>{if(!options.cwd)return discoverCommands(options);const gate=Promise.withResolvers();pending.push(gate);return gate.promise;}});
 const ctx={sessionId:'terminal-menu',managed:{intent:{activateRequest:'g'}}};
 for(let i=0;i<30;i++){
  ctx.runId='r'+i;const begin=performance.now();await start(ctx,'cwd-'+i,true);
  assert.ok(outputs.at(-1).availableCommands.some(c=>c.name==='compact'));samples.push(performance.now()-begin);
 }
 const p95=percentile95(samples);t.diagnostic('30 samples first menu P95 '+p95.toFixed(2)+' ms');assert.ok(p95<=100);
 const wanted=await discoverCommands();pending.at(-1).resolve(wanted);await ctx.commandDiscovery;
 const count=outputs.length;for(const p of pending)p.resolve(wanted);await new Promise(setImmediate);assert.equal(outputs.length,count);
 const directory=managedWorkspace(t),native=new NativeCommands({directory,fetch:async()=>['help','fast','model','extra-usage','usage'].map(name=>({name,description:name}))});
 t.after(()=>native.close());const menus=[];
 fs.writeFileSync(path.join(directory,'中文.md'),'---\ndescription: fixture\n---\n');
 fs.writeFileSync(path.join(directory,'HELP.md'),'---\ndescription: hidden menu\n---\n');
 const fallbacks=await Promise.all([false,true].map(managed=>discoverCommands({managed,projectCommandsDir:directory})));
 for(const fallback of fallbacks)native.open(directory,{fallback,onUpdate:(_,next)=>menus.push(next)});
 await native.idle();assert.ok(menus[0].commands.some(c=>c.name==='help'));
 assert.ok(!menus[1].commands.some(c=>['help','extra-usage'].includes(c.name)));
 assert.ok(menus[1].commands.some(c=>c.name==='中文'));
 assert.ok(!menus[1].commands.some(c=>c.name==='HELP'));
 assert.equal(menus[1].commands.find(c=>c.name==='fast').input.hint,'on|off');
 assert.equal(menus[1].route('/help').destination,'menu');
});
test('U4b 中英文命令和跨块 UTF-8 描述等价，64 KiB 文件每个最多 17 次内容读',async t=>{
 const dir=managedWorkspace(t),files=['hello','你好'],description='汉'.repeat(1400),counts=[];
 for(const name of files){const head='---\ndescription: '+description+'\n';fs.writeFileSync(path.join(dir,name+'.md'),head+'#'.repeat(65536-Buffer.byteLength(head)-5)+'\n---\n');}
 const menu=await discoverCommands({projectCommandsDir:dir},{async openFile(file,mode){const fd=await fs.promises.open(file,mode),slot=counts.push(0)-1;
  return {close:()=>fd.close(),read(buf,off,len,pos){assert.ok(len<=4096);counts[slot]++;return fd.read(buf,off,len,pos);}};}});
 for(const name of files)assert.equal(menu.commands.find(c=>c.name===name).description,'送入终端 · '+description);
 assert.deepEqual(counts,[16,16]);
});

test('M1 preserves partial image acceptance through transient contention on a valid image', async t => {
  const {root, input, names} = await imageWorkspace(t);
  input.blocks.splice(1, 0, {...imageBlock(), mimeType:'image/svg+xml'});
  let gifAttempts = 0;
  const io = {...fsp, async rename(from, to) {
    if (to.endsWith('.gif') && ++gifAttempts === 1) {
      throw Object.assign(Error('temporary valid image rename contention'), {code:'EBUSY'});
    }
    return fsp.rename(from, to);
  }};
  const saved = await saveImages(input, {root, fs:io});
  assert.equal(gifAttempts, 2);
  assert.deepEqual(saved.rejected.map(row => row.index), [2]);
  assert.match(saved.rejected[0].reason, /格式/);
  assert.equal(saved.paths.length, 2);
  assert.deepEqual(await fsp.readFile(saved.paths[0]), Buffer.from(input.blocks[0].data, 'base64'));
  assert.deepEqual(await fsp.readFile(saved.paths[1]), Buffer.from(input.blocks[2].data, 'base64'));
  assert.deepEqual(await saveImages(input, {root, fs:io}), saved);
  assert.equal(gifAttempts, 2);
  assert.equal((await names()).length, 3);

  let manifestAttempts = 0;
  const invalidOnly = {...input, messageKey:'invalid-only', blocks:[input.blocks[1]]};
  const busy = {...fsp, async rename(_from, to) {
    assert.match(to, /\.json$/);
    ++manifestAttempts;
    throw Object.assign(Error('unavailable manifest'), {code:'EBUSY'});
  }};
  await assert.rejects(saveImages(invalidOnly, {root, fs:busy}), {code:'EBUSY'});
  assert.equal(manifestAttempts, 1);
  assert.equal((await names()).length, 3);
});

test('I2 settled binding reads retire before a first prompt finishes bookkeeping',async t=>{
 for(const rejected of [false,true]){
  const owner=Object.assign(Object.create(ManagedBridge.prototype),{directory:managedWorkspace(t),sid:'terminal-cold',intent:{agentId:'a',activateRequest:'open'}});
  const read=Promise.withResolvers(),book=Promise.withResolvers();let count=0;
  const file=path.join(owner.directory,'managed',owner.sid+'.json');
  await atomicJson(file,{state:'starting'});
  owner.readBinding=async({isCurrent})=>{
   if(++count===1){await read.promise;if(rejected)throw Error('first read failed');}
   assert.ok(isCurrent());return JSON.parse(await fsp.readFile(file,'utf8'));
  };
  owner.bookkeeping=()=>book.promise;
  const background=owner.binding(),prompt=owner.binding({forPrompt:true});
  const promptResult=prompt.then(value=>value,error=>error);
  if(rejected){const firstError=assert.rejects(background,/first read failed/);read.resolve();await firstError;}
  else{read.resolve();assert.equal((await background).state,'starting');}
  try{
   await atomicJson(file,{state:'running'});
   assert.equal((await owner.binding()).state,'running','watcher must re-read a committed binding');
   assert.equal(count,2);
  }finally{book.resolve();await promptResult;}
 }
});

test('I2 callers sharing one current predicate retain independent waiter lifetimes',async t=>{
 const owner=Object.assign(Object.create(ManagedBridge.prototype),{directory:managedWorkspace(t),sid:'terminal-shared',intent:{agentId:'a',activateRequest:'open'}});
 const gate=Promise.withResolvers(),isCurrent=()=>true;let count=0;
 owner.readBinding=async({isCurrent:live})=>{count++;await gate.promise;return live()?{state:'running'}:null;};
 owner.bookkeeping=async()=>{throw Error('lease failed');};
 const active=owner.binding({isCurrent});
 try{await assert.rejects(owner.binding({forPrompt:true,isCurrent}),/lease failed/);}
 finally{gate.resolve();}
 assert.deepEqual(await active,{state:'running'});assert.equal(count,1);
});

test('I3 real cold bridge keeps the discovered menu through first registration and warns once',async t=>{
 const {file,run,msgs,wait}=await directFixture(t,{starting:true,prepare(root){
  const dir=path.join(root,'.claude','commands');fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'cold-command.md'),'---\ndescription: visible before bind\n---\n');
  fs.writeFileSync(path.join(dir,'private-broken.md'),'---\ndescription: "invalid\n---\n');
 }});
 const menus=()=>msgs.filter(m=>m.params?.update?.sessionUpdate==='available_commands_update');
 const hasCustom=m=>m.params.update.availableCommands.some(c=>c.name==='cold-command');
 const warnings=()=>msgs.filter(m=>m.method==='_terminal_chat/notice'&&m.params.id.startsWith('commands-skipped-'));
 await wait(()=>menus().find(hasCustom),'custom menu before first registration');
 assert.equal(warnings().length,1);
 const b=JSON.parse(fs.readFileSync(run.file));
 assert.equal(b.state,'starting');
 const reg={v:1,managedAgentId:b.agentId,managedSessionId:b.acpSessionId,terminalId:b.terminalId,workspaceId:b.terminalWorkspaceId??b.workspaceId,
  runId:b.runId,sessionId:run.event.session_id,transcriptPath:run.event.transcript_path,cwd:b.cwd,
  sessions:[{sessionId:run.event.session_id,transcriptPath:run.event.transcript_path}],
  sessionStart:{sessionId:run.event.session_id,startId:randomUUID(),generation:1,source:'startup'}};
 await atomicJson(file('runs/'+b.runId+'.json'),reg);
 await atomicJson(file(b.terminalId+'.json'),reg);
 await atomicJson(run.file,{...b,state:'running',claudeSessionId:reg.sessionId});
 const bind=await wait(()=>msgs.find(m=>m.method==='_terminal_chat/permission_bind'&&m.params.runId===b.runId),'real permission bind after registration');
 await wait(()=>menus().some(m=>msgs.indexOf(m)>msgs.indexOf(bind)),'post-bind menu reached host');
 const sequence=menus(),first=sequence.findIndex(hasCustom);
 assert.ok(first>=0&&sequence.slice(first).every(hasCustom),'custom command disappeared after registration');
 assert.equal(warnings().length,1);
 assert.match(warnings()[0].params.id,/^commands-skipped-[0-9a-f]{64}$/);
 assert.doesNotMatch(JSON.stringify(warnings()),/private-broken/);
});

test('I3 unbound discovery is adopted once and late cwd, activation or bound-run updates are fenced',async()=>{
 for(const change of ['adopt','cwd','activate','run']){
  const ctx={sessionId:'terminal-menu',managed:{intent:{activateRequest:'opening'}}};
  if(change!=='adopt')ctx.runId='original';
  const scans=[],callbacks=[],updates=[];
  const start=vm.runInNewContext(getSource(bridgeSource,'async function startCommandMenu(','const managedRuntime=')+'\nstartCommandMenu',{
   os:{homedir:()=>''},transportClosed:false,nativeCommands:{open:(_,opts)=>{callbacks.push(opts.onUpdate);return opts.fallback;}},
   discoverCommands:opts=>{if(!opts.cwd)return discoverCommands(opts);const scan=Promise.withResolvers();scans.push(scan);return scan.promise;},
   update:(_,u)=>updates.push(u),notice(){},log(){}
  });
  await start(ctx,'first',true);
  const original=ctx.commandDiscovery,menu=await discoverCommands(),delayed={...menu,update:{sessionUpdate:'available_commands_update',availableCommands:[{name:'late',description:'old'}]}};
  if(change==='adopt'){
   ctx.runId='bound';await start(ctx,'first',true);assert.equal(scans.length,1,'first run reused active scan');
   scans[0].resolve(delayed);await original;assert.equal(ctx.commands,delayed);continue;
  }
  scans[0].resolve(menu);await original;
  if(change==='activate')ctx.managed.intent.activateRequest='new';
  if(change==='run')ctx.runId='new';
  if(change==='cwd')await start(ctx,'second',true);
  const marker=updates.length;callbacks[0](delayed.update,delayed);
  assert.equal(updates.length,marker,change);assert.notEqual(ctx.commands,delayed,change);
  if(change!=='cwd')await start(ctx,'first',true);
  assert.equal(scans.length,2,change);scans[1].resolve(menu);await ctx.commandDiscovery;
 }
});

test('I3 menu skip notice IDs are stable per session, activation and cwd without revealing paths',async()=>{
 const {createHash}=await import('node:crypto');
 const ids=[],start=vm.runInNewContext(getSource(bridgeSource,'async function startCommandMenu(','const managedRuntime=')+'\nstartCommandMenu',{
  os:{homedir:()=>''},transportClosed:false,nativeCommands:null,createHash,
  discoverCommands:async opts=>{const base=await discoverCommands();return opts.cwd?{...base,errors:[{file:'private-broken.md'}]}:base;},
  notice:(_,level,msg,code,id)=>ids.push(id),log(){},update(){}
 });
 const ctx={sessionId:'terminal-alpha',managed:{intent:{activateRequest:'a'}}};
 async function open(cwd){await start(ctx,cwd,true);await ctx.commandDiscovery;}
 await open('private-cwd-a');
 ctx.runId='r1';await open('private-cwd-a');assert.equal(ids.length,1);
 await open('private-cwd-b');
 ctx.managed.intent.activateRequest='b';await open('private-cwd-b');
 ctx.sessionId='terminal-beta';await open('private-cwd-b');
 assert.equal(new Set(ids).size,4);
 assert.ok(ids.every(id=>/^commands-skipped-[0-9a-f]{64}$/.test(id)));
});
