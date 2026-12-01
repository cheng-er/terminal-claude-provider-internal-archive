import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {EventEmitter, once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {saveImages, rollbackImages, MAX_IMAGES, MAX_IMAGE_BYTES} from '../../stage/terminal-chat/attachments.mjs';
import {cleanPromptBody} from '../../stage/terminal-chat/prompt-text.mjs';
import {DeliveryQueue, parseMessage} from '../../stage/terminal-chat/delivery.mjs';
import {Streaming, appendStream, streamFile, streamMaxBytes} from '../../stage/terminal-chat/streaming.mjs';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';

const terminalId='terminal',runId='run',sessionId='claude',sid='terminal-m1',agentId='agent';
const bridge=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');
const take=(from,to)=>{
 const start=bridge.indexOf(from),end=bridge.indexOf(to,start);
 assert.ok(start>=0&&end>start,from);
 return bridge.slice(start,end);
};
const temp=t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'v104-m1-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 return dir;
};
const png={type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII='};
const text=(value)=>({type:'text',text:value});
const auto=(id,source='peer',body='hello')=>'<paseo-system version="1" kind="agent-message" message-id="'+id+'" source-agent-id="'+source+'">\n'+body+'\n</paseo-system>';
const user=(uuid,content,timestamp,extra={})=>({type:'user',sessionId,uuid,message:{role:'user',content},timestamp:new Date(timestamp).toISOString(),...extra});
const row=(hook_event_name,fields={})=>({runId,session_id:sessionId,hook_event_name,...fields});
const writeRows=(file,...rows)=>fs.appendFileSync(file,rows.map(r=>JSON.stringify(r)+'\n').join(''));
const names=dir=>fs.existsSync(dir)?fs.readdirSync(dir):[];
async function until(check){
 for(let attempt=0;attempt<200;attempt++){
  const value=check();if(value)return value;
  await delay(10);
 }
 assert.fail('Timed out waiting for fixture state');
}

function deliveryFixture(t){
 const directory=temp(t),transcriptPath=path.join(directory,'session.jsonl'),writes=[],updates=[],logs=[];
 fs.writeFileSync(transcriptPath,'');
 let now=1000;
 const options={directory,terminalId,runId,now:()=>now,inspect:async()=>({ready:true,busy:true,sessionId,transcriptPath}),
  write:async(id,data)=>writes.push(data),emit:update=>updates.push(update),log:(...args)=>logs.push(args),pause:async()=>{},verifyMs:20};
 const queue=new DeliveryQueue(options);queue.kick=()=>{};
 t.after(()=>queue.close());
 return {directory,transcriptPath,queue,options,writes,updates,logs,setTime:value=>now=value,
  accept(record){writeRows(transcriptPath,record);return queue.displayRecord(record);},
  enqueue(id,value){return queue.enqueue({messageId:id,prompt:[text(value)]},'rpc')[0];}};
}

function bridgeFixture(t){
 const f=deliveryFixture(t),{directory,queue,logs}=f;
 const frames=[],errors=[],results=[];
 const ctx={sessionId:sid,boundAgentId:agentId,runId,delivery:queue,requests:{held:new Map()}};
 const delivery=new Activity({queue,formal:true,emit(){},log:(...args)=>logs.push(args),result:(...args)=>results.push(args),pollMs:60000});
 ctx.activity=delivery;ctx.activity.open('rpc',[],'turn');
 t.after(()=>delivery.close());
 const env={TERMINAL_CHAT_HOT_STATE_ROOT:directory};
 const make=new Function('deps',`
  const {directory,fs,path,randomUUID,saveImages,rollbackImages,MAX_IMAGES,MAX_IMAGE_BYTES,parseMessage,cleanPromptBody,log,env,frames,errors}=deps;
  const process={env,pid:1,stdout:{write:frame=>frames.push(frame)}};
  const logDiagnostic=()=>{};
  const emitDiagnostic=logDiagnostic;
  const cancelEpoch=0,transportClosed=false,retiredMirror=false,fatalExit=false,missingRecoveryNotice='missing';
  const STEER_IMAGE_TYPES=new Set(['image/png']),foregroundRecords=new Map();
  let currentPrompt;
  const promptRun=c=>c,legacyOperationBlocks=()=>false,pendingInteraction=()=>false;
  const routeCommand=()=>null,forwardNotice=()=>null,resumeGuard={intercept:()=>false};
  const acpFrame=m=>m,acpSummary=m=>m;
  const throwIfCancelled=s=>s.throwIfAborted(),failPrompt=(_ctx,id,reason)=>errors.push({id,reason});
  const holdAnswer=(c,m)=>c.requests.held.set(m.id,{request:m});
  const readyManaged=async c=>({ctx:c}),pollManaged=()=>{};
  ${take('function removeForegroundFile(', 'function clearForeground(')}
  ${take('async function handleSteer(', 'async function archiveManagedSession(')}
  ${take('async function handleSessionRequest(', "if(process.argv.includes('--terminal-chat-read-catalog'))")}
  return {handleSteer,handleSessionRequest,startForeground,finishForeground};
 `);
 const handlers=make({directory,fs,path,randomUUID,saveImages,rollbackImages,MAX_IMAGES,MAX_IMAGE_BYTES,parseMessage,cleanPromptBody,log:(...args)=>logs.push(args),env,frames,errors});
 t.after(()=>{for(const {request} of ctx.requests.held.values())handlers.finishForeground(request);});
 const steer=async(id,prompt)=>{
  await handlers.handleSteer(ctx,{sessionId:sid,expectedTurnId:'turn',clientMessageId:id,prompt},0);
  return frames.at(-1).params;
 };
 const prompt=async(messageId,promptBlocks,id=messageId)=>{
  const params={sessionId:sid,messageId,prompt:promptBlocks};
  await handlers.handleSessionRequest(ctx,{method:'session/prompt',id,params},params,0,()=>{});
 };
 return {...f,ctx,steer,prompt,handlers,errors,results,frames,files:()=>names(path.join(directory,'attachments',agentId)),
  markers:()=>names(path.join(directory,'foreground'))};
}

test('Steer and Prompt reject 19,990 Unicode code points plus an attachment and remove the image and manifest',async t=>{
 const f=bridgeFixture(t),content=[text('😀'.repeat(19990)),png];
 const result=await f.steer('steer-image-limit',content);
 assert.equal(result.accepted,false);assert.match(result.reason,/20000/);
 await f.prompt('prompt-image-limit',content);
 assert.match(f.errors.at(-1).reason,/20000/);
 assert.deepEqual(f.files(),[]);
 assert.deepEqual(f.queue.state.entries,[]);
 assert.deepEqual(f.markers(),[]);
});

test('Steer enforces the bang prefix, source limit, conversation limit and existing pause at the final queue gate',async t=>{
 const f=bridgeFixture(t);
 const bang=await f.steer('bang',[text('!'+'😀'.repeat(19999))]);
 assert.equal(bang.accepted,false);assert.match(bang.reason,/20000/);
 const config=path.join(f.directory,'terminal-chat-runtime.json');
 fs.writeFileSync(config,JSON.stringify({sourceLimit:1,conversationLimit:10}));
 assert.equal((await f.steer('peer-1',[text(auto('peer-1'))])).accepted,true);
 await f.queue.step();f.setTime(1100);await f.queue.step();
 assert.equal(f.queue.findEntry('peer-1').state,'unverified');
 assert.equal((await f.steer('peer-1',[text(auto('peer-1'))])).accepted,true);
 for(const [id,source] of [['source-limit','peer'],['paused','other']]){
  const result=await f.steer(id,[text(auto(id,source)),png]);
  assert.equal(result.accepted,false);assert.equal(result.reason,'频率保护');assert.deepEqual(f.files(),[]);
 }
 f.enqueue('reset','human reset');
 fs.writeFileSync(config,JSON.stringify({sourceLimit:10,conversationLimit:1}));
 assert.equal((await f.steer('initial-conversation',[text(auto('initial-conversation','another'))])).accepted,true);
 const result=await f.steer('conversation-limit',[text(auto('conversation-limit','different')),png]);
 assert.equal(result.accepted,false);assert.equal(result.reason,'频率保护');assert.deepEqual(f.files(),[]);
 assert.deepEqual(f.queue.state.entries.map(e=>e.id),['peer-1','reset','initial-conversation']);
});

test('Prompt retry reattaches writing and delivered entries without pasting a second time',async t=>{
 const f=bridgeFixture(t),messageId='retry',body='send exactly once';
 const pasted=Promise.withResolvers(),resume=Promise.withResolvers();
 f.queue.pause=()=>{pasted.resolve();return resume.promise;};
 await f.prompt(messageId,[text(body)],'original');
 const original=f.queue.findEntry(messageId),step=f.queue.step();
 const retry=async state=>{
  assert.equal(original.state,state);
  await f.prompt(messageId,[text(body)],state);
  assert.deepEqual(f.errors,[]);
  assert.equal(f.ctx.activity.active.id,state);
  assert.deepEqual(f.ctx.activity.active.entries,[messageId]);
  assert.equal(f.queue.state.entries.length,1);
  assert.equal(f.queue.findEntry(messageId),original);
 };
 try{
  await Promise.race([pasted.promise,step.then(()=>assert.fail('Original prompt did not reach its write delay'))]);
  await retry('writing');
 }finally{resume.resolve();await step;}
 assert.equal(f.accept(user('receipt-retry',body,1001)),original);
 await retry('delivered');
 await f.queue.step();
 assert.deepEqual(f.writes,['\x1b[200~'+body+'\x1b[201~','\r']);
});

test('Steer rejects an entire batch if a later block is limited',async t=>{
 const f=bridgeFixture(t);
 fs.writeFileSync(path.join(f.directory,'terminal-chat-runtime.json'),JSON.stringify({sourceLimit:1}));
 const result=await f.steer('batch',[text(auto('first')+'\n'+auto('second'))]);
 assert.equal(result.accepted,false);assert.equal(result.reason,'频率保护');
 assert.deepEqual(f.queue.state.entries,[]);assert.deepEqual(f.queue.state.rate.events,[]);
 assert.equal(f.updates.filter(u=>u.params?.id?.startsWith('rate-')).length,1);
});

for(const syscall of ['writeFileSync','renameSync'])test('ENOSPC in '+syscall+' rolls back queue, rate and image across retry and restart',async t=>{
 const f=bridgeFixture(t),original=fs[syscall],before=structuredClone(f.queue.state);
 let injected=false;
 fs[syscall]=function(file,...args){
  if(!injected&&String(file).startsWith(f.queue.file+'.')&&String(file).endsWith('.tmp')){
   injected=true;
   if(syscall==='writeFileSync')original.call(this,file,'partial');
   throw Object.assign(Error('disk full'),{code:'ENOSPC'});
  }
  return original.call(this,file,...args);
 };
 let result;
 try{result=await f.steer('disk-full',[text(auto('disk-full')),png]);}finally{fs[syscall]=original;}
 assert.equal(injected,true);assert.equal(result.accepted,false);assert.match(result.reason,/保存消息队列/);
 assert.deepEqual(f.queue.state,before);assert.deepEqual(f.files(),[]);
 assert.deepEqual(names(path.dirname(f.queue.file)),[]);assert.deepEqual(f.updates,[]);
 await f.queue.step();
 const restarted=new DeliveryQueue(f.options);t.after(()=>restarted.close());
 await restarted.step();assert.deepEqual(restarted.state,before);assert.deepEqual(f.writes,[]);
 assert.equal((await f.steer('disk-full',[text(auto('disk-full')),png])).accepted,true);
 assert.equal(f.queue.state.entries.length,1);
});

test('persisted acceptance survives delivery card/save and Activity.append faults for Steer and Prompt',async t=>{
 const f=bridgeFixture(t),save=f.queue.save.bind(f.queue);
 let commits=0,failAfter=1;
 f.queue.save=()=>{if(++commits>failAfter)throw Error('card persistence unavailable');save();};
 f.ctx.activity.append=()=>{throw Error('steer projection unavailable');};
 const result=await f.steer('already-committed',[text('steer with image'),png]);
 assert.equal(result.accepted,true);
 const first=JSON.parse(fs.readFileSync(f.queue.file,'utf8')).entries[0];
 assert.equal(first.state,'queued');assert.ok(fs.existsSync(first.attachmentPaths[0]));
 failAfter=commits+1;
 f.queue.card=()=>{throw Error('prompt projection unavailable');};
 await f.prompt('prompt-committed',[text('prompt with image'),png]);
 assert.deepEqual(f.errors,[]);
 const second=JSON.parse(fs.readFileSync(f.queue.file,'utf8')).entries.find(e=>e.id==='prompt-committed');
 assert.equal(second.state,'queued');assert.ok(fs.existsSync(second.attachmentPaths[0]));
 assert.ok(f.logs.some(([name])=>name==='steer-projection-error'));
 assert.ok(f.logs.some(([name])=>name==='activity-projection-error'));
});

function turnFixture(t){
 const f=deliveryFixture(t),results=[],failures=[],lifecycle=[];
 const activity=new Activity({queue:f.queue,formal:true,pollMs:60000,now:f.options.now,emit(){},lifecycle:e=>lifecycle.push(e),
  result:(...args)=>results.push(args),fail:(...args)=>failures.push(args)});
 const streaming=new Streaming({...f.options,activity,emit(){}});
 t.after(()=>activity.close());
 const append=(...rows)=>rows.reduce((promise,event)=>promise.then(()=>appendStream(f.directory,terminalId,runId,event)),Promise.resolve());
 const accept=r=>{const entry=f.accept(r);activity.record(r);streaming.transcript(r);return entry;};
 const send=async(id,initial)=>{
  const e=f.enqueue(id,id);
  if(initial)activity.open('rpc',[e],'turn');else activity.append([e]);
  await f.queue.step();
  assert.equal(e.state,'verifying');
  return e;
 };
 const deliver=(id,time)=>assert.equal(accept(user('receipt-'+id,id,time))?.id,id);
 return {...f,activity,streaming,results,failures,lifecycle,append,accept,send,deliver};
}

test('Stop(A) cached at poll receipt cannot finish B confirmed during the awaited transcript refresh',async t=>{
 const f=turnFixture(t);
 await f.send('A',true);await f.append(row('UserPromptSubmit',{turn_id:'a',receivedAt:1000}));f.streaming.poll();
 f.deliver('A',1001);await f.send('B');
 await f.append(row('Stop',{turn_id:'a'}));f.streaming.poll();
 assert.equal(f.streaming.lifecycle.length,1);
 await Promise.resolve().then(()=>f.deliver('B',1003));
 f.streaming.drainLifecycle();
 assert.ok(f.activity.active);assert.deepEqual(f.results,[]);
 await f.append(row('UserPromptSubmit',{turn_id:'b',receivedAt:1002}),row('Stop',{turn_id:'b'}),row('Stop',{turn_id:'b'}));
 f.streaming.poll();f.streaming.drainLifecycle();
 assert.equal(f.activity.active,null);assert.deepEqual(f.results,[['rpc','end_turn']]);
});

test('Stop with the same turn_id still finishes a turn that absorbed a steered follow-up without a second UserPromptSubmit',async t=>{
 const f=turnFixture(t);
 await f.send('A',true);await f.append(row('UserPromptSubmit',{turn_id:'same-turn',receivedAt:1000}));f.streaming.poll();
 f.deliver('A',1001);
 await f.send('B');
 f.deliver('B',1002);
 f.accept(user('stale-a-interrupt','[Request interrupted by user]',1001,{turn_id:'same-turn'}));
 assert.ok(f.activity.active);assert.deepEqual(f.results,[]);
 await f.append(row('Stop',{turn_id:'same-turn'}));
 f.streaming.poll();f.streaming.drainLifecycle();
 assert.equal(f.activity.active,null);assert.deepEqual(f.results,[['rpc','end_turn']]);
});

test('interruption follows transcript ancestry and the latest hook/receipt boundary, including real cancellation',async t=>{
 const f=turnFixture(t);
 await f.send('A',true);f.activity.hook(row('UserPromptSubmit',{turn_id:'a',receivedAt:1000}));f.deliver('A',1001);
 await f.send('B');
 f.activity.hook(row('UserPromptSubmit',{turn_id:'b',receivedAt:1002}));
 f.accept(user('late-a','[Request interrupted by user]',1001));
 assert.ok(f.activity.active);
 f.deliver('B',1003);
 f.accept(user('a-branch-late','[Request interrupted by user]',1010,{parentUuid:'receipt-A'}));
 assert.ok(f.activity.active);
 f.accept(user('b-interrupt','[Request interrupted by user]',1011,{parentUuid:'receipt-B'}));
 assert.deepEqual(f.results,[['rpc','cancelled']]);
 await f.send('C',true);f.activity.hook(row('UserPromptSubmit',{turn_id:'c',receivedAt:1012}));f.deliver('C',1013);
 f.accept(user('c-interrupt','[Request interrupted by user]',1014));
 assert.deepEqual(f.results,[['rpc','cancelled'],['rpc','cancelled']]);
});

test('local stdout and autonomous main-chain completion still close their own turns',async t=>{
 const f=turnFixture(t),e=f.enqueue('command','/cost');
 f.activity.open('rpc',[e],'turn');
 e.state='delivered';f.queue.state.recordMap.command='command';
 f.activity.record({type:'system',subtype:'local_command',uuid:'command',sessionId,content:'<command-name>/cost</command-name>'});
 f.activity.record({type:'system',sessionId,content:'<local-command-stdout>done</local-command-stdout>'});
 assert.deepEqual(f.results,[['rpc','end_turn']]);
 f.activity.recover({pending:true,turnId:'autonomous',at:1},{busy:true});
 f.activity.record({type:'assistant',isSidechain:true,message:{stop_reason:'end_turn'}});
 assert.ok(f.activity.external);
 f.activity.record({type:'assistant',message:{stop_reason:'end_turn'}});
 assert.deepEqual(f.lifecycle.map(e=>e.state),['started','completed']);
});

async function child(code,...args){
 const proc=spawn(process.execPath,['--input-type=module','-e',code,...args],{windowsHide:true,stdio:['ignore','ignore','pipe']});
 let stderr='';proc.stderr.setEncoding('utf8').on('data',chunk=>stderr+=chunk);
 const [exit]=await once(proc,'close');
 assert.equal(exit,0,stderr);
 return proc.pid;
}

test('cross-process stream rotation recovers a dead lock and preserves the committed Stop',async t=>{
 const directory=temp(t),file=streamFile(directory,terminalId,runId);
 await appendStream(directory,terminalId,runId,row('MessageDisplay',{delta:'x'.repeat(streamMaxBytes)}));
 await appendStream(directory,terminalId,runId,row('Stop',{turn_id:'old-stop'}));
 fs.appendFileSync(file,'x'.repeat(streamMaxBytes)+'\n');
 const dead=await child('');
 fs.writeFileSync(file+'.write.lock',JSON.stringify({pid:dead,token:randomUUID()}));
 const module=new URL('../../stage/terminal-chat/streaming.mjs',import.meta.url).href;
 const writer='import {appendStream} from '+JSON.stringify(module)+'; await appendStream(process.argv[1],"terminal","run",{runId:"run",hook_event_name:"UserPromptSubmit",turn_id:process.argv[2]});';
 await Promise.all([child(writer,directory,'a'),child(writer,directory,'b')]);
 assert.match(fs.readFileSync(file+'.1','utf8'),/"turn_id":"old-stop"/);
 const submissions=fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line).turn_id);
 assert.deepEqual(submissions.sort(),['a','b']);
 assert.ok(names(path.dirname(file)).every(name=>!name.includes('.write.lock')));
});

