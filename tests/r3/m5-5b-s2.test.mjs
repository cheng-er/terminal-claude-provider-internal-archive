import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import fsp from 'node:fs/promises';import path from 'node:path';import {pathToFileURL} from 'node:url';
import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';
import {SubagentReader} from '../../stage/terminal-chat/plugin/server/reader.mjs';
import {createPermissionRequest} from '../../stage/terminal-chat/permission.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {context,permissionHook,environment,selected} from './stage3a/helpers.mjs';
const sample=JSON.parse(fs.readFileSync(new URL('./fixtures/m5-5b-records.json',import.meta.url),'utf8'));
const has=(h,s)=>h.messages.some(m=>JSON.stringify(m.params?.update??'').includes(s));
const append=(h,text,id)=>fs.appendFileSync(h.file,JSON.stringify({type:'assistant',uuid:id,sessionId:h.sessionId,message:{role:'assistant',content:[{type:'text',text}]}})+'\n');
const childDir=h=>path.join(path.dirname(h.file),path.basename(h.file,'.jsonl'),'subagents');
const child=(sessionId,text,id='child')=>({type:'assistant',uuid:id,isSidechain:true,agentId:'good',sessionId,message:{role:'assistant',content:[{type:'text',text}]}});
for(const missing of [false,true])test('M5-5b S2 F1 '+(missing?'missing':'foreign')+' child identity cannot freeze or drop main records and healthy progress survives removal',async t=>{
 const h=await bridgeHarness(t),dir=childDir(h);fs.mkdirSync(dir,{recursive:true});const bad=path.join(dir,'agent-bad.jsonl');
 const record=child('foreign','BAD PRIVATE CHILD');if(missing)delete record.sessionId;fs.writeFileSync(bad,JSON.stringify(record)+'\n');
 sample.parent.forEach(r=>fs.appendFileSync(h.file,JSON.stringify({...r,sessionId:h.sessionId})+'\n'));
 fs.writeFileSync(path.join(dir,'agent-good.meta.json'),JSON.stringify({toolUseId:'parent-tool'}));fs.writeFileSync(path.join(dir,'agent-good.jsonl'),JSON.stringify(child(h.sessionId,'GOOD PROGRESS 1'))+'\n');
 append(h,'MAIN-LOST-1','main-1');await waitFor(()=>has(h,'MAIN-LOST-1'));await waitFor(()=>has(h,'GOOD PROGRESS 1'));
 append(h,'MAIN-WHILE-BAD-2','main-2');await waitFor(()=>has(h,'MAIN-WHILE-BAD-2'));
 fs.unlinkSync(bad);append(h,'MAIN-AFTER-3','main-3');fs.appendFileSync(path.join(dir,'agent-good.jsonl'),JSON.stringify(child(h.sessionId,'GOOD PROGRESS 2','child-2'))+'\n');
 await waitFor(()=>has(h,'MAIN-AFTER-3')&&has(h,'GOOD PROGRESS 2'));for(const s of ['MAIN-LOST-1','MAIN-WHILE-BAD-2','MAIN-AFTER-3'])assert(has(h,s));
 assert(!has(h,'BAD PRIVATE CHILD'));assert(!has(h,'无法读取终端会话'));
});
test('M5-5b S2 F1 child disappearing between readdir and open cannot lose main records',async t=>{
 const h=await bridgeHarness(t,{configure:({dir})=>{const file=path.join(dir,'disappear.mjs');fs.writeFileSync(file,`import fsp from 'node:fs/promises';import fs from 'node:fs';const open=fsp.open;fsp.open=async function(p,...args){if(String(p).endsWith('agent-racy.jsonl')&&fs.existsSync(p)){fs.unlinkSync(p);throw Object.assign(Error('removed after readdir'),{code:'ENOENT'});}return open.call(this,p,...args);};`);return ['--import',pathToFileURL(file).href];}});
 const dir=childDir(h);fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'agent-racy.jsonl'),JSON.stringify(child(h.sessionId,'RACY'))+'\n');append(h,'MAIN-DURING-UNLINK','racy-main');await waitFor(()=>has(h,'MAIN-DURING-UNLINK'));append(h,'MAIN-AFTER-UNLINK','racy-main-2');await waitFor(()=>has(h,'MAIN-AFTER-UNLINK'));assert(!has(h,'无法读取终端会话'));
});
for(const code of ['EPERM','EBUSY'])test('M5-5b S2 F1 '+code+' is isolated per child warned once and retried next poll',async t=>{
 const dir=fs.mkdtempSync(path.join(process.env.TEMP,'m5-5b-s2-reader-')),sub=path.join(dir,'s/subagents');fs.mkdirSync(sub,{recursive:true});const reg={sessionId:'s',transcriptPath:path.join(dir,'s.jsonl')},file=path.join(sub,'agent-bad.jsonl'),reader=new SubagentReader(),open=fsp.open;
 fs.writeFileSync(file,JSON.stringify({...child('s','RETRIED CHILD'),agentId:'bad'})+'\n');fs.writeFileSync(path.join(sub,'agent-good.jsonl'),JSON.stringify(child('s','HEALTHY CHILD'))+'\n');let fail=true;
 fsp.open=async function(p,...args){if(String(p)===file&&fail)throw Object.assign(Error('fixture '+code),{code});return open.call(this,p,...args);};
 t.after(async()=>{fsp.open=open;await reader.close();fs.rmSync(dir,{recursive:true,force:true});});
 const a=await reader.poll(reg),b=await reader.poll(reg);assert(a.agents.some(x=>x.agentId==='good'));assert.equal(a.warnings.length,1);assert.equal(b.warnings.length,0);fail=false;const c=await reader.poll(reg);assert(c.agents.find(x=>x.agentId==='bad')?.records.some(r=>JSON.stringify(r).includes('RETRIED CHILD')));
});
const permission=suggestions=>createPermissionRequest({hook:{...permissionHook,permission_suggestions:suggestions},context,hookTimeoutSeconds:600},environment().deps);
const rule=(toolName,ruleContent,destination='localSettings')=>({type:'addRules',rules:[{toolName,ruleContent}],behavior:'allow',destination});
test('M5-5b S2 F2 only setMode or directory suggestions never offer always allow',()=>{
 for(const suggestion of [{type:'setMode',mode:'acceptEdits',destination:'session'},{type:'addDirectories',directories:['placeholder'],destination:'userSettings'},{type:'removeDirectories',directories:['placeholder'],destination:'session'}]){const p=permission([suggestion]);assert(!p.params.options.some(o=>o.optionId==='allow_always'));assert(!p.answer(selected('allow_always'),context));p.cancel();}
});
test('M5-5b S2 F2 mixed suggestions return only native normalized rule updates',async()=>{
 const allowed=rule('Bash','npm test:*'),p=permission([{type:'setMode',mode:'acceptEdits',destination:'session'},allowed,{type:'addDirectories',directories:['placeholder'],destination:'userSettings'},{type:'replaceRules',rules:[],behavior:42,destination:'session'}]);assert(p.answer(selected('allow_always'),context));assert.deepEqual((await p.result).body.hookSpecificOutput.decision.updatedPermissions,[allowed]);
});
test('M5-5b S2 F2 every rule and its individual scope is visible including more than three rules',()=>{
 const suggestions=[rule('Bash','npm test:*'),rule('Read','project/**','projectSettings'),rule('Edit','session-only/**','session'),rule('Read','global/**','userSettings')],p=permission(suggestions),params=p.params,content=params.toolCall.content.map(c=>c.content?.text??'').join('\n');
 for(const [rule,scope]of [['Bash(npm test:*)','本项目，仅本机'],['Read(project/**)','本项目，随项目共享'],['Edit(session-only/**)','仅本次会话'],['Read(global/**)','所有项目，写入全局配置 ~/.claude/settings.json']])assert(content.split('\n').some(line=>line.includes(rule)&&line.includes(scope)),rule+' scope must be on its own line');
 assert.match(params.options.find(o=>o.optionId==='allow_always').name,/4/);p.cancel();
});
test('M5-5b S2 F2 once deny expiration and terminal late answer policies remain unchanged with mixed suggestions',async()=>{
 const suggestions=[rule('Bash','npm test:*'),{type:'setMode',mode:'acceptEdits',destination:'userSettings'}];for(const id of ['allow_once','reject_once']){const p=permission(suggestions);p.answer(selected(id),context);assert.deepEqual((await p.result).body.hookSpecificOutput.decision,{behavior:id==='allow_once'?'allow':'deny'});}
 const env=environment(),p=createPermissionRequest({hook:{...permissionHook,permission_suggestions:suggestions},context,hookTimeoutSeconds:600},env.deps);env.advance(595000);assert(!p.answer(selected('allow_always'),context));assert.equal((await p.result).state,'expired');const late=permission(suggestions);assert(late.terminalHandled());assert(!late.answer(selected('allow_always'),context));
});
for(const delivered of [false,true])test('M5-5b S2 F5 '+(delivered?'delivered compact stops as incomplete':'queued compact cancellation stays cancelled')+' live and cold replay',async t=>{
 const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-5b-s2-compact-')),updates=[],options={directory,terminalId:'t',runId:'r',managed:true,emit:u=>updates.push(u),inspect:async()=>({box:true,busy:false}),write(){}};let q=new DeliveryQueue(options);q.kick=()=>{};t.after(async()=>{await q.close();fs.rmSync(directory,{recursive:true,force:true});});
 const [e]=q.enqueue({messageId:'compact',prompt:[{type:'text',text:'/compact'}]});if(delivered){e.state='delivered';e.startOffset=0;e.writtenAt=1;q.card(e);}q.closeCards([e.id]);
 const check=u=>{if(delivered){assert.equal(u.status,'failed');assert.equal(u.title,'压缩未完成，请查看终端');}else{assert.match(JSON.stringify(u),/已取消/);assert(!JSON.stringify(u).includes('压缩未完成'));assert.notEqual(u.rawInput?.compaction,true);}};
 check(updates.at(-1));
 if(!delivered){const [cancelled]=q.enqueue({messageId:'already-cancelled',prompt:[{type:'text',text:'/compact'}]});q.settle(cancelled,'cancelled','已取消');q.closeCards([cancelled.id]);check(updates.at(-1));
  // A c0 snapshot may already carry the wrong incomplete marker on a never-sent cancellation.
  cancelled.compactionIncomplete=true;cancelled.cardSnapshot={...cancelled.cardSnapshot,title:'压缩未完成，请查看终端',status:'failed'};q.save();}
 await q.close();q=new DeliveryQueue(options);q.kick=()=>{};updates.length=0;q.replay();for(const u of updates.filter(u=>u.sessionUpdate==='tool_call_update'))check(u);
});
