import test from 'node:test';
import assert from 'node:assert/strict';
import {claudeAgentHookProvider as hooks} from '../../probe/source-0.15.2/node_modules/@getpaseo/server/dist/server/terminal/agent-hooks/claude/claude.js';
import {computeNotificationPlan as plan} from '../../probe/source-0.15.2/node_modules/@getpaseo/server/dist/server/server/agent-attention-policy.js';

test('M5-7 A same terminal turn Stop then idle_prompt maps to two attention states',async()=>{
 const events=[];
 for(const [at,event,payload] of [[0,'UserPromptSubmit',{}],[1000,'Stop',{}],[61000,'Notification',{notification_type:'idle_prompt'}]]){
  events.push({terminalId:'hidden-t1',turn:'turn-1',at,event,state:await hooks.resolveActivity({event,input:{isTTY:false,read:async()=>JSON.stringify(payload)}})});
 }
 assert.deepEqual(events.map(e=>e.state),['running','idle','needs-input']);
 console.log(JSON.stringify({samePathHookSequence:events}));
});
test('M5-7 A ACP focus cannot suppress terminal attention but visible terminal focus can',()=>{
 const state={appVisible:true,focusedAgentId:'acp-1',focusedTerminalId:null,lastActivityAtMs:1000};
 const run=(s,target)=>plan({allStates:[s],focusTarget:target,pushEligible:true,nowMs:1000});
 assert.deepEqual(run(state,{kind:'terminal',id:'hidden-t1'}),{inAppRecipientIndex:0,shouldPush:false});
 assert.deepEqual(run(state,{kind:'agent',id:'acp-1'}),{inAppRecipientIndex:null,shouldPush:false});
 assert.deepEqual(run({...state,focusedTerminalId:'hidden-t1'},{kind:'terminal',id:'hidden-t1'}),{inAppRecipientIndex:null,shouldPush:false});
 assert.equal(run({...state,lastActivityAtMs:null},{kind:'terminal',id:'hidden-t1'}).shouldPush,true);
});
