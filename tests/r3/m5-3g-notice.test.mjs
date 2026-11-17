import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawn} from 'node:child_process';
import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';import {fakeSdkEnv} from '../support/fake-sdk.mjs';import {managedNoticeEvent,commandOwnsNotice,visibleRestartTimeoutNotice} from '../../stage/terminal-chat/managed-notice.mjs';
const forced='终端没有正常退出，已关闭并重开（保留上下文）。',read=f=>JSON.parse(fs.readFileSync(f));
const texts=h=>h.messages.map(m=>m.params?.update?.content?.text??'').join('\n'),count=(h,text)=>texts(h).split(text).length-1;
const intent=h=>read(h.dir+'/intents/'+h.sid+'.json'),binding=h=>read(h.dir+'/managed/'+h.sid+'.json');
// The asynchronous publisher may replace/recreate the intent while polling.
// Missing is still not acknowledged; all other read failures remain fatal.
const waitIntent=(h,predicate)=>waitFor(()=>{try{return predicate(intent(h));}catch(error){if(error.code==='ENOENT')return false;throw error;}});
async function restart(h,id=10){h.send({jsonrpc:'2.0',id,method:'session/prompt',params:{sessionId:h.sid,prompt:[{type:'text',text:'/restart-terminal'}]}});await waitIntent(h,i=>i.restartRequest);return intent(h).restartRequest;}
async function reload(t,h){
 h.child.stdin.end();await waitFor(()=>h.child.exitCode!==null,10000);
 const child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,M5_3F_FIXTURE:h.dir,...fakeSdkEnv(h.dir+'/sdk'),TERMINAL_CHAT_RUNTIME:h.dir+'/runtime.json',TERMINAL_CHAT_REGISTRY:h.dir,TERMINAL_CHAT_DAEMON_URL:'ws://127.0.0.1:6960/ws',PASEO_AGENT_ID:h.agentId,TERMINAL_CHAT_PASEO_CONFIG:h.dir+'/config.json',TERMINAL_CHAT_NO_WATCH:'1'}});
 const messages=[];let buffer='',stderr='';child.stdout.on('data',b=>{buffer+=b;let n;while((n=buffer.indexOf('\n'))>=0){messages.push(JSON.parse(buffer.slice(0,n)));buffer=buffer.slice(n+1);}});child.stderr.on('data',b=>stderr+=b);
 const send=m=>child.stdin.write(JSON.stringify(m)+'\n'),request=async(id,method,params={})=>{send({jsonrpc:'2.0',id,method,params});return waitFor(()=>messages.find(m=>m.id===id));};
 // Register cleanup before the fixture's directory cleanup by using after on
 // this test's returned promise rather than relying on hook ordering.
 const stop=async()=>{child.stdin.end();await waitFor(()=>child.exitCode!==null,10000);assert.equal(child.exitCode,0,stderr);};
 try{await request(1,'initialize');await request(2,'session/load',{sessionId:h.sid,cwd:h.dir});}catch(e){await stop();throw e;}
 return {...h,child,messages,send,request,stop};
}
function timeout(h,op,id='timeout-1'){h.put(h.dir+'/managed/'+h.sid+'.json',{...binding(h),state:'close-timeout',terminalVisible:true,lastVisibleRestartRequest:op,error:'technical timeout',notice:{id,operationId:op,kind:'visible-restart-timeout',text:visibleRestartTimeoutNotice}});}
for(const kind of ['forced','timeout'])test('cancel after restart request returns durable '+kind+' notice to poll',async t=>{
 const h=await bridgeHarness(t),op=await restart(h),notice=kind==='forced'?forced:visibleRestartTimeoutNotice;
 if(kind==='forced')h.put(h.dir+'/managed/'+h.sid+'.json',{...h.b,notice:{id:'force-1',operationId:op,kind:'forced-restart',text:forced}});else timeout(h,op);
 // Timeout final response can finish quickly, so cancel in the same event turn
 // as publication; forced success remains waiting for a changed run.
 h.send({jsonrpc:'2.0',method:'session/cancel',params:{sessionId:h.sid}});await waitFor(()=>h.messages.some(m=>m.id===10&&m.result?.stopReason==='cancelled'));await waitFor(()=>count(h,notice)===1);await waitIntent(h,i=>i.noticeAck===(kind==='forced'?'force-1':'timeout-1'));
 const r=await reload(t,h);try{await pause(650);assert.equal(count(r,notice),0);if(kind==='timeout'){
  const before=intent(h).restartRequest;r.send({jsonrpc:'2.0',id:30,method:'session/prompt',params:{sessionId:h.sid,prompt:[{type:'text',text:'/restart-terminal'}]}});await waitIntent(h,i=>i.restartRequest&&i.restartRequest!==before);const next=intent(h).restartRequest;timeout(h,next,'timeout-2');await waitFor(()=>r.messages.some(m=>m.id===30));assert.equal(count(r,notice),1);await waitIntent(h,i=>i.noticeAck==='timeout-2');
 }}finally{await r.stop();}
});
test('forced event is unacked while live command owns it; disconnect then load displays it',async t=>{
 const h=await bridgeHarness(t),op=await restart(h);h.put(h.dir+'/managed/'+h.sid+'.json',{...h.b,notice:{id:'force-disconnect',operationId:op,kind:'forced-restart',text:forced}});await pause(650);assert.equal(count(h,forced),0);assert.notEqual(intent(h).noticeAck,'force-disconnect');
 const r=await reload(t,h);try{await waitFor(()=>count(r,forced)===1);await waitIntent(h,i=>i.noticeAck==='force-disconnect');h.put(h.dir+'/managed/'+h.sid+'.json',{...binding(h),notice:{id:'force-next',operationId:'next',kind:'forced-restart',text:forced}});await waitFor(()=>count(r,forced)===2);await waitIntent(h,i=>i.noticeAck==='force-next');}finally{await r.stop();}
});
test('visible timeout produced with closed bridge is displayed then durably acked on load',async t=>{
 const h=await bridgeHarness(t);h.child.stdin.end();await waitFor(()=>h.child.exitCode!==null);timeout(h,'unowned-operation');assert.notEqual(intent(h).noticeAck,'timeout-1');
 const r=await reload(t,h);try{await waitFor(()=>count(r,visibleRestartTimeoutNotice)===1);await waitIntent(h,i=>i.noticeAck==='timeout-1');}finally{await r.stop();}
});
test('normal forced restart delivers exactly one result and persistent ack',async t=>{
 const h=await bridgeHarness(t),op=await restart(h);const reg={...h.reg,runId:'new-run'};h.put(h.dir+'/hidden.json',reg);h.put(h.dir+'/runs/new-run.json',reg);h.put(h.dir+'/managed/'+h.sid+'.json',{...h.b,runId:'new-run',epoch:2,lastRestartRequest:op,notice:{id:'normal-force',operationId:op,kind:'forced-restart',runId:'new-run',text:forced}});
 await waitFor(()=>h.messages.some(m=>m.id===10));await pause(700);assert.equal(count(h,forced),1);assert.equal(intent(h).noticeAck,'normal-force');const r=await reload(t,h);try{await pause(650);assert.equal(count(r,forced),0);}finally{await r.stop();}
});
test('only exact live operation owns an event, with cancellation and transport fenced',()=>{
 const b={state:'running',notice:{id:'n',operationId:'op',kind:'forced-restart',text:forced}},event=managedNoticeEvent(b),controller=new AbortController(),command={noticeOperation:'op',controller};assert(commandOwnsNotice(event,command));assert(!commandOwnsNotice(event,{...command,noticeOperation:'other'}));assert(!commandOwnsNotice(event,command,true));controller.abort();assert(!commandOwnsNotice(event,command));assert(!commandOwnsNotice(event,null));
});

test('a stale acked success notice cannot hide a new error or explicit retry with identical text',()=>{const b={state:'start-failed',runId:'r',epoch:2,error:'new failure',lastRestartRequest:'op-2',notice:{id:'old-success',kind:'forced-restart',text:forced}};const e=managedNoticeEvent(b);assert.notEqual(e.id,'old-success');assert.equal(e.text,'new failure');assert.notEqual(managedNoticeEvent({...b,lastRestartRequest:'op-3'}).id,e.id);});
