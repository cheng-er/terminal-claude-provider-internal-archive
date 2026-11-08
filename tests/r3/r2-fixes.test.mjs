import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {spawn} from 'node:child_process';
import {terminalState,DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {Streaming,streamFile} from '../../stage/terminal-chat/streaming.mjs';
import {startHookServer} from '../../stage/terminal-chat/hook-server.mjs';
const root=import.meta.dirname,frames=fs.readFileSync(path.join(root,'fixtures/screens/real-89c9.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
const dir=()=>{const d=path.join(root,'fixture','r2-'+randomUUID());fs.mkdirSync(d,{recursive:true});return d;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
test('C2 every frame whose status line has esc-to is busy',()=>{
 let checked=0;
 for(const f of frames){
  const st=terminalState({lines:f.tail});
  if(f.tail.some(l=>/esc to\b/i.test(l))&&!/Enter to select|Review your answers/i.test(f.tail.join('\n'))){checked++;assert.equal(st.busy,true,JSON.stringify(f.tail.slice(-3)));}
 }
 assert.ok(checked>150,{checked});
 assert.equal(terminalState({lines:frames[113].tail}).busy,false);
 assert.equal(terminalState({lines:['─'.repeat(40),'❯','─'.repeat(40),'  ⏵⏵ bypass permissions on · 2 shells · esc to i…']}).busy,true);
 assert.equal(terminalState({lines:['✽ Gitifying… (still thinking with high effort)','─'.repeat(40),'❯','─'.repeat(40),'  ⏵⏵ bypass permissions on · 1 shell']}).busy,true);
});
test('C2 activity fallback does not end the real turn before frame 113 and waits thirty seconds',async()=>{
 const START=76;let now=Date.parse(frames[START].at),frame=START;const results=[];
 const queue={state:{entries:[{id:'m1',state:'delivered'}]},inspect:async()=>terminalState({lines:frames[frame].tail}),card(){},closeCards(){},cancel(){}};
 const a=new Activity({queue,result:(id,r)=>results.push({id,r,frame,at:frames[frame].at,now}),fail(){},emit(){},now:()=>now,log(){}});a.kick=()=>{};a.open('turn-1',[{id:'m1'}]);
 for(frame=START;frame<frames.length&&!results.length;frame++){
  const t0=Date.parse(frames[frame].at),t1=frame+1<frames.length?Date.parse(frames[frame+1].at):t0+1000;
  for(now=t0;now<t1&&!results.length;now+=1000)await a.poll();
 }
 assert.equal(results.length,1);assert.ok(results[0].frame>112,results[0]);assert.ok(results[0].now-Date.parse(frames[113].at)>=30000,results[0]);await a.close();
});
test('G8 replacement window transfers five unwritten messages in order without Esc',async()=>{
 const directory=dir(),file=path.join(directory,'transcript.jsonl');fs.writeFileSync(file,'');
 const writes=[],emitted=[],q=new DeliveryQueue({directory,terminalId:'t',runId:'r',inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file}),write:async(id,data)=>{writes.push(data);if(data==='\r'){const e=q.state.entries.find(x=>x.state==='writing');fs.appendFileSync(file,JSON.stringify({type:'user',uuid:randomUUID(),sessionId:'s',message:{content:e.body}})+'\n');}},emit:u=>emitted.push(u),pause:async()=>{},verifyMs:1000});
 q.kick=()=>{};const a=new Activity({queue:q,result(){},emit(){},now:()=>Date.now(),windowMs:30,pollMs:10000});a.kick=()=>{};
 for(let i=0;i<5;i++){if(i)await a.cancel();const entries=q.enqueue({messageId:'m'+i,prompt:[{type:'text',text:'MSG-'+i}]},'turn-'+i);a.open('turn-'+i,entries);}
 for(let i=0;i<20;i++)await q.step();
 assert.deepEqual(q.state.entries.map(e=>e.state),['delivered','delivered','delivered','delivered','delivered']);
 assert.deepEqual(writes.filter(x=>x!=='\r').map(x=>x.replace(/^\x1b\[200~|\x1b\[201~$/g,'')),['MSG-0','MSG-1','MSG-2','MSG-3','MSG-4']);
 assert.equal(writes.filter(x=>x==='\x1b').length,0);assert.equal(writes.length,10);
 const cards=q.state.entries.map(e=>e.cardSnapshot).filter(Boolean);assert.ok(cards.some(x=>/^delivery-m0(-\d+)?$/.test(x.toolCallId)));
 assert.ok(emitted.some(u=>String(u.title??'').includes('已暂停：有新消息就转过去继续送，否则取消')));
 await a.close();await q.close();
});
test('G8 closing the bridge during the cancel window never sends Esc',async()=>{
 let escapes=0;const q={state:{entries:[]},inspect:async()=>({box:true,busy:true}),escape:async()=>{escapes++;return true;},pauseQueue(){},resumeQueue(){},freezeWritten(){},cancelEntries(){}};
 const a=new Activity({queue:q,result(){},emit(){},windowMs:40,pollMs:10000});a.open(1,[{id:'x',state:'queued'}]);a.cancel();await a.close();await sleep(80);assert.equal(escapes,0);
});
test('I1 stream files are per run; truncation resets offset and bad lines do not fail refresh',()=>{
 const directory=dir(),at=Date.now(),base={runId:'run',session_id:'s',turn_id:'t',message_id:'m',receivedAt:at,hook_event_name:'MessageDisplay'};
 fs.mkdirSync(path.join(directory,'streams'));const file=streamFile(directory,'t','run');
 fs.writeFileSync(file,[{...base,index:0,final:false,delta:'a'},'not-json',{...base,index:1,final:true,delta:'b'}].map(x=>typeof x==='string'?x:JSON.stringify(x)).join('\n')+'\n');
 const out=[],s=new Streaming({directory,terminalId:'t',runId:'run',emit:u=>out.push(u),activity:{hook(){}},log:{count(){}}});s.poll();assert.equal(out.map(x=>x.content.text).join(''),'ab');
 fs.writeFileSync(file,JSON.stringify({...base,message_id:'m2',index:0,final:true,delta:'reborn'})+'\n');s.poll();assert.equal(out.map(x=>x.content.text).join(''),'abreborn');
 assert.notEqual(streamFile(directory,'t','run'),streamFile(directory,'t','run2'));
});
test('I1 delivery queue prunes terminal entries into a slim bounded replay snapshot',async()=>{
 const directory=dir(),q=new DeliveryQueue({directory,terminalId:'t',runId:'r',inspect:async()=>({ready:false}),write(){},emit(){},now:()=>Date.now(),retainCount:50,archiveCount:400});
 for(let i=0;i<300;i++){const [e]=q.enqueue({messageId:'m'+i,prompt:[{type:'text',text:'body-'+i}]});q.settle(e,'delivered');}
 q.save();assert.equal(q.state.entries.length,50);assert.equal(q.allEntries().length,300);assert.ok(fs.statSync(q.file).size<fs.statSync(q.archiveFile).size+40000);
 const fresh=new DeliveryQueue({directory,terminalId:'t',runId:'r',inspect:async()=>({ready:false}),write(){},emit(){},retainCount:50,archiveCount:400});
 assert.equal(fresh.allEntries().length,300);assert.equal(fresh.allEntries().filter(e=>e.state==='delivered').length,300);assert.deepEqual(fresh.allEntries().slice(-3).map(e=>e.id),['m297','m298','m299']);
 await q.close();await fresh.close();
});
test('I2 unbound bridge writes no files and answers the prompt visibly',async()=>{
 const stage=path.join(root,'../../stage/terminal-chat');const copy=path.join(root,'fixture','r2-unbound-'+randomUUID(),'terminal-chat');fs.mkdirSync(path.dirname(copy),{recursive:true});fs.cpSync(stage,copy,{recursive:true});
 const env={...process.env};for(const k of Object.keys(env))if(k.startsWith('TERMINAL_CHAT')||k.startsWith('TERMINAL_MIRROR')||k==='PASEO_AGENT_ID')delete env[k];
 const c=spawn(process.execPath,[path.join(copy,'bridge.mjs')],{env,stdio:['pipe','pipe','pipe']});let out='';c.stdout.on('data',d=>out+=d);
 c.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{}})+'\n');
 c.stdin.write(JSON.stringify({jsonrpc:'2.0',id:2,method:'session/new',params:{cwd:copy,mcpServers:[]}})+'\n');
 await sleep(800);c.stdin.write(JSON.stringify({jsonrpc:'2.0',id:3,method:'session/prompt',params:{sessionId:'x',prompt:[{type:'text',text:'hello'}]}})+'\n');
 await sleep(300);c.stdin.end();await new Promise(r=>c.once('exit',r));
 const msgs=out.split('\n').filter(Boolean).map(l=>JSON.parse(l));
 assert.ok(msgs.some(m=>m.method==='session/update'&&m.params.update.content?.text==='这个对话没有绑定终端'));
 assert.ok(msgs.some(m=>m.id===3&&m.result?.stopReason==='end_turn'));
 assert.deepEqual(fs.existsSync(path.join(copy,'registry'))?fs.readdirSync(path.join(copy,'registry'),{recursive:true}):[],[]);
});
test('I5 bind cancels unwritten messages from the previous bridge and emits one notice',async()=>{
 const base=path.join(root,'fixture','r2-restart-'+randomUUID()),registry=path.join(base,'registry');fs.mkdirSync(path.join(registry,'delivery'),{recursive:true});
 const T='tttttttt-0000-0000-0000-000000000002',S='ssssssss-0000-0000-0000-000000000002',tr=path.join(base,'t.jsonl');
 fs.writeFileSync(tr,JSON.stringify({type:'user',uuid:'u1',sessionId:S,timestamp:'2026-11-03T10:00:00.000Z',message:{role:'user',content:'old'}})+'\n');
 fs.mkdirSync(path.join(registry,'runs'),{recursive:true});const reg={v:1,terminalId:T,workspaceId:'w',sessionId:S,transcriptPath:tr,cwd:base,generation:1,ended:false,runId:'run-x',sessions:[{sessionId:S,transcriptPath:tr}]};fs.writeFileSync(path.join(registry,T+'.json'),JSON.stringify(reg));fs.writeFileSync(path.join(registry,'runs','run-x.json'),JSON.stringify(reg));
 const entry=id=>({human:true,kind:'human',source:'human',body:id,display:id,id,image:false,createdAt:1,state:'queued',reason:'等待检查终端',turnId:'turn-old'});
 fs.writeFileSync(path.join(registry,'delivery','run-x.json'),JSON.stringify({v:1,terminalId:T,runId:'run-x',entries:[entry('m1'),entry('m2')],recordMap:{},rate:{events:[],pausedUntil:0}}));
 const env={...process.env,TERMINAL_CHAT_REGISTRY:registry,TERMINAL_CHAT_ID:T,TERMINAL_CHAT_RUN_ID:'run-x',TERMINAL_CHAT_LOG_DIR:path.join(base,'logs'),TERMINAL_CHAT_NO_WATCH:'1',TERMINAL_CHAT_READY_TIMEOUT_MS:'25'};
 for(const k of ['PASEO_AGENT_ID','TERMINAL_CHAT_DAEMON_URL','TERMINAL_MIRROR_DAEMON_URL','TERMINAL_CHAT_RUNTIME','TERMINAL_CHAT_WORKSPACE'])delete env[k];
 const c=spawn(process.execPath,[path.join(root,'../../stage/terminal-chat/bridge.mjs')],{env,stdio:['pipe','pipe','pipe']});let out='';c.stdout.on('data',d=>out+=d);
 c.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'session/load',params:{sessionId:'terminal-x',cwd:base}})+'\n');await sleep(600);c.stdin.end();await new Promise(r=>c.once('exit',r));
 const q=JSON.parse(fs.readFileSync(path.join(registry,'delivery','run-x.json'),'utf8'));assert.deepEqual(q.entries.map(e=>[e.id,e.state,e.reason]),[['m1','cancelled','对话程序重启'],['m2','cancelled','对话程序重启']]);
 const msgs=out.split('\n').filter(Boolean).map(l=>JSON.parse(l));assert.ok(msgs.some(m=>m.method==='session/update'&&String(m.params.update.content?.text??'').includes('重启前有 2 条消息没有送出，已取消，请重新发送。')));
});
test('M5-6 late exact receipts settle unverified entries and update cards beyond two minutes',async()=>{
 const directory=dir(),file=path.join(directory,'t.jsonl');fs.writeFileSync(file,JSON.stringify({type:'user',uuid:'late',sessionId:'s',message:{content:'late-body'}})+'\n');
 const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',inspect:async()=>({ready:false}),write(){},emit(){},now:()=>5000});q.kick=()=>{};
 const [e]=q.enqueue({messageId:'late',prompt:[{type:'text',text:'late-body'}]});e.state='unverified';e.reason='会话记录中未找到对应用户记录';e.finishedAt=2000;e.transcriptPath=file;e.startOffset=0;e.sessionId='s';q.card(e);
 q.displayRecord({uuid:'late',sessionId:'s'});
 assert.equal(e.state,'delivered');assert.equal(e.cardSnapshot.status,'completed');assert.equal(q.state.recordMap.late,'late');
 const q2=new DeliveryQueue({directory:dir(),terminalId:'t2',runId:'r',inspect:async()=>({ready:false}),write(){},emit(){},now:()=>200000});q2.kick=()=>{};
 const [f]=q2.enqueue({messageId:'old',prompt:[{type:'text',text:'late-body'}]});f.state='unverified';f.finishedAt=1000;f.startOffset=0;f.transcriptPath=file;f.sessionId='s';q2.save();
 q2.displayRecord({uuid:'late',sessionId:'s'});assert.equal(f.state,'delivered');assert.equal(f.cardSnapshot.status,'completed');assert.equal(q2.state.recordMap.late,'old');
 await q.close();await q2.close();
});
test('I4/M3 headerless hook is empty 200 without scanning or writing; coordinator survives offline daemon',async()=>{
 const directory=dir();fs.mkdirSync(path.join(directory,'streams'),{recursive:true});
 const S='ssssssss-0000-0000-0000-000000000003';fs.writeFileSync(path.join(directory,'tt.json'),JSON.stringify({v:1,terminalId:'tt',sessionId:S,runId:'run',ended:false}));
 const receiver=await startHookServer({directory,port:18460});
 try{const res=await fetch('http://127.0.0.1:18460/terminal-chat/MessageDisplay',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hook_event_name:'MessageDisplay',session_id:S,turn_id:'t',message_id:'m',index:0,final:true,delta:'x'})});assert.equal(res.status,200);assert.equal(await res.text(),'');assert.deepEqual(fs.readdirSync(path.join(directory,'streams')),[]);}finally{await receiver.close();}
 const registry=dir();fs.writeFileSync(path.join(registry,'terminal-chat-runtime.json'),JSON.stringify({hookPort:18460}));
 const child=spawn(process.execPath,[path.join(root,'../../stage/terminal-chat/coordinator.mjs'),'--registry',registry,'--url','ws://127.0.0.1:6960/ws'],{stdio:['ignore','ignore','ignore'],env:{...process.env,TERMINAL_CHAT_RUNTIME:path.join(registry,'terminal-chat-runtime.json')}});
 try{
  const deadline=Date.now()+8000;while(!fs.existsSync(path.join(registry,'coordinator.lock'))&&Date.now()<deadline)await sleep(50);assert.ok(fs.existsSync(path.join(registry,'coordinator.lock')));
  await sleep(1200);const res=await fetch('http://127.0.0.1:18460/terminal-chat/Stop',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({hook_event_name:'Stop',session_id:'x'})});assert.equal(res.status,200);
  assert.equal(child.exitCode,null);const lease=JSON.parse(fs.readFileSync(path.join(registry,'coordinator.lock'),'utf8'));fs.writeFileSync(path.join(registry,'stop-request.json'),JSON.stringify({token:lease.token}));
  await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('coordinator did not stop')),8000);child.once('exit',()=>{clearTimeout(t);resolve();});});
 }finally{if(child.exitCode===null)child.kill();}
});

