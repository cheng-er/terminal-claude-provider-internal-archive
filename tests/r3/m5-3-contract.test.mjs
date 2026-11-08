import test from 'node:test';
import assert from 'node:assert/strict';
import {createQuestionRequest} from '../../stage/terminal-chat/question.mjs';
import {createPermissionRequest} from '../../stage/terminal-chat/permission.mjs';
import {UsageMapper} from '../../stage/terminal-chat/usage.mjs';
const context={sessionId:'acp',claudeSessionId:'claude',terminalId:'t',runEpoch:'run'};
const deps={getContext:()=>context};
test('unsupported questions deny in both visible and managed terminals',async()=>{
 for(const managed of [true,false]){const q=createQuestionRequest({hook:{session_id:'claude',hook_event_name:'PreToolUse',tool_name:'AskUserQuestion',tool_input:{questions:[{question:'Choose',multiSelect:true,allowFreeText:true,options:[{label:'a'},{label:'b'}]}]}},context,managed,hookTimeoutSeconds:1800},deps);const done=await q.result;assert.equal(done.body.hookSpecificOutput.permissionDecision,'deny');assert.match(done.notice.content.text,/已请它改在正文里问/);}
});
test('managed deadline denies without waiting for a chooser; traditional hands back',async()=>{
 for(const managed of [true,false]){let now=1000;const r=createPermissionRequest({hook:{session_id:'claude',hook_event_name:'PermissionRequest',tool_name:'Bash',tool_input:{}},context,managed,hookTimeoutSeconds:1800},{...deps,now:()=>now,setTimer:()=>0,clearTimer:()=>{}});now+=1795000;r.refresh();const done=await r.result;assert.equal(done.body===''?'empty':done.body.hookSpecificOutput.decision.behavior,managed?'deny':'empty');assert.match(done.statusText,managed?/已拒绝/:/终端处理/);assert.equal(r.answer({outcome:{outcome:'selected',optionId:'allow_once'}},context),false);}
});
test('context occupancy includes output tokens and model capacity',()=>{
 const u=new UsageMapper({model:'claude-opus-4-6[1m]'}).observe({type:'assistant',message:{id:'a',usage:{input_tokens:2,cache_creation_input_tokens:10,cache_read_input_tokens:20,output_tokens:99}}});assert.equal(u?.used,131);assert.equal(u?.size,1000000);
});