async function stressStreamWriters(directory,paddingBytes){
 fs.mkdirSync(directory,{recursive:true});
 const workers=[0,1,2,3],perWorker=150;
 const streamingModule=new URL('../../stage/terminal-chat/streaming.mjs',import.meta.url).href;
 const writer=`
  import fs from 'node:fs';
  import path from 'node:path';
  import {setTimeout as delay} from 'node:timers/promises';
  import {appendStream} from ${JSON.stringify(streamingModule)};
  const [directory,worker]=process.argv.slice(1),workers=${JSON.stringify(workers)};
  const ready=id=>path.join(directory,'ready-'+id);
  fs.writeFileSync(ready(worker),'');
  const deadline=performance.now()+12000;
  while(!workers.every(id=>fs.existsSync(ready(id)))){
   if(performance.now()>=deadline)throw Error('Concurrent writers did not reach the start barrier');
   await delay(10);
  }
  const delta='x'.repeat(${paddingBytes});
  for(let seq=0;seq<${perWorker};seq++){
   const hook_event_name=seq===${perWorker-1}?'Stop':'MessageDisplay';
   await appendStream(directory,${JSON.stringify(terminalId)},${JSON.stringify(runId)},{worker:Number(worker),seq,hook_event_name,delta});
  }
 `;
 const outcomes=await Promise.allSettled(workers.map(id=>child(writer,directory,String(id))));
 const failures=outcomes.filter(result=>result.status==='rejected');
 assert.equal(failures.length,0,failures.map(result=>String(result.reason)).join('\n'));
 const file=streamFile(directory,terminalId,runId),rotated=file+'.1';
 assert.equal(fs.existsSync(rotated),paddingBytes>0);
 const events=(paddingBytes?[rotated,file]:[file]).flatMap(source=>fs.readFileSync(source,'utf8').trimEnd().split('\n').map(JSON.parse));
 assert.equal(events.length,600);
 assert.deepEqual(new Set(events.map(e=>e.worker+':'+e.seq)),new Set(workers.flatMap(id=>Array.from({length:perWorker},(_,seq)=>id+':'+seq))));
 const stops=events.filter(e=>e.hook_event_name==='Stop');
 assert.deepEqual(stops.map(e=>e.worker).sort(),workers);
 assert.ok(stops.every(e=>e.seq===perWorker-1));
}

