import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {saveImages,sweep,MAX_IMAGE_BYTES} from '../../stage/terminal-chat/attachments.mjs';
import {cleanupAttachments,retainedArchives} from '../../stage/terminal-chat/attachment-retention.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {imageBlock} from './m5-3e-image-fixtures.mjs';
import {spawnSync} from 'node:child_process';
async function fixture(t){const dir=await fs.mkdtemp(path.join(import.meta.dirname,'tmp','3e-image-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));return {dir,root:path.join(dir,'attachments')};}
const request=(agentId='agent',messageKey='m',blocks=[imageBlock()])=>({agentId,messageKey,blocks});
test('sweep protects case-insensitive IDs, skips junk files, prunes old tmp/orphans but keeps fresh and referenced images',async t=>{
 const {root}=await fixture(t),saved=await saveImages(request('Agent'),{root}),d=path.dirname(saved.paths[0]),now=Date.now();
 for(const n of ['desktop.ini','Thumbs.db'])await fs.writeFile(path.join(root,n),'junk');
 for(const n of ['old.tmp','orphan.png','fresh.tmp'])await fs.writeFile(path.join(d,n),'junk');
 for(const f of [saved.paths[0],path.join(d,'old.tmp'),path.join(d,'orphan.png')])await fs.utimes(f,new Date(now-2*86400000),new Date(now-2*86400000));
 await sweep({root,keepAgentIds:['AGENT'],olderThanMs:0,now:()=>now});
 await fs.access(saved.paths[0]);await fs.access(path.join(d,'fresh.tmp'));await assert.rejects(fs.access(path.join(d,'old.tmp')));await assert.rejects(fs.access(path.join(d,'orphan.png')));await fs.access(path.join(root,'desktop.ini'));
});
test('size/count checks do not stringify oversized or ninth image payloads',async t=>{
 const {root}=await fixture(t),stringify=JSON.stringify;let exposed=false;const data='A'.repeat(Math.ceil(MAX_IMAGE_BYTES/3)*4+4);
 JSON.stringify=(value,...rest)=>{if(Array.isArray(value)&&value.some(v=>typeof v==='string'&&v.length>1000000))exposed=true;return stringify(value,...rest);};
 try{const r=await saveImages(request('agent','huge',[{...imageBlock(),data},...Array.from({length:8},imageBlock)]),{root});assert(r.rejected.some(r=>/10 MB/.test(r.reason)));assert(r.rejected.some(r=>/8 张/.test(r.reason)));assert.equal(exposed,false);}finally{JSON.stringify=stringify;}
});
test('corrupt manifest gives Chinese recovery directions and rejected entries are validated',async t=>{
 const {root}=await fixture(t);await saveImages(request(),{root});const d=path.join(root,'agent'),f=path.join(d,(await fs.readdir(d)).find(n=>n.endsWith('.json'))),original=await fs.readFile(f,'utf8');await fs.writeFile(f,'{');await assert.rejects(saveImages(request(),{root}),/清单损坏.*移走/);const logs=[];const cleaned=await sweep({root,keepAgentIds:['agent'],olderThanMs:0,log:(...x)=>logs.push(x)});assert.deepEqual(cleaned.skipped,['agent']);assert.equal(logs[0][0],'attachment-cleanup-skipped');const r=JSON.parse(original);r.rejected=[{index:-1,reason:3}];await fs.writeFile(f,JSON.stringify(r));await assert.rejects(saveImages(request(),{root}),/格式无效/);
});
test('managed archive retains attachment until actual recovery record is evicted; protected siblings survive',async t=>{
 const {dir,root}=await fixture(t),saved=await saveImages(request(),{root});await fs.mkdir(path.join(dir,'managed'));const sid='terminal-test',f=path.join(dir,'managed',sid+'.json'),record={v:1,agentId:'agent',acpSessionId:sid,state:'archived',nativeArchived:true,terminalAt:new Date().toISOString()};await fs.writeFile(f,JSON.stringify(record));const owner=new ManagedOwner({directory:dir,runtime:{},log(){}}),state={bindings:{}};await owner.cleanup(state,async()=>{});await fs.access(saved.paths[0]);record.terminalAt=new Date(Date.now()-91*86400000).toISOString();await fs.writeFile(f,JSON.stringify(record));await owner.cleanup(state,async()=>{});await assert.rejects(fs.access(saved.paths[0]));await assert.rejects(fs.access(f));
});
test('traditional archive follows same ninety-day/latest-five-hundred policy and cleanup can retry',async t=>{
 const {dir,root}=await fixture(t),s=await saveImages(request(),{root}),binding={agentId:'agent',archived:true,archivedAt:new Date().toISOString()};await cleanupAttachments(dir,{bindings:{t:binding}});await fs.access(s.paths[0]);await cleanupAttachments(dir,{now:Date.now()+91*86400000});await assert.rejects(fs.access(s.paths[0]));const rows=Array.from({length:501},(_,i)=>({n:String(i).padStart(4,'0'),at:Date.now()-i}));assert.equal(retainedArchives(rows).length,500);assert(!retainedArchives(rows).some(r=>r.n==='0500'));
});
test('lifecycle skips junk directories and initializer advertises image capability',async t=>{
 const {dir,root}=await fixture(t);await fs.mkdir(path.join(root,'junk.dir'),{recursive:true});await cleanupAttachments(dir);await fs.access(path.join(root,'junk.dir'));
 const r=spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/bridge.mjs')],{input:JSON.stringify({jsonrpc:'2.0',id:1,method:'initialize',params:{}})+'\n',encoding:'utf8',windowsHide:true,env:{...process.env,TERMINAL_CHAT_REGISTRY:dir,TERMINAL_CHAT_PASEO_CONFIG:path.join(dir,'absent.json')}});assert.equal(r.status,0,r.stderr);const reply=r.stdout.trim().split('\n').map(JSON.parse).find(r=>r.id===1);assert.equal(reply.result.agentCapabilities.promptCapabilities.image,true);assert.equal(reply.result.agentCapabilities.loadSession,true);
});
test('pure traditional coordinator still runs attachment retention when managedEnabled is false',async t=>{
 const {dir,root}=await fixture(t),saved=await saveImages(request(),{root});
 await fs.writeFile(path.join(dir,'bindings.json'),JSON.stringify({v:1,bindings:{t:{agentId:'agent',archived:true,archivedAt:new Date(Date.now()-91*86400000).toISOString()}}}));
 const runtime=path.join(dir,'terminal-chat-runtime.json');await fs.writeFile(runtime,JSON.stringify({managedEnabled:false}));
 const r=spawnSync(process.execPath,[path.resolve(import.meta.dirname,'../../stage/terminal-chat/coordinator.mjs'),'--registry',dir,'--url','ws://127.0.0.1:6960/ws'],{encoding:'utf8',windowsHide:true,timeout:6000,env:{...process.env,TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_IDLE_EXIT_MS:'1000'}});
 assert.equal(r.status,0,r.stderr);await assert.rejects(fs.access(saved.paths[0]));
});
test('delivery appends image paths after parsing source envelope, deduplicates replay and preserves exact verification',async t=>{
 const {dir,root}=await fixture(t),{paths}=await saveImages(request(),{root}),file=path.join(dir,'transcript.jsonl');await fs.writeFile(file,'');let now=1000;const writes=[];
 const q=new DeliveryQueue({directory:dir,terminalId:'t',runId:'r',lifecycle:true,now:()=>now,verifyMs:20,inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file}),write:async(_,s)=>writes.push(s),emit(){},pause:async()=>{}});t.after(()=>q.close());
 const prompt=[{type:'text',text:'<paseo-system version="1" kind="user-message" message-id="m">\nhello\n</paseo-system>'}],p={prompt,messageId:'m',attachmentPaths:paths},e=q.enqueue(p)[0];assert.equal(e.human,true);assert.equal(e.body,'hello\n（附图：'+paths[0]+'）');await q.step();
 await fs.appendFile(file,JSON.stringify({type:'user',uuid:'receipt',sessionId:'s',message:{content:e.body}})+'\n');await q.step();assert.equal(e.state,'delivered');q.enqueue(p);assert.equal(q.state.entries.length,1);assert.equal(writes.length,2);
 const next=q.enqueue({...p,messageId:'m2'})[0];await q.step();await fs.appendFile(file,JSON.stringify({type:'user',uuid:'rewrite',sessionId:'s',message:{content:[{type:'text',text:'hello'},{type:'image',source:{type:'file',path:paths[0]}}]}})+'\n');now+=21;await q.step();assert.equal(next.state,'unverified');assert.equal(writes.length,4,'must not auto retry image rewrite mismatch');
});
test('delivery final gate enforces hidden menu policy but lets visible terminal commands queue',async t=>{
 const {dir}=await fixture(t);for(const managed of [true,false]){const q=new DeliveryQueue({directory:dir,terminalId:String(managed),runId:String(managed),managed,inspect:async()=>({ready:false}),emit(){}});try{for(const name of ['resume','export','config','agents','mcp','hooks','permissions','memory']){const e=q.enqueue({messageId:name,prompt:[{type:'text',text:'/'+name}]})[0];assert.equal(e.state,managed?'expired':'queued');}}finally{await q.close();}}
});
