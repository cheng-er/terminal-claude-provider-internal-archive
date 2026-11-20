import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';
import {migrateDelivery} from '../../stage/terminal-chat/takeover-delivery.mjs';
import {TakeoverWorker} from '../../stage/terminal-chat/takeover-worker.mjs';
import {routeCommand,RESUME_NOTICE} from '../../stage/terminal-chat/commands.mjs';
import {saveImages,sweep} from '../../stage/terminal-chat/attachments.mjs';
import {imageBlock} from './m5-3e-image-fixtures.mjs';
import {createHash} from 'node:crypto';import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {currentManagedRun} from '../../stage/terminal-chat/takeover-state.mjs';import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
const temporary=async t=>{const d=await fs.mkdtemp(path.join(import.meta.dirname,'.test-3f-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;};
test('M5-3f hidden restart cancels queued in original hidden and visible ledgers; keeps maps and uncertain writes',async t=>{
 const d=await temporary(t),s={terminalId:'hidden',runId:'old'},v={terminalId:'visible',runId:'visible'},n={terminalId:'new-hidden',runId:'new'};await fs.mkdir(path.join(d,'delivery'));
 for(const [x,entries]of [[s,[{id:'q1',state:'queued',body:'one'},{id:'w1',state:'verifying',body:'written',startOffset:12,verifyDeadline:100},{id:'u1',state:'unverified',body:'uncertain'}]],[v,[{id:'q2',state:'queued',body:'two'}]]])await fs.writeFile(path.join(d,'delivery',x.runId+'.json'),JSON.stringify({v:1,...x,entries,recordMap:{['uuid-'+x.runId]:entries[0].id},transcriptStarted:{uuid:true}}));
 const result=await migrateDelivery(d,{source:v,originalSource:s,target:n,mode:'hidden-restart',cancelQueued:true});assert.equal(result.cancelled,2);
 for(const x of [s,v,n]){const r=JSON.parse(await fs.readFile(path.join(d,'delivery',x.runId+'.json')));assert(r.entries.filter(e=>e.id.startsWith('q')).every(e=>e.state==='cancelled'));if(x===n){assert.equal(r.entries.find(e=>e.id==='w1').state,'verifying');assert.equal(r.entries.find(e=>e.id==='w1').startOffset,12);assert.equal(r.entries.find(e=>e.id==='u1').state,'unverified');assert.deepEqual(r.recordMap,{'uuid-old':'q1','uuid-visible':'q2'});}}
 // Reconciliation is idempotent and never changes cancelled back to queued.
 await migrateDelivery(d,{source:v,originalSource:s,target:n,mode:'hidden-restart',cancelQueued:true});const r=JSON.parse(await fs.readFile(path.join(d,'delivery','new.json')));assert.equal(r.entries.length,4);
});
test('M5-3f native terminal mapping keeps busy separate from empty and never treats query failure as absence',async t=>{
 const d=await temporary(t),s={cwd:d,terminalId:'t',runId:'r',sessionId:'uuid',agentId:'a',acpSessionId:'terminal-acp',terminalWorkspaceId:'w'};await fs.mkdir(path.join(d,'runs'));await fs.writeFile(path.join(d,'runs','r.json'),JSON.stringify({cwd:d,v:1,terminalId:'t',runId:'r',sessionId:'uuid',managedAgentId:'a',managedSessionId:'terminal-acp',workspaceId:'w'}));
 const worker=new TakeoverWorker({directory:d,runtime:{},log(){}}),c={listTerminals:async()=>({terminals:[{id:'t',workspaceId:'w'}]}),captureTerminal:async()=>({lines:['─'.repeat(60),'❯ ','─'.repeat(60),'esc to interrupt']})};
 const f=await worker.inspect(c,s);assert.equal(f.promptEmpty,true);assert.equal(f.busy,true);assert.equal((await worker.inspect(c,{...s,terminalVisible:true,workspaceId:'w',terminalWorkspaceId:'old-hidden'})).present,true);c.listTerminals=async()=>{throw Error('offline');};await assert.rejects(worker.inspect(c,s),/offline/);
});
test('M5-3f corrupt manifest preserves its agent but cleanup proceeds for the next protected agent orphan',async t=>{
 const d=await temporary(t),logs=[];for(const agentId of ['aaa','zzz','zold'])await saveImages({agentId,messageKey:'one',blocks:[imageBlock()]},{root:d});
 const a=path.join(d,'aaa'),z=path.join(d,'zzz');for(const dir of [a,z]){await fs.writeFile(path.join(dir,'orphan.png'),'old');await fs.utimes(path.join(dir,'orphan.png'),new Date(0),new Date(0));}
 const manifest=(await fs.readdir(a)).find(n=>n.endsWith('.json'));await fs.writeFile(path.join(a,manifest),'{');const r=await sweep({root:d,keepAgentIds:['aaa','zzz'],olderThanMs:0,log:(...args)=>logs.push(args)});assert.deepEqual(r.skipped,['aaa']);assert.deepEqual(r.removed,['zold']);assert.equal(r.errors[0].code,'ATTACHMENT_MANIFEST_INVALID');await fs.access(path.join(a,'orphan.png'));await assert.rejects(fs.access(path.join(z,'orphan.png')));assert.equal(logs.length,1);assert.equal(logs[0][1].agentId,'aaa');
});
test('M5-3f parameterized resume only blocks hidden managed path, bare review always forwards',()=>{
 assert.equal(routeCommand('/resume some-id',{managed:true}).destination,'resume');assert.equal(RESUME_NOTICE,'请从 Paseo 历史对话里打开要继续的对话，发一条消息就会接着聊。');assert.equal(routeCommand('/resume some-id',{managed:false}),null);assert.equal(routeCommand('/review',{managed:true}),null);
});
test('M5-3f uncertain dispatched raw write is unknown and cannot be replayed as absent',async t=>{
 const d=await temporary(t);await fs.mkdir(path.join(d,'takeover-effects'));let sent=0;
 const worker=new TakeoverWorker({directory:d,runtime:{},log(){}}),api=worker.api({sendTerminalInput(){sent++;}},{bindings:{}},async()=>{}),ctx={key:'terminal-acp',epoch:2,operationId:'operation:1:exit-text',assertCurrent:async()=>({epoch:2})};
 assert.deepEqual(await api.d.receipts.read(ctx),{status:'unknown'});const file=path.join(d,'takeover-effects',createHash('sha256').update(ctx.operationId).digest('hex')+'.json');await fs.writeFile(file,JSON.stringify({v:1,key:ctx.key,operationId:ctx.operationId,status:'pending',dispatched:true,kind:'write',arg:{input:{kind:'text',text:'/exit'}}}));
 // Text writes have no terminal-side idempotency key or sufficiently precise receipt.
 assert.deepEqual(await api.d.receipts.read(ctx),{status:'unknown'});assert.equal(sent,0);
});
test('M5-3f registration keeps visible in both snapshots and rejects a retired managed hook',async t=>{
 const d=await temporary(t),sid='terminal-acp',source={acpSessionId:sid,agentId:'agent',terminalId:'old',runId:'old-run',workspaceId:'workspace'},target={terminalId:'new',runId:'new-run',workspaceId:'workspace'};await fs.mkdir(path.join(d,'takeover'));await fs.mkdir(path.join(d,'managed'));
 await fs.writeFile(path.join(d,'takeover',sid+'.json'),JSON.stringify({v:1,key:sid,source,target,launch:{runId:'new-run'},state:'launching',epoch:1,revision:1}));await fs.writeFile(path.join(d,'managed',sid+'.json'),JSON.stringify({acpSessionId:sid,agentId:'agent',terminalId:'old',runId:'old-run'}));
 const env={PASEO_TERMINAL_ID:'new',PASEO_WORKSPACE_ID:'workspace',TERMINAL_MIRROR_REGISTRY:d,TERMINAL_CHAT_MANAGED_AGENT:'agent',TERMINAL_CHAT_MANAGED_SESSION:sid,TERMINAL_CHAT_MANAGED_RUN:'new-run',TERMINAL_CHAT_TERMINAL_VISIBLE:'1'},event={hook_event_name:'SessionStart',session_id:'uuid',cwd:d,transcript_path:path.join(d,'transcript.jsonl')};await fs.writeFile(event.transcript_path,'');assert.equal((await register(JSON.stringify(event),env)).written,true);
 await fs.writeFile(path.join(d,'managed',sid+'.json'),JSON.stringify({acpSessionId:sid,agentId:'agent',workspaceId:'workspace',...target}));assert.equal(currentManagedRun(d,{managedSessionId:sid,managedAgentId:'agent',runId:'old-run'}),false);
 assert.equal((await register(JSON.stringify({...event,hook_event_name:'SessionEnd'}),{...env,TERMINAL_CHAT_TERMINAL_VISIBLE:''})).written,true);
 for(const f of ['new.json','runs/new-run.json'])assert.equal(JSON.parse(await fs.readFile(path.join(d,f))).terminalVisible,true);
 assert.equal((await register(JSON.stringify(event),{...env,PASEO_TERMINAL_ID:'old',TERMINAL_CHAT_MANAGED_RUN:'old-run'})).written,false);
});
test('M5-3f retired delivery run rejects admission and cannot write or overwrite migrated ledger',async t=>{
 const d=await temporary(t);await fs.mkdir(path.join(d,'delivery-transfers'));await fs.writeFile(path.join(d,'delivery-transfers','old-run.json'),'{}');let writes=0;
 const q=new DeliveryQueue({directory:d,terminalId:'old',runId:'old-run',inspect:async()=>({ready:true}),write:async()=>writes++,emit(){}});try{assert.throws(()=>q.enqueue({messageId:'late',prompt:[{type:'text',text:'late'}]}),/迁移/);assert.equal(q.save(),false);await q.step();assert.equal(writes,0);}finally{await q.close();}
});
test('M5-3f a renamed visible launch reconciles through its registration and closes by proven identity',async t=>{
 const d=await temporary(t),key='terminal-acp',spec={runId:'visible-run',workspaceId:'project',agentId:'agent',cwd:d},source={acpSessionId:key,agentId:'agent',sessionId:'uuid',cwd:d,workspaceId:'project'},operationId='operation:launch',file=path.join(d,'takeover-effects',createHash('sha256').update(operationId).digest('hex')+'.json');for(const n of ['takeover-effects','launch','runs'])await fs.mkdir(path.join(d,n));
 const row={epoch:1,source,effects:{launch:{status:'pending',operationId}},launch:spec};await fs.writeFile(file,JSON.stringify({v:1,key,operationId,kind:'launch',arg:spec,status:'pending',dispatched:true}));await fs.writeFile(path.join(d,'launch','visible-run.json'),JSON.stringify({...spec,acpSessionId:key}));await fs.writeFile(path.join(d,'runs','visible-run.json'),JSON.stringify({v:1,terminalId:'visible',runId:'visible-run',sessionId:'uuid',managedAgentId:'agent',managedSessionId:key,workspaceId:'project',cwd:d,ended:true}));
 await fs.writeFile(path.join(d,'launch','visible-run.exit.json'),JSON.stringify({runId:'visible-run',agentId:'agent',code:0}));
 let killed=0;const worker=new TakeoverWorker({directory:d,runtime:{},log(){}}),api=worker.api({listTerminals:async()=>({terminals:killed?[]:[{id:'visible',workspaceId:'project',name:'node.exe'}]}),killTerminal:async id=>{assert.equal(id,'visible');killed++;}},{bindings:{}},async()=>{}),ctx={key,epoch:1,operationId,assertCurrent:async()=>row};
 const receipt=await api.d.receipts.read(ctx);assert.equal(receipt.status,'applied');assert.equal(receipt.value.terminalId,'visible');await api.d.terminal.closeRun({...ctx,operationId:'operation:restart-close-visible'},spec);assert.equal(killed,1);
});
test('M5-3f dispatched launch without target/registration is uncertain even when listTerminals is empty',async t=>{
 const d=await temporary(t),key='terminal-acp',operationId='operation:launch',row={epoch:1,source:{agentId:'agent',cwd:d},effects:{launch:{status:'pending',operationId}}};await fs.mkdir(path.join(d,'takeover-effects'));await fs.writeFile(path.join(d,'takeover-effects',createHash('sha256').update(operationId).digest('hex')+'.json'),JSON.stringify({v:1,key,operationId,kind:'launch',status:'pending',dispatched:true}));let killed=0;const api=new TakeoverWorker({directory:d,runtime:{},log(){}}).api({listTerminals:async()=>({terminals:[]}),killTerminal:async()=>killed++},{bindings:{}},async()=>{});
 await assert.rejects(api.d.terminal.closeRun({key,epoch:1,operationId:'operation:restart-close-visible',assertCurrent:async()=>row},{runId:'unknown-run',workspaceId:'project'}),/启动结果未知/);assert.equal(killed,0);
});
