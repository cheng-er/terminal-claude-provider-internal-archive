import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {js,cdp,click,shot,connect,close} from './cdp.mjs';import {root,sleep,wait,aid,tid,reg,state,fakeLog,control} from './common.mjs';import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m4-accept',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const e={checks:[],latency:[],terminalPrograms:[]};
const check=(name,value,details)=>{e.checks.push({name,passed:!!value,details});if(!value)throw Error(name);};
const timeline=async name=>(await c.fetchAgentTimeline(aid(name),{limit:1000})).entries.map(e=>e.item);
const select=async name=>{await click('[data-testid="workspace-tab-agent_'+aid(name)+'"]');await sleep(200);};
const body=()=>js('document.body.innerText');
const submit=async text=>{await js(`(()=>{const e=[...document.querySelectorAll('textarea[placeholder]')].find(e=>e.getBoundingClientRect().width>0);e.focus()})()`);await cdp('Input.insertText',{text});for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});};
const send=async(text,name='alpha',options={})=>{const id=options.messageId??randomUUID();await c.sendAgentMessage(aid(name),text,{...options,messageId:id});return id;};
const final=async(id,name='alpha',ms=12000)=>{await wait(()=>state(name).entries.some(e=>e.id===id&&!['queued','writing','verifying'].includes(e.state)),ms);return state(name).entries.find(e=>e.id===id);};
try{
 await connect();await select('alpha');
 await control('alpha','mode',{mode:'idle'});await wait(()=>{try{return state('alpha').entries.every(e=>!['queued','writing','verifying'].includes(e.state));}catch{return true;}},30000);
 for(const name of ['alpha','beta'])e.terminalPrograms.push(fakeLog(name).find(r=>r.event==='ready'));
 await control('alpha','mode',{mode:'menu'});await submit('M4-G1-UI-'+Date.now());await wait(()=>{try{return state('alpha').entries.at(-1)?.reason==='菜单或确认框';}catch{return false;}});
 const first=state('alpha').entries.at(-1),before=fakeLog('alpha').filter(r=>r.event==='submit').length;
 await shot('queued-menu');check('G3 menu writes nothing',fakeLog('alpha').filter(r=>r.event==='submit').length===before);
 await control('alpha','mode',{mode:'idle'});await final(first.id);await wait(async()=>(await body()).includes('已送达'));await shot('delivered');
 check('G1 native UI exactly one user row',(await timeline('alpha')).filter(i=>i.type==='user_message'&&i.text===first.display).length===1);
 check('G1 fake exactly one submit',fakeLog('alpha').filter(r=>r.event==='submit'&&r.text===first.body).length===1);
 await c.refreshAgent(aid('alpha'));await sleep(1200);check('G1 reload exactly one user row',(await timeline('alpha')).filter(i=>i.type==='user_message'&&i.text===first.display).length===1);
 await control('alpha','mode',{mode:'busy-short'});const busy=await send('M4-G2-busy');check('G2 queued_command receipt accepted',(await final(busy)).state==='delivered');check('G2 receipt is queued_command',fakeLog('alpha').some(r=>r.record?.attachment?.prompt==='M4-G2-busy'));
 const modes=[['old-menu'],['review'],['permission'],['detail'],['idle','draft'],['idle','\nwrapped'],['idle','中文草稿'],['blank']];
 for(const [mode,draft]of modes){await control('alpha','mode',{mode,draft});const count=fakeLog('alpha').filter(r=>r.event==='input').length,id=await send('M4-G3-'+mode+'-'+(draft??''));await wait(()=>{const entry=state('alpha').entries.find(e=>e.id===id);return entry&&entry.reason!=='等待检查终端';});check('G3 no write '+mode+' '+(draft??''),state('alpha').entries.find(e=>e.id===id)?.state==='queued'&&fakeLog('alpha').filter(r=>r.event==='input').length===count);await control('alpha','mode',{mode:'idle'});check('G3 resumes '+mode,(await final(id)).state==='delivered');}
 await control('alpha','mode',{mode:'menu'});const queued=[await send('M4-G13-cancel-a'),await send('M4-G13-cancel-b')];await wait(()=>state('alpha').entries.filter(e=>queued.includes(e.id)).length===2);await c.cancelAgent(aid('alpha'));await sleep(300);await shot('idle-stop-unavailable');check('G13 idle native cancel is a no-op; no Esc',state('alpha').entries.filter(e=>queued.includes(e.id)).every(e=>e.state==='queued')&&!fakeLog('alpha').some(r=>r.event==='escape'));await control('alpha','mode',{mode:'idle'});for(const id of queued)await final(id);
 await control('alpha','mode',{mode:'idle',noReceipt:true});const unknown=await send('M4-G7-unverified');check('G7 no receipt becomes unverified',(await final(unknown,'alpha',26000)).state==='unverified');await wait(async()=>(await body()).includes('未核实'));await shot('unverified');
 await control('alpha','mode',{mode:'idle'});const five=[];for(let i=0;i<5;i++)five.push(await send('M4-G8-'+i));for(const id of five)check('G8 sequential '+id,(await final(id)).state==='delivered');
 check('G8 actual order',fakeLog('alpha').filter(r=>r.event==='submit'&&/^M4-G8-/.test(r.text)).map(r=>r.text).join(',')==='M4-G8-0,M4-G8-1,M4-G8-2,M4-G8-3,M4-G8-4');
 const agent=await send('/M4-G9-from-agent','alpha',{sourceAgentId:aid('beta')});check('G9 agent delivered with header',(await final(agent)).body.startsWith('【来自 Paseo 智能体'));
 await wait(async()=>(await timeline('alpha')).some(i=>i.agentMessage?.text==='/M4-G9-from-agent'));await shot('agent-message-card');
 check('G9 native message card only once',(await timeline('alpha')).filter(i=>i.agentMessage?.text==='/M4-G9-from-agent').length===1);
 await c.refreshAgent(aid('alpha'));await sleep(1200);check('G9 reload agent card only once',(await timeline('alpha')).filter(i=>i.agentMessage?.text==='/M4-G9-from-agent').length===1);
 fs.writeFileSync(root+'/fixture/registry/terminal-chat-runtime.json',JSON.stringify({agentMessages:'block'}));const block=await send('M4-G9-block','alpha',{sourceAgentId:aid('beta')});check('G9 block',(await final(block)).reason==='智能体消息已关闭');await shot('expired-block');
 fs.writeFileSync(root+'/fixture/registry/terminal-chat-runtime.json','{}');
 const malicious=await send('M4-G11-a\x1b[201~\x03\r\n中文');check('G11 clean body',(await final(malicious)).body==='M4-G11-a[201~\n中文');
 const long=await send('x'.repeat(20001));check('G11 too long',(await final(long)).reason==='超过 20000 字');
 const otherBefore=await c.captureTerminal(tid('beta'),{stripAnsi:true});const separate=await send('M4-G12-alpha-only');await final(separate);const otherAfter=await c.captureTerminal(tid('beta'),{stripAnsi:true});check('G12 same cwd other terminal unchanged',JSON.stringify(otherBefore.lines)===JSON.stringify(otherAfter.lines)&&!fakeLog('beta').some(r=>r.text==='M4-G12-alpha-only'));
 for(let i=0;i<20;i++){const id=randomUUID(),start=performance.now();await c.sendAgentMessage(aid('alpha'),'M4-LATENCY-'+i,{messageId:id});await final(id);await wait(async()=>(await timeline('alpha')).some(t=>t.callId==='delivery-'+id&&t.status==='completed'));e.latency.push({i,ms:performance.now()-start});}
 const sorted=e.latency.map(x=>x.ms).sort((a,b)=>a-b);e.latencyMedian=(sorted[9]+sorted[10])/2;e.latencyMax=sorted.at(-1);check('20 delivery median <=2s',e.latencyMedian<=2000,{median:e.latencyMedian,max:e.latencyMax});
 e.first=first;e.timeline=await timeline('alpha');e.queue=state('alpha');
}catch(err){e.error=String(err);e.stack=err.stack;process.exitCode=1;}
finally{fs.writeFileSync(root+'/logs/ui.json',JSON.stringify(e,null,2));await c.close();await close();console.log(JSON.stringify({checks:e.checks,latencyMedian:e.latencyMedian,latencyMax:e.latencyMax,error:e.error,stack:e.stack}));}