test('Windows four-process stream appends preserve all 600 rows and four Stops in three rounds without rotation',{skip:process.platform!=='win32'},async t=>{
 const root=temp(t);
 for(let round=0;round<3;round++)await stressStreamWriters(path.join(root,String(round)),0);
});

test('Windows four-process stream appends preserve all 600 rows and four Stops across rotation',{skip:process.platform!=='win32'},async t=>{
 await stressStreamWriters(temp(t),12*1024);
});

test('appendStream recovers stale empty and corrupt write locks and releases only its own lock',async t=>{
 const directory=temp(t),file=streamFile(directory,terminalId,runId),lock=file+'.write.lock';
 fs.mkdirSync(path.dirname(file));
 for(const [turn,content] of [['empty',''],['corrupt','{"pid":']]){
  fs.writeFileSync(lock,content);
  const expired=new Date(Date.now()-20000);
  fs.utimesSync(lock,expired,expired);
  await appendStream(directory,terminalId,runId,row('Stop',{turn_id:turn}));
  assert.ok(names(path.dirname(file)).every(name=>!name.includes('.write.lock')));
 }
 const append=fs.appendFileSync,replacement={pid:process.pid,token:randomUUID()};
 fs.appendFileSync=(target,...args)=>{
  append(target,...args);
  if(target===file){fs.unlinkSync(lock);fs.writeFileSync(lock,JSON.stringify(replacement));}
 };
 try{await appendStream(directory,terminalId,runId,row('Stop',{turn_id:'replacement'}));}
 finally{fs.appendFileSync=append;}
 assert.deepEqual(JSON.parse(fs.readFileSync(lock,'utf8')),replacement);
 const turns=fs.readFileSync(file,'utf8').trim().split('\n').map(line=>JSON.parse(line).turn_id);
 assert.deepEqual(turns,['empty','corrupt','replacement']);

 const errorFile=streamFile(directory,terminalId,'failed-write'),unlink=fs.unlinkSync;
 const writeError=Object.assign(Error('fixture stream write failed'),{code:'ENOSPC'});
 const cleanupError=Object.assign(Error('fixture lock cleanup failed'),{code:'EIO'});
 fs.appendFileSync=(target,...args)=>{if(target===errorFile)throw writeError;return append(target,...args);};
 fs.unlinkSync=target=>{if(target===errorFile+'.write.lock')throw cleanupError;return unlink(target);};
 try{await assert.rejects(appendStream(directory,terminalId,'failed-write',row('Stop')),error=>error===writeError);}
 finally{fs.appendFileSync=append;fs.unlinkSync=unlink;}
});

