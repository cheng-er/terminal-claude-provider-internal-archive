// Reviewer M5-3f-r1: /exit text really reached the hidden prompt but Enter did not happen; which recovery entry works?
import assert from 'node:assert/strict';import {connect,click,js,shot,close,cdp} from './cdp.mjs';import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const root=import.meta.dirname,dir=root+'/sol-registry',out={steps:[],facts:{}},sleep=ms=>new Promise(r=>setTimeout(r,ms));
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const wait=async(fn,ms=40000,label='condition')=>{const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(50);}throw Error(label+' timeout');};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m53f-exitdraft',clientType:'cli',reconnect:{enabled:false}});await c.connect();
let a,sid;const b=()=>read(dir+'/managed/'+sid+'.json'),row=()=>read(dir+'/takeover/'+sid+'.json');
const events=(x=b())=>{try{return fs.readFileSync(root+'/logs/fake-'+x.runId+'.ndjson','utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
const control=async(op,extra={},x=b())=>{const nonce=randomUUID();fs.appendFileSync(root+'/fixture/control-'+x.runId+'.ndjson',JSON.stringify({op,nonce,...extra})+'\n');await wait(()=>events(x).some(e=>e.nonce===nonce),20000,'control '+op);};
const send=t=>c.sendAgentMessage(a.id,t,{messageId:randomUUID()});
const assistant=async()=>(await c.fetchAgentTimeline(a.id,{limit:1000})).entries.map(e=>e.item).filter(i=>i.type==='assistant_message').map(i=>i.text);
const idle=()=>wait(async()=>(await c.fetchAgent(a.id)).agent.status==='idle',30000,'idle');
const log=(k,v)=>{out.steps.push({k,v});console.log(k,JSON.stringify(v).slice(0,900));};
const inputs=x=>events(x).filter(e=>e.event==='input').map(e=>e.data);
const w=read(root+'/fixture/workspace.json');
const sendUi=async text=>{await click('textarea[placeholder]');await cdp('Input.insertText',{text});await sleep(150);await click('button[aria-label="发送消息"]');await wait(()=>js('document.querySelector("textarea[placeholder]").value===""'));};
try{
 a=await c.createAgent({workspaceId:w.workspace.id,config:{provider:'terminal-claude',cwd:root+'/fixture/cwd',title:'M53f-r1 exit 草稿',modeId:'default',model:'claude-opus-4-6',thinkingOptionId:'high'}});sid=a.persistence.sessionId;
 await wait(()=>b()?.state==='running',30000,'running');await control('configure',{duration:300});await send('X ctx');await wait(()=>events().some(e=>e.event==='submit'&&e.text==='X ctx'));await control('finish');await idle();
 await connect();await click('[data-testid="workspace-tab-agent_'+a.id+'"]');const hidden=b();out.facts.original=hidden;
 await control('mode',{mode:'menu'});let n=(await assistant()).length;await send('/take-over');await wait(()=>row()?.state==='stopping'&&row().effects?.suppress?.status==='done',20000,'stopping');
 const lock=read(dir+'/coordinator.lock');fs.writeFileSync(dir+'/stop-request.json',JSON.stringify({token:lock.token}));
 await wait(()=>read(dir+'/coordinator.lock')?.token!==lock.token,30000,'old coordinator gone');
 // Equivalent to: our /exit paste was applied, then the process stopped before Enter.
 const r=row(),inj={...r,revision:r.revision+1,effects:{...r.effects,'1:exit-text':{status:'done',operationId:r.operation+':1:exit-text',value:{dispatched:true}}}};
 const tmp=dir+'/takeover/'+sid+'.json.rv-'+randomUUID();fs.writeFileSync(tmp,JSON.stringify(inj,null,2));fs.renameSync(tmp,dir+'/takeover/'+sid+'.json');log('injected',{state:r.state});
 // The prompt is not exactly "/exit" during the stop window (e.g. Claude added a suggestion), so Enter is refused.
 await control('mode',{mode:'idle',draft:'/exit x'},hidden);
 await wait(()=>row()?.state==='failed',60000,'failed');await control('mode',{mode:'idle',draft:'unknown user draft'},hidden);await sleep(1500);
 log('failed',{detail:row().failure?.detail,notice:row().failure?.notice,texts:(await assistant()).slice(n),inputs:inputs(hidden)});
 await wait(()=>js('document.body.innerText.includes("接管中断，无法确认终端状态。请输入 /restart-terminal 恢复对话（会保留上下文）。")'));await shot('g-native-failed');out.facts.beforeRestartInputs=inputs(hidden);n=(await assistant()).length;const t0=Date.now();await sendUi('/restart-terminal');const rs=Promise.resolve();
 const back=await wait(()=>b()?.state==='running'&&b().runId!==hidden.runId,70000,'hidden restart').then(()=>true,e=>String(e));await rs.catch(()=>{});await sleep(1000);
 log('restart-terminal',{ok:back,ms:Date.now()-t0,binding:b()?.state,texts:(await assistant()).slice(n),inputsTail:inputs(hidden).slice(-3)});

 assert.equal(back,true,'exactly one restart must recover');await wait(()=>row()?.recovery?.hiddenRestartCompleted);assert.equal(row().failure,null);assert.equal(b().claudeSessionId,hidden.claudeSessionId);
 await wait(()=>js('document.body.innerText.includes("终端没有正常退出，已关闭并重开（保留上下文）。")'));await idle();const forced='终端没有正常退出，已关闭并重开（保留上下文）。';const count=(await assistant()).join('\n').split(forced).length-1;assert.equal(count,1,'forced restart explanation occurs once across timeline');out.facts.forcedNoticeCount=count;await shot('g-native-recovered');assert.deepEqual(inputs(hidden),out.facts.beforeRestartInputs);await idle();const message='X after recovery';await sendUi(message);await wait(()=>events().filter(e=>e.event==='submit'&&e.text===message).length===1);await control('finish');await idle();await sleep(800);assert.equal(events().filter(e=>e.event==='submit'&&e.text===message).length,1);await shot('g-native-delivered');log('after-recovery',{delivered:1});
 await send('/take-over');await wait(()=>row()?.state==='done'&&b()?.terminalVisible===true);assert.equal(b().claudeSessionId,hidden.claudeSessionId);await shot('g-native-retakeover');log('retakeover',{ok:true,uuid:b().claudeSessionId});

 if(back!==true){n=(await assistant()).length;await send('/take-over');const tk=await wait(()=>row()?.state==='done'&&b()?.terminalVisible===true,70000,'takeover retry').then(()=>true,e=>String(e));await sleep(1000);
  log('takeover-retry',{ok:tk,state:row()?.state,texts:(await assistant()).slice(n),inputsTail:inputs(hidden).slice(-3)});}
}catch(e){out.error=String(e.stack);console.log(e.stack);process.exitCode=1;}finally{
 out.facts.finalRow=row();out.facts.binding=b();if(a)await c.archiveAgent(a.id).catch(e=>out.archiveError=String(e));await c.close();await close();
 fs.writeFileSync(path.join(root,'../../logs/m5-3g-r1-native-recovery.json'),JSON.stringify(out,null,2));process.exit(process.exitCode??0);
}
