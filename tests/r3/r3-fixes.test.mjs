import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {spawn} from 'node:child_process';
import {DeliveryQueue,cleanupDeliveryFiles} from '../../stage/terminal-chat/delivery.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {Streaming,streamFile} from '../../stage/terminal-chat/streaming.mjs';
import {terminalState} from '../../stage/terminal-chat/delivery.mjs';
const root=import.meta.dirname,dir=()=>{const d=path.join(root,'fixture','r3-'+randomUUID());fs.mkdirSync(d,{recursive:true});return d;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function world({frame={ready:true,reason:'ready',box:true,busy:false},inspectDelay=0,retainCount=500,archiveCount=2000}={}){
 const directory=dir(),file=path.join(directory,'t.jsonl');fs.writeFileSync(file,'');const writes=[],shown=[],results=[],forward=u=>shown.push(u);
 const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',inspect:async()=>{if(inspectDelay)await sleep(inspectDelay);return {...frame,sessionId:'s',transcriptPath:file};},write:async(id,data)=>{writes.push({id,data});if(data==='\r'){const e=q.state.entries.find(x=>x.state==='writing');fs.appendFileSync(file,JSON.stringify({type:'user',uuid:randomUUID(),sessionId:'s',timestamp:new Date().toISOString(),message:{content:e.body}})+'\n');}},emit:u=>shown.push(u),pause:async()=>{},verifyMs:1000,retainCount,archiveCount});
 q.kick=()=>{};const a=new Activity({queue:q,result:(id,r)=>results.push({id,r}),emit:forward,windowMs:40,pollMs:10000});a.kick=()=>{};
 return {directory,file,q,a,writes,shown,results,prompt:(id,text)=>a.open('turn-'+id,q.enqueue({prompt:[{type:'text',text}],messageId:id},'turn-'+id)),close:async()=>{await a.close();await q.close();}};
}
test('N1 cancel while inspect is in flight writes neither body nor extra Enter',async()=>{
 const w=await world({inspectDelay:300});w.prompt('m1','hello');const running=w.q.run();await sleep(50);await w.a.cancel();await running;await sleep(80);
 assert.equal(w.writes.filter(x=>x.data!=='\x1b').length,0);assert.equal(w.q.state.entries[0].state,'cancelled');assert.ok(!w.shown.some(u=>String(u.title??'').includes('转入下一条')));assert.match(w.q.state.entries[0].cardSnapshot.title,/已取消/);await w.close();
});
test('N1 replacement during inspect keeps one card and completes every message',async()=>{
 const w=await world({inspectDelay:120});w.prompt('m1','one');const running=w.q.run();await sleep(30);await w.a.cancel();w.prompt('m2','two');await running;for(let i=0;i<20;i++)await w.q.step();await sleep(100);
 assert.deepEqual(w.q.state.entries.map(e=>e.state),['delivered','delivered']);assert.equal(w.q.state.entries.filter(e=>e.id==='m1').length,1);assert.equal(w.shown.filter(u=>u.toolCallId==='delivery-m1').length>0,true);assert.match(w.q.state.entries[0].cardSnapshot.title,/已送达/);await w.close();
});
test('N2 true stop freezes neutral, emits one cancellation sentence, never emits a replace card',async()=>{
 const w=await world({frame:{ready:false,reason:'menu',box:false,busy:false}});w.prompt('m1','hello world');await sleep(60);await w.a.cancel();await sleep(120);
 const titles=w.shown.filter(u=>u.toolCallId==='delivery-m1').map(u=>u.title);assert.ok(titles.some(t=>t.includes('已暂停：有新消息就转过去继续送，否则取消')));assert.ok(!titles.some(t=>t.includes('转入下一条')));assert.equal(w.shown.filter(u=>u.toolCallId==='delivery-m1').at(-1).toolCallId,'delivery-m1');assert.ok(w.shown.some(u=>String(u.content?.text??'').includes('已取消 1 条还没送出的消息：')&&String(u.content.text).includes('hello world')));
 assert.equal(w.q.state.entries[0].state,'cancelled');assert.match(w.q.state.entries[0].cardSnapshot.title,/已取消/);assert.equal(w.writes.filter(x=>x.data!=='\x1b').length,0);await w.close();
});
test('N2/N5 five replacements keep one card per message and the newest card tracks five deliveries',async()=>{
 const w=await world();for(let i=1;i<=5;i++){if(i>1)await w.a.cancel();w.prompt('m'+i,'five-'+i);}for(let i=0;i<30;i++)await w.q.step();await sleep(100);
 assert.deepEqual(w.q.state.entries.map(e=>e.state),Array(5).fill('delivered'));assert.deepEqual([...new Set(w.shown.filter(u=>u.toolCallId?.startsWith('delivery-')).map(u=>String(u.toolCallId).split('-')[1]))],['m1','m2','m3','m4','m5']);
 const owner=w.q.state.entries.find(e=>e.id==='m5').cardSnapshot.content[0].content.text;for(let i=1;i<=5;i++)assert.ok(owner.includes('five-'+i));assert.ok((owner.match(/已送达/g)||[]).length>=5,owner);assert.equal(w.writes.filter(x=>x.data==='\x1b').length,0);await w.close();
});
test('N3 interrupt records are recognized in string and real array forms',()=>{
 const run=content=>{const results=[];const q={state:{entries:[{id:'m1',state:'delivered'}]},inspect:async()=>({}),card(){},closeCards(){},resumeQueue(){}};const a=new Activity({queue:q,result:(id,r)=>results.push(r),fail(){},emit(){},log(){}});a.kick=()=>{};a.open('t1',[{id:'m1'}]);a.record({type:'user',uuid:'x',message:{role:'user',content}});const open=!!a.active;a.close();return {results,open};};
 assert.deepEqual(run('[Request interrupted by user]'),{results:['end_turn'],open:false});
 assert.deepEqual(run([{type:'text',text:'[Request interrupted by user]'}]),{results:['end_turn'],open:false});
 assert.deepEqual(run([{type:'text',text:'[Request interrupted by user for tool use]'}]),{results:['end_turn'],open:false});
});
test('shell fallback ignores blank redraw frames and fails only after 30 seconds of shell',async()=>{
 let now=0;const results=[],shown=[];const frame={reason:'no-prompt',box:false,lines:['PS D:\\fake>']},blank={reason:'no-prompt',box:false,lines:[]};
 const queue={state:{entries:[{id:'m1',state:'delivered'}]},inspect:async()=>frame,card(){},closeCards(){},resumeQueue(){}};
 const a=new Activity({queue,result:(id,r)=>results.push({id,r}),fail:(id,e)=>results.push({id,fail:e}),emit:u=>shown.push(u),now:()=>now,pollMs:10000,fallbackMs:30000});a.kick=()=>{};a.open('t1',[{id:'m1'}]);
 for(let i=0;i<20;i++){now+=1000;queue.inspect=async()=>i%2?blank:frame;await a.poll();}
 assert.equal(results.length,0);for(let i=0;i<31;i++){now+=1000;queue.inspect=async()=>frame;await a.poll();}
 assert.equal(results.length,1);assert.equal(results[0].fail.type,'TerminalExited');assert.match(results[0].fail.message,/终端 Claude 已退出/);await a.close();
});
test('shell fallback never fires on the real 254-frame screen sample',async()=>{
 const frames=fs.readFileSync(path.join(root,'fixtures/screens/real-89c9.ndjson'),'utf8').trim().split('\n').map(JSON.parse);let now=Date.parse(frames[0].at),frame=0;const results=[];
 const queue={state:{entries:[{id:'m1',state:'delivered'}]},inspect:async()=>terminalState({lines:frames[frame].tail}),card(){},closeCards(){},resumeQueue(){}};
 const a=new Activity({queue,result:(id,r)=>results.push({id,r}),fail:(id,e)=>results.push({id,fail:e}),emit(){},now:()=>now,log(){}});a.kick=()=>{};a.open('t1',[{id:'m1'}]);
 for(frame=0;frame<frames.length&&!results.length;frame++){const t0=Date.parse(frames[frame].at),t1=frame+1<frames.length?Date.parse(frames[frame+1].at):t0+1000;for(now=t0;now<t1&&!results.length;now+=1000)await a.poll();}
 assert.ok(results.length>0);assert.ok(!results.some(x=>x.fail?.type==='TerminalExited'),results);await a.close();
});
test('N6 coordinator exits after idle period only when no live registration or binding remains',async t=>{
 const base=dir(),registry=path.join(base,'registry');fs.mkdirSync(registry,{recursive:true});
 const env={...process.env,TERMINAL_CHAT_IDLE_EXIT_MS:'300',TERMINAL_CHAT_RUNTIME:path.join(base,'runtime.json')};fs.writeFileSync(env.TERMINAL_CHAT_RUNTIME,'{}');
 const start=()=>spawn(process.execPath,[path.join(root,'../../stage/terminal-chat/coordinator.mjs'),'--registry',registry,'--url','ws://127.0.0.1:6960/ws'],{windowsHide:true,stdio:['ignore','ignore','ignore'],env});
 let child=start();t.after(async()=>{if(child.exitCode===null){child.kill();await new Promise(resolve=>child.once('exit',resolve));}});await new Promise((resolve,reject)=>{const end=Date.now()+6000;const timer=setInterval(()=>{if(child.exitCode!==null){clearInterval(timer);resolve();}else if(Date.now()>end){clearInterval(timer);reject(Error('did not exit'));}},50);});
 assert.equal(child.exitCode,0);assert.equal(fs.existsSync(path.join(registry,'coordinator.lock')),false);
 const T='tttttttt-0000-0000-0000-000000000009';fs.writeFileSync(path.join(registry,T+'.json'),JSON.stringify({v:1,terminalId:T,workspaceId:'w',sessionId:'s',transcriptPath:path.join(base,'t.jsonl'),cwd:base,generation:1,ended:false,runId:'run'}));
 child=start();const lock=path.join(registry,'coordinator.lock'),readyBy=Date.now()+6000;while(!fs.existsSync(lock)){assert.equal(child.exitCode,null,'fixture coordinator exited before acquiring lock');assert(Date.now()<readyBy,'fixture coordinator startup timed out');await sleep(25);}await sleep(1200);assert.equal(child.exitCode,null);const lease=JSON.parse(fs.readFileSync(lock,'utf8'));assert.equal(lease.pid,child.pid,'fixture owns coordinator lock');fs.writeFileSync(path.join(registry,'stop-request.json'),JSON.stringify({token:lease.token}));await new Promise(r=>child.once('exit',r));
});
test('N7 rotation tail is read before reset; replay starts at the unconfirmed offset',()=>{
 const directory=dir(),at=Date.now(),base={runId:'run',session_id:'s',turn_id:'t',receivedAt:at,hook_event_name:'MessageDisplay'},file=streamFile(directory,'t','run');fs.mkdirSync(path.join(directory,'streams'),{recursive:true});
 const line=(message_id,index,delta,final=false)=>JSON.stringify({...base,message_id,turn_id:message_id,index,delta,final})+'\n';
 fs.writeFileSync(file,line('m1',0,'one',true));
 const hooks=[],s=new Streaming({directory,terminalId:'t',runId:'run',emit(){},activity:{hook:e=>hooks.push(e.hook_event_name)},log:{count(){}}});s.poll();s.drainLifecycle();
 fs.appendFileSync(file,JSON.stringify({...base,hook_event_name:'Stop'} )+'\n');fs.renameSync(file,file+'.1');fs.writeFileSync(file,'');s.poll();s.drainLifecycle();assert.ok(hooks.includes('Stop'));
 const directory2=dir(),file2=streamFile(directory2,'t','run');fs.mkdirSync(path.join(directory2,'streams'),{recursive:true});const first=line('old',0,'OLD',true);fs.writeFileSync(file2,first+line('new',0,'NEW',true));fs.writeFileSync(path.join(directory2,'streams','mapping-run.json'),JSON.stringify({v:2,mapping:{},checkpoint:Buffer.byteLength(first),pendingStart:Buffer.byteLength(first)}));
 const out=[];const s2=new Streaming({directory:directory2,terminalId:'t',runId:'run',emit:u=>out.push(u),activity:{hook(){}},log:{count(){}}});s2.poll({replay:true});s2.finishReplay();assert.equal(out.map(u=>u.content.text).join(''),'NEW');
});
test('N7 delivery cleanup removes run files and files older than seven days',()=>{
 const directory=dir();fs.mkdirSync(path.join(directory,'runs'));fs.writeFileSync(path.join(directory,'bindings.json'),JSON.stringify({v:1,bindings:{}}));
 // M5-3j: age is not an exit receipt. Supply positively ended identities;
 // the original explicit deletion and seven-day assertions remain unchanged.
 fs.mkdirSync(path.join(directory,'managed'),{recursive:true});
 for(const runId of ['run','old']){
  const sid='terminal-'+runId;
  fs.writeFileSync(path.join(directory,'runs',runId+'.json'),JSON.stringify({v:1,terminalId:'t',runId,ended:true,endReason:'process-exit',managedAgentId:'a',managedSessionId:sid,workspaceId:'ws'}));
  fs.writeFileSync(path.join(directory,'managed',sid+'.json'),JSON.stringify({v:1,terminalId:'t',runId,agentId:'a',acpSessionId:sid,workspaceId:'ws',state:'archived',nativeArchived:true}));
 }
 for(const sub of ['delivery','delivery-replay']){fs.mkdirSync(path.join(directory,sub),{recursive:true});for(const runId of ['run','old'])fs.writeFileSync(path.join(directory,sub,runId+'.json'),JSON.stringify({v:1,entries:[]}));const old=new Date(Date.now()-8*24*3600*1000);fs.utimesSync(path.join(directory,sub,'old.json'),old,old);}
 const removed=cleanupDeliveryFiles(directory,{runId:'run',olderThanMs:7*24*3600*1000});assert.ok(removed.includes('delivery/run.json')&&removed.includes('delivery-replay/run.json'));assert.equal(fs.existsSync(path.join(directory,'delivery','old.json')),false);assert.equal(fs.existsSync(path.join(directory,'delivery-replay','old.json')),false);
});
test('N7 save does not prune; only a terminal transition does',async()=>{
 const directory=dir(),q=new DeliveryQueue({directory,terminalId:'t',runId:'r',inspect:async()=>({ready:false}),write(){},emit(){},retainCount:5});q.kick=()=>{};
 for(let i=0;i<8;i++)q.enqueue({messageId:'m'+i,prompt:[{type:'text',text:'b'+i}]});q.save();assert.equal(q.state.entries.length,8);assert.equal(fs.existsSync(q.archiveFile),false);
 for(let i=0;i<6;i++)q.settle(q.state.entries[i],'delivered');assert.equal(q.state.entries.length,7);assert.equal(q.archived.length,1);await q.close();
});