test('stream offset remains physical through short reads, an invalid UTF-8 byte and a half line',async t=>{
 const directory=temp(t),seen=[];
 const stream=new Streaming({directory,terminalId,runId,activity:{hook:e=>seen.push(e)},emit(){}});
 const file=stream.file;fs.mkdirSync(path.dirname(file));
 const stop=Buffer.from(JSON.stringify(row('Stop',{turn_id:'current'}))+'\n');
 const corrupt=Buffer.from([0xff,10]);
 fs.writeFileSync(file,Buffer.concat([corrupt,stop.subarray(0,stop.length-8)]));
 const original=fs.readSync;
 fs.readSync=function(fd,b,offset,length,position){return original.call(this,fd,b,offset,Math.min(length,7),position);};
 try{
  stream.poll();stream.drainLifecycle();assert.equal(stream.offset,corrupt.length);assert.deepEqual(seen,[]);
  fs.appendFileSync(file,stop.subarray(stop.length-8));
  stream.poll();stream.drainLifecycle();assert.equal(stream.offset,corrupt.length+stop.length);
  stream.poll();stream.drainLifecycle();assert.deepEqual(seen.map(e=>e.turn_id),['current']);
 }finally{fs.readSync=original;}
});

test('cold reconnect consumes the matching .1 tail across a temporary absence of the current stream',async t=>{
 const directory=temp(t),file=streamFile(directory,terminalId,runId),seen=[];
 const make=()=>new Streaming({directory,terminalId,runId,activity:{hook:e=>seen.push(e)},emit(){}});
 await appendStream(directory,terminalId,runId,row('UserPromptSubmit',{turn_id:'first'}));
 const previous=make();previous.poll();previous.save();seen.length=0;
 writeRows(file,row('Stop',{turn_id:'first'}));
 fs.renameSync(file,file+'.1');
 const resumed=make();resumed.poll();resumed.drainLifecycle();
 assert.deepEqual(seen.map(e=>e.hook_event_name),['Stop']);
 await appendStream(directory,terminalId,runId,row('UserPromptSubmit',{turn_id:'second'}));
 resumed.poll();resumed.drainLifecycle();
 assert.deepEqual(seen.map(e=>e.hook_event_name),['Stop','UserPromptSubmit']);
 assert.equal(resumed.recoveryActivity().pending,true);
});

