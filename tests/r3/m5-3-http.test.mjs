import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import http from 'node:http';import {randomUUID} from 'node:crypto';
import {createHookHandler} from '../../stage/terminal-chat/hook-server.mjs';
import {HookInteractions} from '../../stage/terminal-chat/hook-interactions.mjs';
import {InteractionBridge,interactionRows,pendingInteraction} from '../../stage/terminal-chat/interactions.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async fn=>{const end=Date.now()+3000;while(!await fn()){if(Date.now()>end)throw Error('wait timed out');await sleep(10);}};
async function fixture(managed=true){
 const directory=await fs.mkdtemp(path.join(import.meta.dirname,'tmp/m5-3-http-'));let offset=0;
 const reg={v:1,terminalId:'t',sessionId:'claude',runId:'run',acpSessionId:'acp',...(managed?{managedAgentId:'a',managedSessionId:'acp'}:{}),transcriptPath:directory+'/transcript.jsonl'};await atomicJson(directory+'/t.json',reg);
 const interactions=new HookInteractions({directory,now:()=>Date.now()+offset,pollMs:5});
 const server=http.createServer(createHookHandler({directory,interactions}));await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const post=(extra={},signal)=>fetch(`http://127.0.0.1:${server.address().port}/terminal-chat/${extra.hook_event_name??'PermissionRequest'}`,{method:'POST',signal,headers:{'X-Paseo-Terminal-Id':'t','Content-Type':'application/json'},body:JSON.stringify({session_id:'claude',hook_event_name:'PermissionRequest',tool_name:'Bash',tool_use_id:randomUUID(),tool_input:{command:'echo safe'},...extra})});
 return {directory,reg,post,expire(){offset=1795001;},async close(){interactions.close();server.closeAllConnections();await new Promise(r=>server.close(r));}};
}
test('real HTTP -> mailbox -> ACP reply -> HTTP finish -> exactly one card; queued input never typed into a chooser',async()=>{
 const f=await fixture(),calls=[],updates=[],writes=[];let resolve;
 const b=new InteractionBridge({directory:f.directory,terminalId:'t',runId:'run',sessionId:'acp',requestPermission:p=>{calls.push(p);return new Promise(r=>resolve=r);},emit:u=>updates.push(u)});
 const q=new DeliveryQueue({directory:f.directory,terminalId:'t',runId:'run',inspect:async()=>pendingInteraction(f.directory,'run')?{ready:false,reason:'等待审批/提问结算后发送；界面插话可能取消当前卡片'}:{ready:true,sessionId:'claude',transcriptPath:f.reg.transcriptPath},write:async(_id,data)=>writes.push(data),emit(){},pause:async()=>{}});
 try{await fs.writeFile(f.reg.transcriptPath,'');const response=f.post();await wait(()=>pendingInteraction(f.directory,'run'));await b.poll();await wait(()=>calls.length===1);
  const e=q.enqueue({prompt:[{type:'text',text:'queued while waiting'}]})[0];clearTimeout(q.timer);q.timer=null;await q.step();assert.equal(writes.length,0);assert.equal(e.reason,'等待审批/提问结算后发送；界面插话可能取消当前卡片');
  resolve({outcome:{outcome:'selected',optionId:'allow_once'}});const httpResponse=await response;assert.equal((await httpResponse.json()).hookSpecificOutput.decision.behavior,'allow');
  await wait(()=>!pendingInteraction(f.directory,'run'));await b.poll();await b.poll();assert.equal(updates.length,1);assert.equal(interactionRows(f.directory,'run')[0].httpFinished,true);
  await q.step();assert.deepEqual(writes,['\x1b[200~queued while waiting\x1b[201~','\r']);
 }finally{b.close();await q.close();await f.close();}
});
test('free-text/malformed questions are explicit denies without opening a chooser',async()=>{
 const f=await fixture();try{for(const questions of [[{question:'multi',multiSelect:true,allowFreeText:true,options:[{label:'a'},{label:'b'}]}],[{question:'free',options:[]}],null]){
  const r=await f.post({hook_event_name:'PreToolUse',tool_name:'AskUserQuestion',tool_input:{questions}});const body=await r.json();assert.equal(body.hookSpecificOutput.permissionDecision,'deny');assert.match(body.hookSpecificOutput.permissionDecisionReason,/正文/);
 }}finally{await f.close();}
});
for(const managed of [true,false])test(`${managed?'hidden':'visible'} real HTTP expiry and late answer cannot reverse it`,async()=>{
 const f=await fixture(managed),updates=[],withdrawn=[];let reply;
 const b=new InteractionBridge({directory:f.directory,terminalId:'t',runId:'run',sessionId:'acp',requestPermission:()=>new Promise(r=>reply=r),withdrawPermission:async r=>withdrawn.push(r.id),emit:u=>updates.push(u)});
 try{const response=f.post();await wait(()=>pendingInteraction(f.directory,'run'));await b.poll();await wait(()=>!!reply);f.expire();const r=await response,body=await r.text();assert.equal(managed?JSON.parse(body).hookSpecificOutput.decision.behavior:body,managed?'deny':'');
  await wait(()=>!pendingInteraction(f.directory,'run'));await b.poll();reply({outcome:{outcome:'selected',optionId:'allow_once'}});await sleep(20);await b.poll();assert.equal(updates.length,1);assert.equal(withdrawn.length,1);assert.match(updates[0].content[0].content.text,managed?/已拒绝/:/终端处理/);
 }finally{b.close();await f.close();}
});
test('HTTP abort affects only its own card; concurrent second request remains answerable',async()=>{
 const f=await fixture(),a=new AbortController();try{
  const first=f.post({},a.signal).catch(e=>e.name);const second=f.post();await wait(()=>interactionRows(f.directory,'run').length===2);const rows=interactionRows(f.directory,'run');a.abort();assert.equal(await first,'AbortError');await wait(()=>interactionRows(f.directory,'run').filter(r=>r.state==='pending').length===1);
  const live=interactionRows(f.directory,'run').find(r=>r.state==='pending');await atomicJson(path.join(f.directory,'interactions/run',live.id+'.answer'),{id:live.id,context:live.context,questionIndex:live.questionIndex,response:{outcome:{outcome:'selected',optionId:'reject_once'}}});assert.equal((await (await second).json()).hookSpecificOutput.decision.behavior,'deny');assert.equal(rows.length,2);
 }finally{await f.close();}
});
