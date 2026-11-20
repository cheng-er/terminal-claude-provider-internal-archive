import {hiddenRun} from '../m6/hidden-retention-fixture.mjs';
import {pathToFileURL} from 'node:url';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';import {spawn} from 'node:child_process';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';import {Activity} from '../../stage/terminal-chat/activity.mjs';import {Streaming,streamFile} from '../../stage/terminal-chat/streaming.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),dir=()=>{const d=path.join(import.meta.dirname,'fixture','r4-'+randomUUID());fs.mkdirSync(d,{recursive:true});return d;};
const title='已暂停：有新消息就转过去继续送，否则取消',text='结果见最新一张卡或下方说明';
for(const replace of [true,false])test('R1 paste gap '+(replace?'replacement':'true stop')+' submits once and returns once',async()=>{
 const directory=dir(),tr=path.join(directory,'t.jsonl');fs.writeFileSync(tr,'');let release,pasted,box='',a;const gap=new Promise(r=>release=r),paste=new Promise(r=>pasted=r),writes=[],results=[],shown=[];
 const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',pause:()=>gap,inspect:async()=>({ready:!box,reason:box?'draft':'ready',box:true,busy:true,sessionId:'s',transcriptPath:tr}),write:async(_,d)=>{writes.push(d);if(d.startsWith('\x1b[200~')){box+=d.slice(6,-6);pasted();}if(d==='\r'){fs.appendFileSync(tr,JSON.stringify({type:'user',uuid:randomUUID(),sessionId:'s',message:{content:box}})+'\n');box='';}},emit:u=>{shown.push(u);a?.checkDelivery();}});q.kick=()=>{};
 a=new Activity({queue:q,result:(id,r)=>results.push({id,r}),emit(){},windowMs:40});a.kick=()=>{};
 const prompt=id=>a.open(id,q.enqueue({messageId:id,prompt:[{type:'text',text:id}]}));
 try{prompt('one');const run=q.run();await paste;const cancel=a.cancel();release();await cancel;await run;
 if(replace){prompt('two');await q.step();a.finish();}else await sleep(100);
 assert.equal(box,'');assert.equal(writes.filter(d=>d==='\r').length,replace?2:1);assert.deepEqual(writes.filter(d=>d.startsWith('\x1b[200~')),replace?['\x1b[200~one\x1b[201~','\x1b[200~two\x1b[201~']:['\x1b[200~one\x1b[201~']);assert.equal(writes.filter(d=>d==='\x1b').length,replace?0:1);
 assert.deepEqual(q.state.entries.map(e=>e.state),replace?['delivered','delivered']:['delivered']);assert.equal(results.filter(r=>r.id==='one').length,1);if(replace)assert.equal(results.filter(r=>r.id==='two').length,1);
 }finally{await a.close();await q.close();}
});
test('R1 cancellation rechecks ownership after pause even if Stop finishes old turn',async()=>{let resume;const results=[];const q={state:{entries:[{id:'m',state:'delivered'}]},pauseQueue:()=>new Promise(r=>resume=r),resumeQueue(){},closeCards(){},card(){}};const a=new Activity({queue:q,result:(id,r)=>results.push({id,r}),emit(){}});a.kick=()=>{};a.open('old',[{id:'m'}]);const pending=a.cancel();a.hook({hook_event_name:'Stop'});resume();await pending;assert.equal(results.length,1);await a.close();});
test('R2/M-a/M-b frozen title and body are fixed; progress has distinct ordinals',async()=>{const shown=[],q=new DeliveryQueue({directory:dir(),terminalId:'t',runId:'r',emit:u=>shown.push(u)});q.kick=()=>{};for(let i=1;i<=5;i++)q.enqueue({messageId:'m'+i,prompt:[{type:'text',text:'same twenty characters repeated '+i}]});q.freezeQueued(['m1','m2','m3','m4']);for(const u of shown.slice(-4)){assert.equal(u.title,'送入终端 · '+title);assert.equal(u.content[0].content.text,text);}const count=shown.length;q.transfer(['m1','m2','m3','m4'],'m5');assert.ok(shown.slice(count).every(u=>u.toolCallId==='delivery-m5'));for(let i=1;i<=5;i++)assert.match(q.progressText(q.findEntry('m5')),new RegExp('#'+i+'「'));await q.close();});
test('M-e restart after rotation reads full new lines despite old offset',()=>{const directory=dir(),file=streamFile(directory,'t','r');fs.mkdirSync(path.dirname(file),{recursive:true});const row=(id,delta)=>JSON.stringify({runId:'r',hook_event_name:'MessageDisplay',session_id:'s',turn_id:id,message_id:id,index:0,delta,final:true})+'\n';fs.writeFileSync(file,row('old','OLD'));const s=new Streaming({directory,terminalId:'t',runId:'r',emit(){},activity:{hook(){}}});s.poll();s.messages.clear();s.save();fs.renameSync(file,file+'.1');fs.writeFileSync(file,row('new','NEW'.repeat(100)));const out=[];const s2=new Streaming({directory,terminalId:'t',runId:'r',emit:u=>out.push(u.content.text),activity:{hook(){}}});s2.poll({replay:true});s2.finishReplay();assert.equal(out.join(''),'NEW'.repeat(100));});
async function coordinator(t,setup,env={}){const registry=dir();await setup(registry);const child=spawn(process.execPath,[path.join(import.meta.dirname,'../../stage/terminal-chat/coordinator.mjs'),'--registry',registry,'--url','ws://127.0.0.1:6960/ws'],{windowsHide:true,stdio:'ignore',env:{...process.env,TERMINAL_CHAT_RUNTIME:path.join(registry,'none.json'),...env}});t.after(async()=>{if(child.exitCode!==null)return;const lock=path.join(registry,'coordinator.lock');if(fs.existsSync(lock)){const lease=JSON.parse(fs.readFileSync(lock));fs.writeFileSync(path.join(registry,'stop-request.json'),JSON.stringify({token:lease.token}));}const end=Date.now()+4000;while(child.exitCode===null&&Date.now()<end)await sleep(50);if(child.exitCode===null)child.kill();});return {registry,child};}
test('M-d fresh retiring lock is retried then acquired',async t=>{const {registry,child}=await coordinator(t,d=>fs.writeFileSync(path.join(d,'coordinator.lock'),JSON.stringify({token:'retiring'})));await sleep(300);fs.unlinkSync(path.join(registry,'coordinator.lock'));const deadline=Date.now()+5000;let owner;while(Date.now()<deadline){assert.equal(child.exitCode,null);try{owner=JSON.parse(fs.readFileSync(path.join(registry,'coordinator.lock')));if(owner.pid===child.pid)break;}catch(e){if(e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;}await sleep(50);}assert.equal(owner?.pid,child.pid);});

test('M-e coordinator periodically removes expired managed delivery files after startup',async t=>{
 const env={TERMINAL_CHAT_RETENTION_INTERVAL_MS:'100'};
 const {registry,child}=await coordinator(t,async directory=>{
  await hiddenRun(directory);
  env.TERMINAL_CHAT_RUNTIME=path.join(directory,'runtime.json');
  fs.writeFileSync(env.TERMINAL_CHAT_RUNTIME,JSON.stringify({registry:directory,hiddenTerminal:true,managedEnabled:true}));
  const sdk=path.join(directory,'sdk.json');
  fs.writeFileSync(sdk,JSON.stringify({calls:path.join(directory,'calls'),version:'0.16.2',terminals:[],agents:{}}));
  env.M6_COORDINATOR_FLOW_FIXTURE=sdk;
  env.NODE_OPTIONS='--import='+pathToFileURL(path.resolve(import.meta.dirname,'../m6/coordinator-flow-preload.mjs')).href;
 },env);
 const deadline=Date.now()+5000;
 while(!fs.existsSync(path.join(registry,'calls'))&&Date.now()<deadline)await sleep(25);
 assert.ok(fs.existsSync(path.join(registry,'calls')),'first retention pass completed before SDK connect');
 const ledger=path.join(registry,'delivery/r.json');
 fs.mkdirSync(path.dirname(ledger),{recursive:true});
 fs.writeFileSync(ledger,JSON.stringify({v:1,entries:[]}));
 fs.utimesSync(ledger,new Date(0),new Date(0));
 const until=Date.now()+2000;
 while(fs.existsSync(ledger)&&Date.now()<until)await sleep(25);
 assert.equal(child.exitCode,null);
 assert.equal(fs.existsSync(ledger),false);
});