const display=(id,fields={})=>row('MessageDisplay',{turn_id:id,message_id:id,index:0,delta:'chunk',final:false,...fields});

test('historical and child partials do not block a parent Stop, while a same-turn incomplete chunk has a bounded grace',async t=>{
 const f=turnFixture(t);
 await f.append(row('UserPromptSubmit',{turn_id:'old'}),display('old'),row('UserPromptSubmit',{turn_id:'parent'}),
  display('parent',{agent_id:'child'}),row('Stop',{turn_id:'parent',agent_id:'child'}),row('SubagentStop',{turn_id:'parent'}),
  row('Stop',{turn_id:'parent'}));
 f.streaming.poll();f.streaming.drainLifecycle();
 assert.deepEqual(f.lifecycle.map(e=>e.state),['started','completed']);
 await f.append(row('UserPromptSubmit',{turn_id:'new'}),display('new'),row('Stop',{turn_id:'new'}));
 f.streaming.poll();f.streaming.drainLifecycle();assert.ok(f.activity.external);
 f.streaming.lifecycle[0].pendingUntil=0;
 f.streaming.drainLifecycle();assert.equal(f.activity.external,null);
});

test('StopFailure drains only the corresponding main-chain streaming scope',async t=>{
 const f=turnFixture(t);
 await f.append(row('UserPromptSubmit',{turn_id:'old'}),display('old'),row('UserPromptSubmit',{turn_id:'b'}),
  display('b'),display('b',{agent_type:'worker'}),row('StopFailure',{turn_id:'b'}));
 f.streaming.poll();f.streaming.drainLifecycle();
 assert.deepEqual(f.lifecycle.map(e=>e.state),['started','failed']);
 const messages=[...f.streaming.messages.values()];
 assert.deepEqual(messages.map(m=>!!m.failed),[false,true,false]);
});

