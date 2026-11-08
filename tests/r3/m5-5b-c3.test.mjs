import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';
import {createPermissionRequest} from '../../stage/terminal-chat/permission.mjs';
import {environment,selected} from './stage3a/helpers.mjs';
const rules=[{type:'addRules',rules:[{toolName:'Bash',ruleContent:'npm test:*'}],behavior:'allow',destination:'localSettings'},{type:'addRules',rules:[{toolName:'Read',ruleContent:'global/**'}],behavior:'allow',destination:'userSettings'}];
async function pending(h,{tool='Bash',input={command:'echo safe'},prior=true,id='saved-rule'}={}){
 if(prior){fs.appendFileSync(h.file,JSON.stringify({...h.record('',id),message:{role:'assistant',content:[{type:'tool_use',id,name:tool,input}]}})+'\n');await waitFor(()=>h.messages.some(m=>m.params?.update?.toolCallId===id));}
 const context={sessionId:h.sid,claudeSessionId:h.sessionId,terminalId:h.b.terminalId,runEpoch:h.b.runId},env=environment();env.change(context);const p=createPermissionRequest({hook:{hook_event_name:'PermissionRequest',session_id:h.sessionId,tool_use_id:id,tool_name:tool,tool_input:input,permission_suggestions:rules},context,hookTimeoutSeconds:600},env.deps);
 const file=path.join(h.dir,'interactions',h.b.runId,id+'.json'),row={id,state:'pending',questionIndex:0,deadline:Date.now()+60000,context,params:p.params};h.put(file,row);const rpc=await waitFor(()=>h.messages.find(m=>m.method==='session/request_permission'&&m.params.toolCall.toolCallId===id));return {p,env,file,row,rpc,id,context};
}
const updates=(h,id)=>h.messages.filter(m=>m.params?.update?.toolCallId===id).map(m=>m.params.update);
const text=u=>u.content?.map(c=>c.content?.text??'').join('\n')??'';
const assertDetail=(u,original)=>{assert.equal(u.kind,'other');assert(text(u).includes(original),'original command/file preview remains');assert(text(u).includes('Bash(npm test:*)'));assert(text(u).includes('Read(global/**)'));assert(text(u).includes('全局配置 ~/.claude/settings.json'));};
test('M5-5b C3 cached Bash Read and Edit snapshots receive original preview and all saved rules before permission RPC',async t=>{
 const h=await bridgeHarness(t);for(const [tool,input,original]of [['Bash',{command:'echo safe'},'$ echo safe'],['Read',{file_path:'placeholder/read.txt'},'placeholder/read.txt'],['Edit',{file_path:'placeholder/edit.txt',old_string:'before',new_string:'after'},'placeholder/edit.txt']]){
  const r=await pending(h,{tool,input,id:'cached-'+tool});t.after(()=>r.p.cancel());const index=h.messages.indexOf(r.rpc),u=h.messages.slice(0,index).filter(m=>m.params?.update?.toolCallId===r.id).at(-1)?.params.update;assertDetail(u,original);assert.deepEqual(r.rpc.params.toolCall.rawInput,input);
 }
});
test('M5-5b C3 updating cached permission snapshots keeps one tool identity and creates no duplicate card',async t=>{
 const h=await bridgeHarness(t),r=await pending(h);t.after(()=>r.p.cancel());const us=updates(h,r.id);assert.equal(us.filter(u=>u.sessionUpdate==='tool_call').length,1);assert.equal(us.filter(u=>u.sessionUpdate==='tool_call_update'&&text(u).includes('总是允许')).length,1);const cards=new Map();for(const u of us)cards.set(u.toolCallId,{...cards.get(u.toolCallId),...u});assert.equal(cards.size,1);assertDetail(cards.get(r.id),'$ echo safe');
});
test('M5-5b C3 repeated mailbox polls send exactly one snapshot refresh and one approval request',async t=>{
 const h=await bridgeHarness(t),r=await pending(h);t.after(()=>r.p.cancel());await pause(1200);assert.equal(h.messages.filter(m=>m.method==='session/request_permission'&&m.params.toolCall.toolCallId===r.id).length,1);assert.equal(updates(h,r.id).filter(u=>text(u).includes('总是允许')).length,1);
});
test('M5-5b C3 missing cached snapshot is populated before permission RPC with unchanged option identities',async t=>{
 const h=await bridgeHarness(t),r=await pending(h,{prior:false});t.after(()=>r.p.cancel());const us=h.messages.slice(0,h.messages.indexOf(r.rpc)).filter(m=>m.params?.update?.toolCallId===r.id);assert.equal(us.length,1);assertDetail(us[0].params.update,'$ echo safe');assert.deepEqual(r.rpc.params.options.map(o=>[o.optionId,o.kind]),[['allow_once','allow_once'],['allow_always','allow_always'],['reject_once','reject_once']]);
});
test('M5-5b C3 expired or terminal-first mailbox requests reject late approval answers without an answer file',async t=>{
 const h=await bridgeHarness(t);for(const expired of [true,false]){const r=await pending(h,{id:'late-'+expired});t.after(()=>r.p.cancel());if(expired)r.env.advance(595000);else r.p.terminalHandled();r.row.state=expired?'expired':'cancelled';r.row.httpFinished=true;r.row.completion=await r.p.result;h.put(r.file,r.row);assert.equal(r.p.answer(selected('allow_always'),r.context),false);h.send({jsonrpc:'2.0',id:r.rpc.id,result:selected('allow_always')});await pause(300);assert(!fs.existsSync(r.file.replace(/\.json$/,'.answer')));assert.equal(h.messages.filter(m=>m.method==='session/request_permission'&&m.params.toolCall.toolCallId===r.id).length,1);}
});
