import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {setup,wait,click,js,sleep,root,shot} from './m5-5b-ui-support.mjs';
import {cdp,onCdpEvent} from './cdp.mjs';
const out={checks:[],facts:{phases:[],wire:[],heartbeats:[]}};let h,observation,ordinary,ownWorkspace,phase='setup';
const attention=(m,source)=>{const x=m?.type==='session'?m.message:m;if(['terminal_attention_required','agent_attention_required'].includes(x?.type))out.facts.wire.push({phase,source,channel:x.type,payload:x.payload});if(x?.type==='client_heartbeat')out.facts.heartbeats.push({phase,...x});};
const idle=()=>wait(async()=>(await h.c.fetchAgent(h.a.id)).agent.status==='idle');
const runningHook=async()=>{const n=h.events().filter(e=>e.event==='native-hook'&&e.state==='running').length;await h.control('native-hook',{eventName:'UserPromptSubmit'});await wait(()=>h.events().filter(e=>e.event==='native-hook'&&e.state==='running').length>n);};
const mark=async(name,fn)=>{phase=name;const start=out.facts.wire.length,startedAt=Date.now();await fn();await sleep(800);out.facts.phases.push({name,startedAt,endedAt:Date.now(),events:out.facts.wire.slice(start),dom:await h.body()});out.checks.push(name);};
try{
 h=await setup();ownWorkspace=JSON.parse(fs.readFileSync(root+'/fixture/workspace.json')).workspace.id;h.c.subscribeRawMessages(m=>attention(m,'sdk'));
 observation=h.c.observeEvents(['agent_attention_required','terminal_attention_required'],{notifications:false});observation.subscribe({snapshot(){},update(){},error:e=>{out.error=String(e);}});
 await observation.ready;
 await cdp('Network.enable');onCdpEvent(e=>{if(!['Network.webSocketFrameSent','Network.webSocketFrameReceived'].includes(e.method))return;const f=e.params.response;try{attention(JSON.parse(f.opcode===2?Buffer.from(f.payloadData,'base64').toString():f.payloadData),'browser');}catch{}});
 await h.control('configure',{nativeActivity:true,duration:60000});
 await mark('ACP focused ordinary round',async()=>{
  await click('[data-testid="workspace-tab-agent_'+h.a.id+'"]');await h.c.sendAgentMessage(h.a.id,'M5-7 focused '+randomUUID());await wait(()=>h.events().some(e=>e.event==='native-hook'&&e.state==='running'));await h.control('finish');await idle();
 });
 fs.mkdirSync(root+'/fixture/elsewhere',{recursive:true});const elsewhere=await h.c.createWorkspace({source:{kind:'directory',path:root+'/fixture/elsewhere'},title:'M5-7 elsewhere'});assert(!elsewhere.error,elsewhere.error);const w=elsewhere.workspace;
 // Actual UI pointer navigation determines focus; no fabricated heartbeat.
 await mark('ACP away ordinary round and idle prompt',async()=>{
  await click('[data-testid$="'+w.id+'"]');await h.c.sendAgentMessage(h.a.id,'M5-7 away '+randomUUID());await sleep(900);await h.control('finish');await idle();await h.control('native-hook',{eventName:'Notification',payload:{notification_type:'idle_prompt'}});
 });
 await mark('ACP permission actual request',async()=>{
  await runningHook();const id='rw1-permission-'+randomUUID();await h.control('interaction',{id});await wait(async()=>((await h.c.fetchAgent(h.a.id)).agent.pendingPermissions??[]).length);
  await click('[data-testid$="'+ownWorkspace+'"]');await click('[data-testid="workspace-tab-agent_'+h.a.id+'"]');await click('[data-testid="permission-request-action-allow_once"]');await wait(()=>h.events().some(e=>e.event==='hook-response'&&e.id===id));await idle();
 });
 await mark('ACP question actual request',async()=>{
  await click('[data-testid$="'+w.id+'"]');const id='rw1-question-'+randomUUID();await h.control('interaction',{id,toolName:'AskUserQuestion',toolInput:{questions:[{question:'M5-7 choose',options:[{label:'Alpha'},{label:'Beta'}],multiSelect:false}]}});const p=await wait(async()=>((await h.c.fetchAgent(h.a.id)).agent.pendingPermissions??[])[0]);
  await click('[data-testid$="'+ownWorkspace+'"]');await click('[data-testid="workspace-tab-agent_'+h.a.id+'"]');const a=p.actions.find(a=>a.label==='Alpha');assert(a);await click('[data-testid="permission-request-action-'+a.id+'"]');await wait(()=>h.events().some(e=>e.event==='hook-response'&&e.id===id));await idle();
 });
 await mark('ACP autonomous delivered task round',async()=>{
  await click('[data-testid$="'+w.id+'"]');await h.control('native-hook',{eventName:'UserPromptSubmit'});
  await h.control('emit-record',{type:'user',content:'<task-notification><task-id>rw1-task</task-id><status>completed</status><summary>offline task</summary></task-notification>',extra:{origin:{kind:'task-notification'}}});
  await sleep(1300);await h.control('emit-record',{type:'assistant',content:[{type:'text',text:'M5-7 autonomous done'}],extra:{message:{role:'assistant',content:[{type:'text',text:'M5-7 autonomous done'}],stop_reason:'end_turn'}}});await h.control('finish');await sleep(1300);
  out.facts.autonomousCards=await wait(async()=>{const cards=(await h.timeline()).filter(e=>e.item.callId?.startsWith('autonomous-'));return cards.some(e=>e.item.status==='completed')&&cards;});
 });
 await mark('ordinary visible terminal control',async()=>{
  const helper=new URL('./m5-7-rw1-native-hook.mjs',import.meta.url).href;
  const code=`import {nativeHook} from ${JSON.stringify(helper)};await new Promise(r=>setTimeout(r,1000));await nativeHook('UserPromptSubmit');await new Promise(r=>setTimeout(r,1200));await nativeHook('Stop');setInterval(()=>{},1000);`;
  const r=await h.c.createTerminal(root+'/fixture/cwd','M5-7 visible contrast',undefined,{workspaceId:ownWorkspace,command:process.execPath,args:['--input-type=module','-e',code]});assert(!r.error,r.error);ordinary=r.terminal.id;await sleep(3000);out.facts.ordinaryFrame=await h.c.captureTerminal(ordinary,{stripAnsi:true});
  await wait(()=>out.facts.wire.some(e=>e.payload.terminalId===ordinary&&e.payload.reason==='finished'));
 });
 assert(out.facts.wire.some(e=>e.channel==='agent_attention_required'&&e.payload.reason==='finished'));
 assert(out.facts.wire.some(e=>e.channel==='agent_attention_required'&&e.payload.reason==='permission'));
 assert(out.facts.wire.some(e=>e.channel==='terminal_attention_required'&&e.payload.reason==='finished'));
 assert(out.facts.wire.some(e=>e.channel==='terminal_attention_required'&&e.payload.reason==='needs_input'));
 assert(!h.events().some(e=>e.event==='native-hook-error'),JSON.stringify(h.events().filter(e=>e.event==='native-hook-error')));
 out.facts.agentId=h.a.id;out.facts.binding=h.binding();out.facts.nativeHooks=h.events().filter(e=>e.event==='native-hook');
 out.facts.pushSends=fs.readFileSync(new URL('../../paseo-home-r4/daemon.log',import.meta.url),'utf8').split('\n').flatMap(line=>{try{const e=JSON.parse(line);return e.msg==='Sending push notification'?[{time:e.time,tokenCount:e.tokenCount}]:[];}catch{return [];}});
 await shot('m5-7-rw1-attention-final');
}catch(e){out.error=e.stack;process.exitCode=1;if(h)out.facts.failureDom=await h.body().catch(()=>null);}
finally{await observation?.release().catch(()=>{});if(ordinary)await h.c.killTerminal(ordinary);if(h)await h.finish();fs.writeFileSync(new URL('../../logs/m5-7-rw1-attention.json',import.meta.url),JSON.stringify(out,null,2));console.log(JSON.stringify({checks:out.checks,error:out.error}));}
