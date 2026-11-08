import test from 'node:test';
import assert from 'node:assert/strict';
import {createQuestionRequest} from '../../stage/terminal-chat/question.mjs';
const context={sessionId:'acp',claudeSessionId:'c',terminalId:'t',runEpoch:'run'};
const make=q=>createQuestionRequest({hook:{hook_event_name:'PreToolUse',session_id:'c',tool_name:'AskUserQuestion',tool_input:{questions:[q]}},context,managed:true,hookTimeoutSeconds:1800},{getContext:()=>context});
const options=[{label:'方案甲',description:'第一项说明。'.repeat(60)},{label:'方案乙',description:'第二项说明'},{label:'保持现状'}];
const detail=p=>p.toolCall.content.map(b=>b.content.text).join('\n');
const select=(r,i)=>r.answer({outcome:{outcome:'selected',optionId:r.params.options[i].optionId}},context,r.questionIndex);
test('M5-6 R17 single question separates labels and descriptions and preserves answer identity',async()=>{
 const q={question:'请在这三个方案中选择一个',options},r=make(q);
 try{const p=r.params;assert.deepEqual(p.options.map(o=>o.name),options.map(o=>o.label));assert.deepEqual(p.options.map(o=>o.optionId),options.map((_,i)=>`${r.requestId}:0:${i}`));assert.equal(p.toolCall.title,q.question);assert.equal(detail(p),options.filter(o=>o.description).map(o=>`· ${o.label}：${o.description}`).join('\n'));assert(!detail(p).includes(q.question));assert(select(r,1));assert.equal((await r.result).body.hookSpecificOutput.updatedInput.answers[q.question],'方案乙');}finally{r.cancel();}
});
test('M5-6 R17 multi question keeps toggle submit and original ordered label answers',async()=>{
 const q={question:'多选需要的功能',multiSelect:true,options},r=make(q);
 try{assert.deepEqual(r.params.options.map(o=>o.name),['选 方案甲','选 方案乙','选 保持现状']);const descriptions=detail(r.params);assert(!descriptions.includes(q.question));assert(select(r,1));assert(select(r,0));assert.deepEqual(r.params.options.map(o=>o.name),['取消 方案甲','取消 方案乙','选 保持现状','提交']);assert.deepEqual(r.params.options.map(o=>o.optionId),[0,1,2,'submit'].map(i=>`${r.requestId}:2:${i}`));assert.equal(detail(r.params),descriptions);assert.match(r.params.toolCall.title,/已选：方案甲、方案乙/);assert(select(r,3));assert.equal((await r.result).body.hookSpecificOutput.updatedInput.answers[q.question],'方案甲, 方案乙');}finally{r.cancel();}
});
test('M5-6 R17 question without descriptions uses short instruction instead of raw input fallback',()=>{
 for(const multiSelect of [false,true]){const r=make({question:'没有说明的问题',multiSelect,options:[{label:'甲'},{label:'乙',description:''}]});try{assert.equal(detail(r.params),multiSelect?'选择所需选项后提交。':'请选择下方选项。');assert(!detail(r.params).includes('没有说明的问题'));assert.equal(r.params.toolCall.title.split('没有说明的问题').length-1,1);}finally{r.cancel();}}
});
