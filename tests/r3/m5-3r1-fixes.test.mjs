import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {Streaming,streamFile} from '../../stage/terminal-chat/streaming.mjs';
import * as interactions from '../../stage/terminal-chat/interactions.mjs';
import {UsageMapper,modelCapacity} from '../../stage/terminal-chat/usage.mjs';
import {hookSettings} from '../../stage/terminal-chat/hook-settings.mjs';import {owned,options,planDeploy,applyDeploy,planRollback,atomic} from '../../stage/terminal-chat/deployment.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
const tmp=()=>fs.mkdtempSync(path.join(import.meta.dirname,'tmp/m5-3r1-'));
const put=(f,r)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(r));};
for(const before of [false,true])for(const seconds of [1,20])test(`I1 distinct hook/API ids; transcript ${seconds}s earlier; transcript-first=${before}`,()=>{
 const directory=tmp(),out=[],at=Date.now(),s=new Streaming({directory,terminalId:'t',runId:'run',emit:u=>out.push(u.content.text),activity:{hook(){}}});fs.mkdirSync(directory+'/streams');
 const record={type:'assistant',uuid:'record',sessionId:'s',timestamp:new Date(at-seconds*1000).toISOString(),message:{id:'msg_api',content:[{type:'text',text:'unique full reply'}]}};
 if(before)assert.equal(s.transcript(record),false);
 put(streamFile(directory,'t','run'),{});fs.writeFileSync(streamFile(directory,'t','run'),JSON.stringify({hook_event_name:'MessageDisplay',runId:'run',session_id:'s',turn_id:'turn',message_id:'display-uuid',index:0,delta:'unique full reply',final:true,receivedAt:at})+'\n');s.poll();
 if(before)assert.deepEqual(out,[]);else{assert.equal(s.transcript(record),true);assert.deepEqual(out,['unique full reply']);}
});
test('I1 exact text takes precedence over another shorter compatible prefix',()=>{
 const directory=tmp(),out=[],s=new Streaming({directory,terminalId:'t',runId:'run',emit:u=>out.push(u),activity:{hook(){}}});fs.mkdirSync(directory+'/streams');
 const rows=['hello','hello world'].map((delta,i)=>({hook_event_name:'MessageDisplay',runId:'run',session_id:'s',turn_id:'turn',message_id:'display'+i,index:0,delta,final:true,receivedAt:Date.now()}));fs.writeFileSync(streamFile(directory,'t','run'),rows.map(JSON.stringify).join('\n')+'\n');s.poll();
 assert.equal(s.transcript({type:'assistant',uuid:'record',sessionId:'s',message:{id:'api',content:[{type:'text',text:'hello world'}]}}),true);assert.match(s.mapping.record,/display1$/);
});
test('I2 abandoned or past-deadline pending rows unblock gate, expire visibly and are not reissued by fresh bridge',async()=>{
 const directory=tmp(),context={sessionId:'acp',claudeSessionId:'c',terminalId:'t',runEpoch:'run'},params={sessionId:'acp',toolCall:{toolCallId:'tool'},options:[]};
 put(directory+'/interactions/run/request.json',{id:'request',context,state:'pending',deadline:Date.now()-10,owner:{pid:2147483647,token:'dead'},params,questionIndex:0});
 assert.equal(interactions.pendingInteraction(directory,'run'),false);const row=interactions.interactionRows(directory,'run')[0];assert.equal(row.state,'cancelled');assert.equal(row.httpFinished,false);assert.match(row.completion.update.title,/已失效/);
 let calls=0,withdrawn=0;const emitted=[];const b=new interactions.InteractionBridge({directory,terminalId:'t',runId:'run',sessionId:'acp',requestPermission:async()=>calls++,withdrawPermission:async()=>withdrawn++,emit:u=>emitted.push(u)});await b.poll();await new Promise(r=>setTimeout(r,5));assert.equal(calls,0);assert.equal(withdrawn,1);assert.equal(emitted.length,1);b.close();
});
test('M1 a broken withdrawal never blocks later pending chooser or status publication',async()=>{
 const directory=tmp(),context={sessionId:'acp',claudeSessionId:'c',terminalId:'t',runEpoch:'run'},params={sessionId:'acp',toolCall:{toolCallId:'tool'},options:[]};
 put(directory+'/interactions/run/a.json',{id:'a',context,state:'expired',httpFinished:true,params,completion:{update:{title:'expired'}}});put(directory+'/interactions/run/b.json',{id:'b',context,state:'pending',params,questionIndex:0});
 let calls=0;const out=[];const b=new interactions.InteractionBridge({directory,terminalId:'t',runId:'run',sessionId:'acp',requestPermission:()=>{calls++;return new Promise(()=>{});},withdrawPermission:async()=>{throw Error('daemon offline');},emit:u=>out.push(u)});await b.poll();await new Promise(r=>setTimeout(r,10));assert.equal(calls,1);assert.equal(out.length,1);b.close();
});
test('M2 unknown [1m] model capacity and missing-input usage follow native stream guards',()=>{
 for(const id of ['opus[1m]','claude-sonnet-4-5[1m]','unknown[1M] '])assert.equal(modelCapacity(id),1000000);
 const m=new UsageMapper({model:'claude-opus-4-6'});assert.equal(m.observe({type:'assistant',message:{id:'api',usage:{cache_read_input_tokens:20,output_tokens:5}}}),null);
});
test('private command hooks exactly equal deployment string and fallback notification is declared',()=>{
 const runtimeFile='D:\\state\\runtime.json',s=hookSettings({port:18460,runtimeFile}),global=owned({runtime:runtimeFile,hookPort:18460});assert.equal(s.hooks.SessionStart[0].hooks[0].command,global.command);assert.equal(s.hooks.Notification[0].matcher,'permission_prompt');
});
test('M3 interactive global hooks explicit opt-in, append preserving attention, idempotent and byte rollback',()=>{
 const d=tmp(),settings=d+'/settings.json',config=d+'/config.json',state=d+'/state.json';const original=Buffer.from(JSON.stringify({hooks:{PermissionRequest:[{hooks:[{type:'command',command:'attention.sh ask'}]}],PreToolUse:[{matcher:'AskUserQuestion',hooks:[{type:'command',command:'attention.sh ask'}]}]}}));fs.writeFileSync(settings,original);fs.writeFileSync(config,'{}');
 const argv=['--settings',settings,'--config',config,'--state',state,'--url','ws://127.0.0.1:6960/ws','--hook-port','18460'];assert(!owned(options(argv)).httpHooks.PermissionRequest);
 const o=options([...argv,'--interaction-hooks']);assert(owned(o).httpHooks.PermissionRequest);applyDeploy(o,planDeploy(o));const first=fs.readFileSync(settings);applyDeploy(o,planDeploy(o));assert(fs.readFileSync(settings).equals(first));const current=JSON.parse(fs.readFileSync(settings));assert.equal(current.hooks.PermissionRequest.length,2);assert.equal(current.hooks.PreToolUse.length,2);assert.equal(current.hooks.PreToolUse[1].matcher,'AskUserQuestion');
 for(const c of planRollback(o).changes)atomic(c.file,c.after);assert(fs.readFileSync(settings).equals(original));
});
for(const managed of [true,false])test(`M5 missing-transcript guidance matches managed=${managed}`,async()=>{
 const directory=tmp(),q=new DeliveryQueue({directory,terminalId:'t',runId:'run',managed,inspect:async()=>({ready:true,sessionId:'c',transcriptPath:directory+'/missing'}),write:async()=>{throw Error('must not write');},emit(){}});
 try{const e=q.enqueue({prompt:[{type:'text',text:'hello'}]})[0];clearTimeout(q.timer);q.timer=null;await q.step();assert.equal(e.state,'queued');assert.match(e.reason,managed?/restart-terminal/:/原终端/);if(!managed)assert(!e.reason.includes('/restart-terminal'));}finally{await q.close();}
});
test('M3 rollback after unrelated user edit removes owned matcher group and retains attention/settings',()=>{
 const d=tmp(),o=options(['--settings',d+'/settings.json','--config',d+'/config.json','--state',d+'/state.json','--url','ws://127.0.0.1:6960/ws','--hook-port','18460','--interaction-hooks']);
 put(o.settings,{hooks:{PreToolUse:[{matcher:'AskUserQuestion',hooks:[{type:'command',command:'attention.sh ask'}]}]}});put(o.config,{});applyDeploy(o,planDeploy(o));const s=JSON.parse(fs.readFileSync(o.settings));s.userTheme='keep';put(o.settings,s);for(const c of planRollback(o).changes)atomic(c.file,c.after);const final=JSON.parse(fs.readFileSync(o.settings));assert.equal(final.userTheme,'keep');assert.deepEqual(final.hooks.PreToolUse,[{matcher:'AskUserQuestion',hooks:[{type:'command',command:'attention.sh ask'}]}]);assert(!final.hooks.PermissionRequest);
});
