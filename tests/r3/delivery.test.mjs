import test from 'node:test';import assert from 'node:assert/strict';
import fs from 'node:fs';import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {terminalState,parseMessage,sanitize,DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
const box=(draft='',status='')=>['─'.repeat(50),'❯ '+draft,'─'.repeat(50),'⏵⏵ bypass permissions on · '+status,'● high · /effort','✘ Auto-update failed'];
test('G2/G3 structure permits busy and footer but rejects every draft and view',()=>{
 assert.equal(terminalState({lines:box('','esc to in…')}).ready,true);
 for(const draft of ['draft','中文','\nwrapped'])assert.equal(terminalState({lines:box(draft)}).reason,'draft');
 for(const lines of [[],['❯ 1. Menu','Enter to select · Tab/Arrow keys to navigate · Esc to cancel'],['Review your answers'],['Showing detailed transcript']])assert.equal(terminalState({lines}).ready,false);
 assert.equal(terminalState({lines:box(),ended:true}).reason,'ended');
});
function harness(options={}){
 const dir=path.join(import.meta.dirname,'fixture','unit-'+randomUUID());fs.mkdirSync(dir,{recursive:true});const file=dir+'/transcript.jsonl';fs.writeFileSync(file,'');
 let time=1000,captures=0;const writes=[],updates=[];
 const q=new DeliveryQueue({directory:dir,terminalId:'terminal',runId:'run',inspect:async()=>{captures++;return {...terminalState({lines:box()}),transcriptPath:file,sessionId:'session'};},write:async(id,data)=>{writes.push({id,data});if(data==='\r'&&options.receipt!==false){const e=q.state.entries.find(e=>e.state==='writing');fs.appendFileSync(file,JSON.stringify({type:'user',uuid:randomUUID(),sessionId:'session',message:{content:e.body}})+'\n');}},emit:u=>updates.push(u),now:()=>time,pause:async()=>{},verifyMs:20,...options});
 const enqueue=(text='hello',id=randomUUID())=>{const e=q.enqueue({prompt:[{type:'text',text}],messageId:id})[0];clearTimeout(q.timer);q.timer=null;return e;};
 return {q,enqueue,writes,updates,file,dir,captures:()=>captures,advance:ms=>time+=ms};
}
test('G1/G8 FIFO, two captures, exact paste/Enter and stable duplicate IDs',async()=>{
 const h=harness(),entries=Array.from({length:5},(_,i)=>h.enqueue('m'+i,'m'+i));
 for(let i=0;i<5;i++)await h.q.step();
 assert.equal(h.captures(),10);assert.equal(h.writes.length,10);assert.deepEqual(h.writes.filter(w=>w.data!=='\r').map(w=>w.data),entries.map(e=>'\x1b[200~'+e.body+'\x1b[201~'));
 assert.ok(entries.every(e=>e.state==='delivered'));h.enqueue('m0','m0');assert.equal(h.q.state.entries.length,5);await h.q.step();assert.equal(h.writes.length,10);
 assert.equal(Object.keys(h.q.state.recordMap).length,5);await h.q.close();
});
test('first managed paste waits for the run MCP tool table, then sends each entry once',async()=>{
 let state='pending';const h=harness({paseoMcpStatus:()=>state});
 try{
  h.enqueue('first tool prompt','first');h.enqueue('second tool prompt','second');
  await h.q.step();assert.deepEqual(h.writes,[]);
  state='ready';await h.q.step();await h.q.step();
  assert.deepEqual(h.writes.map(w=>w.data),['\x1b[200~first tool prompt\x1b[201~','\r','\x1b[200~second tool prompt\x1b[201~','\r']);
 }finally{await h.q.close();}
});
for(const mode of ['timeout','failed'])test('first paste warns once when MCP readiness '+mode,async()=>{
 let state='pending';const h=harness({paseoMcpStatus:()=>state});
 try{
  h.enqueue('send once','first');await h.q.step();assert.deepEqual(h.writes,[]);
  if(mode==='timeout')h.advance(20001);else state='failed';
  await h.q.step();h.enqueue('next','second');await h.q.step();
  assert.equal(h.updates.filter(u=>u.content?.text==='Paseo 工具未就绪，本轮 Claude 可能看不到 Paseo 工具').length,1);
  assert.equal(h.writes.filter(w=>w.data.includes('send once')).length,1);
  assert.equal(h.writes.filter(w=>w.data.includes('next')).length,1);
 }finally{await h.q.close();}
});
test('G3/G4/G5/G6 unsafe screen queues; second check rejects race; expiry and end write nothing',async()=>{
 const h=harness();const e=h.enqueue();let n=0;h.q.inspect=async()=>++n===1?{ready:true,sessionId:'s',transcriptPath:h.file}:{ready:false,reason:'menu'};
 await h.q.step();assert.equal(h.writes.length,0);assert.equal(e.state,'queued');assert.equal(e.reason,'菜单或确认框');
 h.advance(1800000);await h.q.step();assert.equal(e.state,'expired');const f=h.enqueue('shell');h.q.inspect=async()=>({ready:false,reason:'ended'});await h.q.step();assert.equal(f.state,'expired');assert.match(f.reason,/Claude 已退出/);assert.equal(h.writes.length,0);await h.q.close();
});
test('G7 no receipt and recovered writing never resend; old identical text cannot confirm',async()=>{
 const h=harness({receipt:false});fs.appendFileSync(h.file,JSON.stringify({type:'user',uuid:'old',sessionId:'session',message:{content:'hello'}})+'\n');const e=h.enqueue();await h.q.step();assert.equal(e.state,'verifying');h.advance(21);await h.q.step();assert.equal(e.state,'unverified');assert.equal(h.writes.length,2);
 const f=h.enqueue('recovery');await h.q.step();f.state='writing';h.q.save();await h.q.close();const writes=[];
 const q=new DeliveryQueue({directory:h.dir,terminalId:'terminal',runId:'run',inspect:async()=>({ready:false}),write:async(...x)=>writes.push(x),emit:()=>{},now:()=>1000,verifyMs:0});await q.step();assert.equal(q.state.entries.at(-1).state,'unverified');assert.equal(writes.length,0);await q.close();
});
test('G9/G10/G11/G13 block, rate protection, human recovery, sanitation, image, cancellation',async()=>{
 const h=harness(),env=i=>`<paseo-system version="1" kind="agent-message" message-id="${i}" source-agent-id="source">\n!cmd\n</paseo-system>`;
 const es=Array.from({length:7},(_,i)=>h.enqueue(env(i)));assert.equal(es[6].state,'expired');assert.equal(es[6].reason,'频率保护');assert.equal(h.updates.filter(u=>u.messageId?.startsWith('rate-')).length,1);
 h.enqueue('human');assert.equal(h.enqueue(env(8)).state,'queued');h.q.cancel();assert.ok(h.q.state.entries.every(e=>!['queued','writing'].includes(e.state)));assert.equal(h.writes.length,0);
 fs.writeFileSync(h.dir+'/terminal-chat-runtime.json',JSON.stringify({agentMessages:'block'}));assert.equal(h.enqueue(env(9)).reason,'智能体消息已关闭');
 assert.equal(h.enqueue('x'.repeat(20001)).reason,'超过 20000 字');const clean=h.enqueue('a\x1b[201~\x03\r\n中');assert.equal(clean.body,'a[201~\n中');
 const image=h.q.enqueue({prompt:[{type:'image',data:'x'}],messageId:'image'})[0];assert.equal(image.state,'expired');assert.match(image.reason,/图片/);await h.q.close();
});
test('real 2.1.317 supplied screens: no menu/review/blank frame is ready',()=>{
 const frames=fs.readFileSync(path.join(import.meta.dirname,'fixtures/screens/real-89c9.ndjson'),'utf8').trim().split('\n').map(JSON.parse);
 let busy=0,blocked=0;for(const f of frames){const lines=f.tail??f.lines,s=terminalState({lines});if(s.ready){if(s.busy)busy++;assert.ok(!lines.some(l=>/Enter to select|Review your answers/.test(l)));}else blocked++;}assert.ok(busy>0);assert.ok(blocked>0);
});
test('G9/G11 envelopes, headers and controls',()=>{
 assert.equal(parseMessage('/clear').body,'/clear');
 assert.equal(parseMessage('<paseo-system version="1" kind="user-message" message-id="u1">\n&lt;x&gt;\n</paseo-system>').body,'<x>');
 const a=parseMessage('<paseo-system version="1" kind="agent-message" message-id="a1" source-agent-id="abcdefghi" source-agent-title="A &amp; B">\n/clear\n</paseo-system>');
 assert.equal(a.human,false);assert.ok(a.body.startsWith('【来自 Paseo 智能体'));assert.ok(a.body.endsWith('\n/clear'));
 assert.equal(parseMessage('<paseo-system>\n!echo\n</paseo-system>').kind,'scheduled');
 assert.equal(parseMessage('<paseo-system x="bad">x</paseo-system>').source,'unknown');
 assert.equal(sanitize('a\r\nb\x1b[201~\x00\t\x7f'),'a\nb[201~\t');
});
