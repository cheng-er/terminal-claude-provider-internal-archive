import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as commands from '../../stage/terminal-chat/commands.mjs';
import {Normalizer} from '../../stage/terminal-chat/plugin/server/parser.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
const sample=JSON.parse(fs.readFileSync(new URL('./fixtures/m5-5a-local.json',import.meta.url),'utf8'));
const temp=t=>{const d=fs.mkdtempSync(path.join(process.env.TEMP,'m5-5a-'));t.after(()=>fs.rmSync(d,{recursive:true,force:true}));return d;};
test('M5-5a parameter forms pass and bare menus explain alternatives',()=>{
 for(const text of ['/config theme=dark','/fast on','/fast off','/focus task','/output-style concise','/advisor on','/autocompact on','/mcp reconnect server','/mcp enable server','/mcp disable server','/import file','/auto-mode-setup on','/update-config theme=dark'])assert.equal(commands.routeCommand(text,{managed:true}),null,text);
 for(const name of ['config','fast','focus','output-style','advisor','autocompact','mcp','import','auto-mode-setup','update-config']){const r=commands.routeCommand('/'+name,{managed:true});assert(r);assert.match(commands.commandNotice(r),new RegExp('/'+name+' '));}
 assert.equal(commands.routeCommand('/model opus',{managed:true}).destination,'settings');assert.equal(commands.routeCommand('/effort high',{managed:true}).destination,'settings');
});
test('M5-5a usage resume and fast global notice follow native contract',async()=>{
 assert.deepEqual(commands.APPROVED_BUILTINS,['compact','context','usage']);assert.equal(commands.RESUME_NOTICE,'请从 Paseo 历史对话里打开要继续的对话，发一条消息就会接着聊。');assert.match(commands.forwardNotice('/fast on'),/会改全局设置/);
 const menu=await commands.discoverCommands();assert(menu.commands.some(c=>c.name==='usage'));assert(!menu.commands.some(c=>c.name==='cost'));
});
test('M5-5a native cache uses cwd TTL dedup background replacement and safe fallback',async t=>{
 assert.equal(typeof commands.NativeCommands,'function','native cache service missing');
 const directory=temp(t);let now=100000000,fetches=0,resolve;const fetch=()=>{fetches++;return new Promise(r=>resolve=r);};const logs=[];
 const c=new commands.NativeCommands({directory,fetch,now:()=>now,timeoutMs:100,log:(...x)=>logs.push(x)}),fallback=await commands.discoverCommands();const updates=[];
 const a=c.open('D:/one',{fresh:true,fallback,onUpdate:u=>updates.push(u)}),b=c.open('D:/one',{fresh:true,fallback,onUpdate:u=>updates.push(u)});
 assert.equal(a.update.availableCommands.length,fallback.update.availableCommands.length);await new Promise(r=>setTimeout(r,5));assert.equal(fetches,1);
 resolve([{name:'native-only',description:'native description'},{name:'rewind',description:'x'},{name:'exit',description:'x'},{name:'clear',description:'x'},{name:'show-terminal',description:'wrong'}]);await c.idle();
 assert.equal(updates.length,2);const list=updates[0].availableCommands;assert(list.some(x=>x.name==='native-only'&&x.description==='native description'));assert(!list.some(x=>['rewind','exit','clear'].includes(x.name)));assert.equal(list.filter(x=>x.name==='show-terminal').length,1);assert.notEqual(list.find(x=>x.name==='show-terminal').description,'wrong');
 c.open('D:/one',{fresh:true,fallback});await c.idle();assert.equal(fetches,1);now+=600001;c.open('D:/one',{fresh:false,fallback});await c.idle();assert.equal(fetches,1);
 const d=new commands.NativeCommands({directory,fetch:async()=>{fetches++;return [];},now:()=>now,log:(...x)=>logs.push(x)});assert(d.open('D:/one',{fresh:false,fallback}).commands.some(x=>x.name==='native-only'));await d.idle();assert.equal(fetches,1);
 now+=86400001;d.open('D:/one',{fresh:false,fallback});await d.idle();assert.equal(fetches,2);assert(d.open('D:/one',{fallback}).commands.some(x=>x.name==='native-only'));assert(logs.length);
 await c.close();await d.close();
});
test('M5-5a local command matches exact name args while skill receipts stay unchanged',async t=>{
 const directory=temp(t),file=path.join(directory,'transcript.jsonl'),q=new DeliveryQueue({directory,terminalId:'t',runId:'r',managed:true,emit(){},inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file}),write(){},pause:async()=>{}});q.kick=()=>{};fs.writeFileSync(file,'');t.after(()=>q.close());
 for(const [body,record,expected]of [['/context',sample[0],true],['/context other',sample[0],false],['/contexts',sample[0],false],['/skill args',{type:'user',message:{content:'/skill args'}},true],['/plugin:skill args',{type:'user',message:{content:'/plugin:skill args'}},true]]){const e={id:body,body,sessionId:'s',transcriptPath:file,startOffset:0,state:'verifying'};q.state.entries=[e];q.state.recordMap={};fs.writeFileSync(file,JSON.stringify({...record,uuid:'receipt',sessionId:'s'})+'\n');assert.equal(q.match(e),expected,body);}
});
test('M5-5a context uses markdown once with ANSI fallback and replay equality',()=>{
 const n=new Normalizer();for(const r of sample.slice(0,3))n.accept(r);const outputs=n.rows.filter(r=>r.kind==='assistant');assert.equal(outputs.length,1);assert.equal(outputs[0].text,sample[2].message.content);assert.equal(n.rows[0].text,'/context');
 const fallback=new Normalizer();for(const r of sample.slice(0,2))fallback.accept(r);assert.match(fallback.rows.find(r=>r.kind==='assistant')?.text??'',/^```[\s\S]*Context Usage/);assert(!fallback.rows.some(r=>r.text?.includes('\x1b')));
 const replay=new Normalizer();sample.slice(0,3).forEach(r=>replay.accept(r));assert.deepEqual(replay.rows,n.rows);
});
test('M5-5a compaction projects one updatable card and hides local stdout',()=>{
 const n=new Normalizer(),command={...sample[0],uuid:'compact-command',content:'<command-name>/compact</command-name><command-args></command-args>'};n.accept(command);assert.equal(n.rows.find(r=>r.kind==='compaction')?.status,'in_progress');n.accept(sample[3]);const rows=n.rows.filter(r=>r.kind==='compaction');assert.equal(rows.length,1);assert.equal(rows[0].title,'上下文已手动压缩（压缩前 461K tokens）');assert.equal(rows[0].status,'completed');n.accept({...sample[1],uuid:'compact-stdout',content:'<local-command-stdout>Compacted (ctrl+o to see full summary)</local-command-stdout>'});assert(!n.rows.some(r=>r.kind==='assistant'));
 const auto=new Normalizer();auto.accept({...sample[3],compactMetadata:{trigger:'auto'}});assert.equal(auto.rows[0].title,'上下文已自动压缩');
});
test('M5-5a direct slash menus escape once and verify without harming turns or cards',async t=>{
 const directory=temp(t),file=path.join(directory,'transcript.jsonl');fs.writeFileSync(file,'');let frame={ready:true,box:true,sessionId:'s',transcriptPath:file},writes=[],events=[];
 const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',managed:true,inspect:async()=>frame,write:async(_t,x)=>{writes.push(x);if(x==='\r')frame={...frame,ready:false,reason:'menu'};},emit:u=>events.push(u),pause:async()=>{}});q.kick=()=>{};t.after(()=>q.close());
 const [e]=q.enqueue({messageId:'slash',prompt:[{type:'text',text:'/unknown-command'}]});await q.step();await q.step();assert.equal(writes.filter(x=>x==='\x1b').length,1);assert(events.some(x=>x.content?.text?.includes('已自动关闭')||x.content?.some?.(b=>b.content?.text?.includes('未关闭'))));await q.step();assert.equal(writes.filter(x=>x==='\x1b').length,1);
 for(const body of ['ordinary','/context']){writes=[];frame={ready:true,box:true,sessionId:'s',transcriptPath:file};q.state.entries=[];q.state.recordMap={};const [entry]=q.enqueue({messageId:body,prompt:[{type:'text',text:body}]});await q.step();fs.appendFileSync(file,JSON.stringify({type:'assistant',uuid:'model-start',sessionId:'s',message:{content:[{type:'text',text:'working'}]}})+'\n');await q.step();assert.equal(writes.filter(x=>x==='\x1b').length,0,body);q.settle(entry,'cancelled');}
});
test('M5-5a managed binding never emits automatic terminal location',()=>{const s=fs.readFileSync(new URL('../../stage/terminal-chat/bridge.mjs',import.meta.url),'utf8');assert(!s.includes("text('managed-location-"));});
test('M5-5a matched local stdout finishes foreground without waiting idle timeout',async t=>{const results=[],entry={id:'m',state:'delivered'},q={state:{entries:[entry],recordMap:{'context-command':'m'}},card(){},resumeQueue(){},closeCards(){}};const a=new Activity({queue:q,result:(...x)=>results.push(x),emit(){},pollMs:100000});t.after(()=>a.close());a.open('prompt',[entry]);a.record(sample[1]);assert.equal(results.length,0,'unmatched output cannot finish');a.record(sample[0]);a.record(sample[1]);assert.deepEqual(results,[['prompt','end_turn']]);});
test('M5-5a manual delivery card completes in place and replays its completed snapshot',async t=>{const directory=temp(t),events=[],q=new DeliveryQueue({directory,terminalId:'t',runId:'r',emit:u=>events.push(u),inspect(){},write(){}});q.kick=()=>{};t.after(()=>q.close());const [e]=q.enqueue({messageId:'compact',prompt:[{type:'text',text:'/compact'}]});e.sessionId='s';e.state='verifying';q.card(e);assert.equal(e.cardSnapshot.title,'正在压缩上下文…');q.settle(e,'delivered');assert.equal(e.cardSnapshot.status,'in_progress');assert(q.observeCompaction(sample[3]));const id=e.cardSnapshot.toolCallId;assert.equal(e.cardSnapshot.title,'上下文已手动压缩（压缩前 461K tokens）');assert.equal(e.cardSnapshot.status,'completed');q.closeCards([e.id]);events.length=0;q.replayEntry(e);assert.equal(events.filter(u=>u.toolCallId===id).length,1);assert.equal(events.at(-1).title,e.compactionTitle);assert.equal(events.at(-1).content[0].content.text,e.compactionTitle);});
test('M5-5a cache timeout errors empty lists and separate cwd never block fallback',async t=>{assert.equal(typeof commands.NativeCommands,'function');const directory=temp(t),fallback=await commands.discoverCommands(),logs=[],c=new commands.NativeCommands({directory,timeoutMs:10,fetch:cwd=>cwd.endsWith('timeout')?new Promise(()=>{}):cwd.endsWith('error')?Promise.reject(Error('offline')):Promise.resolve([]),log:(...x)=>logs.push(x)});for(const cwd of ['D:/timeout','D:/error','D:/empty'])assert.equal(c.open(cwd,{fresh:true,fallback}),fallback);await c.idle();assert.equal(logs.filter(x=>x[0]==='native-commands-refresh-failed').length,3);assert.equal(fs.readdirSync(path.join(directory,'command-cache')).length,0);await c.close();});