function managedRegistration(directory){
 const workspaceId='workspace',reg={terminalId,runId,sessionId,workspaceId,managedSessionId:sid,managedAgentId:agentId};
 fs.mkdirSync(path.join(directory,'managed'));
 fs.writeFileSync(path.join(directory,'managed',sid+'.json'),JSON.stringify({terminalId,runId,workspaceId,acpSessionId:sid,agentId}));
 fs.writeFileSync(path.join(directory,terminalId+'.json'),JSON.stringify(reg));
 return reg;
}

test('hook ingress preserves string agent IDs/types and never translates a SubagentStop',async t=>{
 const directory=temp(t);
 managedRegistration(directory);
 const handler=createHookHandler({directory,interactions:{}});
 for(const [name,agent_id,agent_type,status] of [['Stop','agent-7','worker',200],['StopFailure',7,{},200],['SubagentStop','worker',undefined,404]]){
  const req={method:'POST',url:'/terminal-chat/'+name,headers:{'x-paseo-terminal-id':terminalId},
   async *[Symbol.asyncIterator](){yield JSON.stringify({hook_event_name:name,session_id:sessionId,agent_id,agent_type});}};
  const res={writeHead(status){this.status=status;return this;},end(){}};
  await handler(req,res);assert.equal(res.status,status);
 }
 const events=fs.readFileSync(streamFile(directory,terminalId,runId),'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(events.map(e=>[e.hook_event_name,e.agent_id,e.agent_type]),[['Stop','agent-7','worker'],['StopFailure',undefined,undefined]]);
});

test('unverified open tail reads only appended bytes, skips redundant saves and accepts a late exact receipt after clock rollback',async t=>{
 const f=deliveryFixture(t),e=f.enqueue('late','A\u200BB');await f.queue.step();
 f.setTime(1100);await f.queue.step();assert.equal(e.state,'unverified');
 let bytes=0,appended=0,saves=0;
 const read=fs.readSync,save=f.queue.save.bind(f.queue);
 fs.readSync=function(...args){const count=read.apply(this,args);bytes+=count;return count;};
 f.queue.save=()=>{saves++;save();};
 try{
  for(let i=0;i<80;i++){
   const rows=[{type:'assistant',sessionId,message:{content:[{type:'tool_use',input:'x'.repeat(2000)}]}},user('unrelated-'+i,'different',1110)];
   appended+=Buffer.byteLength(rows.map(r=>JSON.stringify(r)+'\n').join(''));
   writeRows(f.transcriptPath,...rows);
   assert.equal(f.queue.displayRecord(rows[1]),undefined);
  }
  assert.ok(bytes<=appended+1,{bytes,appended});assert.equal(saves,0);
  f.setTime(900);
  assert.equal(f.accept(user('early-weak','AB',900)),undefined);
  assert.equal(e.state,'unverified');
  assert.equal(f.accept(user('late-exact',e.body,901)),e);
  assert.equal(e.state,'delivered');
 }finally{fs.readSync=read;}
});

test('an unverified receipt can also reconcile through an explicit queue step',async t=>{
 const f=deliveryFixture(t),e=f.enqueue('step-late','late');await f.queue.step();
 f.setTime(1100);await f.queue.step();assert.equal(e.state,'unverified');
 writeRows(f.transcriptPath,user('late','late',1101));
 await f.queue.step();
 assert.equal(e.state,'delivered');assert.equal(e.recordId,'late');
});

test('unverified growth cache rechecks same-size rewrites and rejects a truncation',async t=>{
 const f=deliveryFixture(t),e=f.enqueue('late','raw');await f.queue.step();
 f.setTime(1100);await f.queue.step();
 const unrelated=user('old','xxx',1101),exact=user('new','raw',1101);
 assert.equal(f.accept(unrelated),undefined);
 fs.writeFileSync(f.transcriptPath,JSON.stringify(exact)+'\n');
 fs.utimesSync(f.transcriptPath,new Date(0),new Date(0));
 assert.equal(f.queue.displayRecord(exact),e);
 const second=f.enqueue('second','other');await f.queue.step();
 f.setTime(1200);await f.queue.step();
 assert.equal(second.state,'unverified');
 f.accept(user('long','unrelated content',1201));fs.truncateSync(f.transcriptPath,second.startOffset);
 assert.equal(f.queue.displayRecord(user('trigger','other',1202)),undefined);
 assert.equal(second.transcriptInvalidated,true);
});

function questionFixture(t,options={}){
 const directory=temp(t),reg=managedRegistration(directory);
 const hook=new HookInteractions({directory,pollMs:10,recover:false,...options});
 t.after(()=>hook.close());
 const req=Object.assign(new EventEmitter(),{complete:true,socket:new EventEmitter()});
 const res=Object.assign(new EventEmitter(),{
  writeHead(status){this.status=status;},
  end(body){this.body=body;this.writableFinished=true;this.emit('finish');},
 });
 const close=()=>{res.destroyed=true;req.socket.destroyed=true;req.socket.emit('close');res.emit('close');};
 const question={hook_event_name:'PreToolUse',session_id:sessionId,tool_name:'AskUserQuestion',tool_input:{questions:[{question:'Choose',options:[{label:'A'},{label:'B'}]}]}};
 const start=(receivedAt=Date.now())=>hook.handle(req,res,question,reg,receivedAt);
 const dir=path.join(directory,'interactions',runId);
 const rows=()=>names(dir).filter(name=>name.endsWith('.json')).map(name=>JSON.parse(fs.readFileSync(path.join(dir,name),'utf8')));
 return {directory,hook,req,res,close,start,rows,dir};
}

test('AskUserQuestion installs disconnect handling before readiness and first pending write',async t=>{
 const beforeReady=questionFixture(t),ready=Promise.withResolvers();
 beforeReady.hook.ready=ready.promise;
 const waiting=beforeReady.start();beforeReady.close();await waiting;ready.resolve();
 assert.equal(beforeReady.hook.active.size,0);assert.deepEqual(beforeReady.rows(),[]);
 assert.equal(beforeReady.res.listenerCount('close'),0);
 const during=questionFixture(t),started=Promise.withResolvers(),release=Promise.withResolvers(),rename=fsp.rename;
 fsp.rename=async(from,to)=>{if(path.dirname(to)===during.dir){started.resolve();await release.promise;}return rename(from,to);};
 try{
  const handler=during.start();await started.promise;
  const [controller]=during.hook.active;assert.equal(controller.deadline-Date.now()>1790000,true);
  during.close();await handler;assert.equal(during.hook.active.size,0);
  release.resolve();
  await until(()=>during.rows().some(r=>r.state==='cancelled'));
  assert.ok(during.rows().every(r=>r.state!=='pending'));
 }finally{release.resolve();fsp.rename=rename;}
});

test('AskUserQuestion first mailbox failure releases the controller and removes temporary files',async t=>{
 const f=questionFixture(t),write=fsp.writeFile;
 fsp.writeFile=async(file,...args)=>{
  if(path.dirname(file)===f.dir){await write(file,'partial');throw Object.assign(Error('disk full'),{code:'ENOSPC'});}
  return write(file,...args);
 };
 try{await assert.rejects(f.start(),{code:'ENOSPC'});}finally{fsp.writeFile=write;}
 assert.equal(f.hook.active.size,0);assert.deepEqual(names(f.dir),[]);assert.equal(f.res.listenerCount('close'),0);
});

test('AskUserQuestion still sends the chosen answer through the managed hook',async t=>{
 const f=questionFixture(t);
 const handler=f.start();
 const [request]=await until(()=>f.rows().length&&f.rows());
 assert.equal(request.state,'pending');
 const {id,context,questionIndex,params}=request;
 await fsp.writeFile(path.join(f.dir,id+'.answer'),JSON.stringify({id,context,ownerToken:request.owner.token,questionIndex,
  response:{outcome:{outcome:'selected',optionId:params.options[1].optionId}}}));
 await handler;
 assert.deepEqual(JSON.parse(f.res.body).hookSpecificOutput.updatedInput.answers,{Choose:'B'});
 assert.equal(f.rows()[0].state,'answered');assert.equal(f.hook.active.size,0);
});

test('AskUserQuestion deadline settles without leaking the active controller',async t=>{
 const f=questionFixture(t,{hookTimeoutSeconds:5.25});
 await f.start();assert.equal(f.res.status,200);assert.equal(f.hook.active.size,0);
 assert.equal(f.rows()[0]?.state,'expired');assert.equal(f.rows()[0]?.httpFinished,true);
});

test('AskUserQuestion disconnect converges while a registration check is stalled',async t=>{
 const f=questionFixture(t),read=fsp.readFile,checking=Promise.withResolvers(),release=Promise.withResolvers();
 fsp.readFile=async(file,...args)=>{
  if(file===path.join(f.directory,terminalId+'.json')){checking.resolve();await release.promise;}
  return read(file,...args);
 };
 try{
  const handler=f.start();await checking.promise;assert.equal(f.rows()[0].state,'pending');
  f.close();
  assert.equal(await Promise.race([handler.then(()=>true),delay(1000,false)]),true);
  assert.equal(f.hook.active.size,0);assert.equal(f.rows()[0].state,'cancelled');assert.equal(f.rows()[0].invalidated,true);
 }finally{release.resolve();fsp.readFile=read;}
});

test('managed autonomous lifecycle and pre-reopen Prompt work publish and clear busy markers',async t=>{
 const f=bridgeFixture(t),{ctx,handlers}=f;
 const create=new Function('Activity','ctx','startForeground','finishForeground',`
  const formal=false,activeCallback=(_ctx,cb)=>cb,guardedUpdate=()=>{},result=()=>{},send=()=>{},log=()=>{};
  ${take(' ctx.activity=new Activity(', ' ctx.activity.trackRecoveredDelivery();')}
 `);
 const previous=ctx.activity;t.after(()=>ctx.activity.close());
 ctx.delivery.managed=true;
 create(Activity,ctx,handlers.startForeground,handlers.finishForeground);
 ctx.activity.recover({pending:true,turnId:'autonomous',at:1},{busy:true});
 assert.equal(f.markers().length,1);
 ctx.activity.hook(row('Stop'));
 assert.deepEqual(f.markers(),[]);
 await previous.close();
 const binding=Promise.withResolvers(),entered=Promise.withResolvers();
 ctx.managed={runtime:{},binding(){entered.resolve();return binding.promise;},async hasPendingOptions(){return false;},async finishPrompt(){}};
 const pending=f.prompt('preparation',[text('visible busy'),png]);
 await entered.promise;
 assert.equal(f.markers().length,1);assert.deepEqual(f.files(),[]);
 binding.resolve({state:'running'});
 await pending;
 assert.ok(ctx.requests.held.has('preparation'));assert.equal(f.markers().length,1);
 handlers.startForeground(ctx);handlers.startForeground(ctx);
 assert.equal(f.markers().length,1);
 handlers.finishForeground(ctx.requests.held.get('preparation').request);
 assert.equal(f.markers().length,1);
 handlers.finishForeground(ctx);
 assert.deepEqual(f.markers(),[]);
});
