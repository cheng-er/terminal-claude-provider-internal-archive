import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';import {bridgeHarness,waitFor,pause} from './m5-3f-bridge-harness.mjs';
const forced='终端没有正常退出，已关闭并重开（保留上下文）。';
test('unowned forced restart notice is polled once and durably acknowledged',async t=>{
 const h=await bridgeHarness(t);h.put(h.dir+'/managed/'+h.sid+'.json',{...h.b,notice:{id:'forced',kind:'forced-restart',runId:h.b.runId,text:forced}});await pause(700);
 assert.equal(h.messages.filter(m=>m.params?.update?.content?.text?.includes(forced)).length,1);assert.equal(JSON.parse(fs.readFileSync(h.dir+'/intents/'+h.sid+'.json')).noticeAck,'forced');
});
test('visible close-timeout restart returns ordinary Chinese guidance without System Error or terminal writes',async t=>{
 const h=await bridgeHarness(t);let timeout={...h.b,state:'close-timeout',terminalVisible:true,error:'RAW stop failure',notice:{id:'timeout',text:'RAW stop failure'}};h.put(h.dir+'/managed/'+h.sid+'.json',timeout);await pause(600);
 const pending=h.request(99,'session/prompt',{sessionId:h.sid,prompt:[{type:'text',text:'/restart-terminal'}]});
 await waitFor(()=>JSON.parse(fs.readFileSync(h.dir+'/intents/'+h.sid+'.json')).restartRequest);const intent=JSON.parse(fs.readFileSync(h.dir+'/intents/'+h.sid+'.json'));h.put(h.dir+'/managed/'+h.sid+'.json',{...timeout,lastRestartRequest:intent.restartRequest});
 const reply=await pending;assert(!reply.error);assert.equal(reply.result.stopReason,'end_turn');const texts=h.messages.filter(m=>m.params?.update?.content?.text).map(m=>m.params.update.content.text);assert.equal(texts.join('\n').split('终端没有按时退出。').length-1,1,'exactly once across assistant timeline');assert(!texts.some(x=>x.includes('RAW stop failure')||x.includes('[System Error]')));assert.deepEqual(h.writes(),[]);
 h.put(h.dir+'/managed/'+h.sid+'.json',{...h.b,error:null,notice:timeout.notice});await pause(600);assert(!h.messages.some(m=>m.params?.update?.content?.text?.includes('RAW stop failure')),'the acknowledged timeout must not replay after recovery');
});
const put=(d,n,v)=>{const p=path.join(d,n);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,typeof v==='string'?v:JSON.stringify(v));};
const snapshot=d=>fs.readdirSync(d,{recursive:true}).sort().map(n=>{const p=path.join(d,n);return fs.statSync(p).isFile()?[n,fs.readFileSync(p).toString('base64'),fs.statSync(p).mtimeMs]:[n];});
for(const bad of [false,true])test('read-only rollback preflight '+(bad?'rejects each unsafe record and corrupt JSON':'accepts finished/restored records'),t=>{
 const d=fs.mkdtempSync(path.join(import.meta.dirname,'.test-3f-r3-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));
 put(d,'managed/terminal-ok.json',{state:'running'});put(d,'takeover/done.json',{state:'done'});put(d,'takeover/restored.json',{state:'failed',recovery:{inPlaceRestored:true}});put(d,'takeover/completed.json',{state:'failed',recovery:{hiddenRestartReady:true,hiddenRestartCompleted:true}});
 if(bad){put(d,'managed/terminal-timeout.json',{state:'close-timeout',runId:'run-1',terminalId:'term-1'});for(const [id,row]of Object.entries({failed:{state:'failed'},pending:{state:'done',pendingVisibleExit:true},preparing:{state:'done',recovery:{mode:'preparing-hidden-restart'}},ready:{state:'done',recovery:{hiddenRestartReady:true}},visible:{state:'done',terminalVisible:true}}))put(d,'takeover/'+id+'.json',row);put(d,'takeover/corrupt.json','{');put(d,'runs/broken.json','broken');}
 const before=snapshot(d),r=spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/tools/rollback-preflight.mjs'),d],{encoding:'utf8',windowsHide:true});
 assert.equal(r.status,bad?1:0,r.stderr);const out=JSON.parse(r.stdout);assert.deepEqual(snapshot(d),before,'all bytes and mtimes remain unchanged');assert.equal(out.closeTimeout.length,bad?1:0);assert.equal(out.unfinishedTakeover.length,bad?5:0);assert.equal(out.badJson.length,bad?2:0);if(bad){assert.equal(out.closeTimeout[0].runId,'run-1');assert(out.unfinishedTakeover.some(x=>x.file==='takeover/preparing.json'));}
});
