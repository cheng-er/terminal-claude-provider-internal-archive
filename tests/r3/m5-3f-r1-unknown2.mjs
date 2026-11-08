// Reviewer M5-3f: simulate a lost effect receipt (crash after row saved "pending" but before the receipt file),
// then observe what the user sees and which recovery entry works. Daemon 6960, fake Claude only.
import fs from 'node:fs';import path from 'node:path';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const root=import.meta.dirname,dir=root+'/sol-registry',out={steps:[],facts:{}},sleep=ms=>new Promise(r=>setTimeout(r,ms));
const read=f=>{try{return JSON.parse(fs.readFileSync(f,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const wait=async(fn,ms=40000,label='condition')=>{const end=Date.now()+ms;while(Date.now()<end){const v=await fn();if(v)return v;await sleep(50);}throw Error(label+' timeout');};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m53f-unknown',clientType:'cli',reconnect:{enabled:false}});await c.connect();
let a,sid;const b=()=>read(dir+'/managed/'+sid+'.json'),row=()=>read(dir+'/takeover/'+sid+'.json');
const events=(x=b())=>{try{return fs.readFileSync(root+'/logs/fake-'+x.runId+'.ndjson','utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
const control=async(op,extra={},x=b())=>{const nonce=randomUUID();fs.appendFileSync(root+'/fixture/control-'+x.runId+'.ndjson',JSON.stringify({op,nonce,...extra})+'\n');await wait(()=>events(x).some(e=>e.nonce===nonce),20000,'control '+op);};
const send=t=>c.sendAgentMessage(a.id,t,{messageId:randomUUID()});
const assistant=async()=>(await c.fetchAgentTimeline(a.id,{limit:1000})).entries.map(e=>e.item).filter(i=>i.type==='assistant_message').map(i=>i.text);
const idle=()=>wait(async()=>(await c.fetchAgent(a.id)).agent.status==='idle',30000,'idle');
const log=(k,v)=>{out.steps.push({k,v});console.log(k,JSON.stringify(v).slice(0,800));};
const w=read(root+'/fixture/workspace.json');
try{
 a=await c.createAgent({workspaceId:w.workspace.id,config:{provider:'terminal-claude',cwd:root+'/fixture/cwd',title:'M53f unknown 回执',modeId:'default',model:'claude-opus-4-6',thinkingOptionId:'high'}});sid=a.persistence.sessionId;
 await wait(()=>b()?.state==='running',30000,'running');await control('configure',{duration:300});await send('U ctx');await wait(()=>events().some(e=>e.event==='submit'&&e.text==='U ctx'));await control('finish');await idle();
 const hidden=b();
 await control('mode',{mode:'menu'});let n=(await assistant()).length;await send('/take-over');await wait(()=>row()?.state==='stopping'&&row().effects?.suppress?.status==='done',20000,'stopping');
 const lock=read(dir+'/coordinator.lock');fs.writeFileSync(dir+'/stop-request.json',JSON.stringify({token:lock.token}));
 await wait(()=>read(dir+'/coordinator.lock')?.token!==lock.token,30000,'old coordinator gone');
 const r=row(),inj={...r,revision:r.revision+1,effects:{...r.effects,'1:exit-text':{status:'pending',operationId:r.operation+':1:exit-text'}}};
 const tmp=dir+'/takeover/'+sid+'.json.rv-'+randomUUID();fs.writeFileSync(tmp,JSON.stringify(inj,null,2));fs.renameSync(tmp,dir+'/takeover/'+sid+'.json');log('injected',{state:r.state,revision:inj.revision,newLock:read(dir+'/coordinator.lock')?.token??null});
 await control('mode',{mode:'idle'},hidden);
 const settled=await wait(()=>{const x=row();return x&&(x.state==='failed'||x.state==='done'||b()?.notice)?x:null;},60000,'settle').catch(e=>null);
 await sleep(3000);
 log('after-unknown',{state:row()?.state,resumeState:row()?.resumeState,failure:row()?.failure,managedNotice:b()?.notice,exitTyped:events(hidden).filter(e=>e.event==='submit'&&e.text==='/exit').length,inputs:events(hidden).filter(e=>e.event==='input').length,texts:(await assistant()).slice(n)});
 n=(await assistant()).length;await send('U message while frozen');await sleep(2500);log('message-frozen',{delivered:events(hidden).some(e=>e.event==='submit'&&e.text==='U message while frozen'),texts:(await assistant()).slice(n)});
 n=(await assistant()).length;await send('/take-over');await sleep(8000);log('retry-takeover',{state:row()?.state,failure:row()?.failure?.detail,epoch:row()?.epoch,texts:(await assistant()).slice(n),exitTyped:events(hidden).filter(e=>e.event==='submit'&&e.text==='/exit').length});
 n=(await assistant()).length;const t0=Date.now();const rs=send('/restart-terminal');
 const back=await wait(()=>b()?.state==='running'&&b().runId!==hidden.runId&&b().terminalVisible!==true&&row()?.recovery?.hiddenRestartCompleted,120000,'hidden restart').then(()=>true,e=>String(e));await rs.catch(()=>{});
 log('restart-terminal',{ok:back,ms:Date.now()-t0,state:row()?.state,recovery:row()?.recovery,binding:{state:b()?.state,runId:b()?.runId,claude:b()?.claudeSessionId===hidden.claudeSessionId},texts:(await assistant()).slice(n)});
 if(back!==true){n=(await assistant()).length;const t1=Date.now();const rs2=send('/restart-terminal');const back2=await wait(()=>b()?.state==='running'&&b().runId!==hidden.runId&&b().terminalVisible!==true&&row()?.recovery?.hiddenRestartCompleted,120000,'hidden restart 2').then(()=>true,e=>String(e));await rs2.catch(()=>{});log('restart-terminal-2',{ok:back2,ms:Date.now()-t1,recovery:row()?.recovery,binding:{state:b()?.state,runId:b()?.runId,claude:b()?.claudeSessionId===hidden.claudeSessionId},texts:(await assistant()).slice(n)});if(back2===true){await idle().catch(()=>{});await send('U after recovery');const ok=await wait(()=>events().some(e=>e.event==='submit'&&e.text==='U after recovery'),30000,'after').then(()=>true,()=>false);if(ok)await control('finish');log('after-recovery-2',{delivered:ok});}}
 if(back===true){await idle().catch(()=>{});await send('U after recovery');const ok=await wait(()=>events().some(e=>e.event==='submit'&&e.text==='U after recovery'),30000,'after').then(()=>true,()=>false);if(ok)await control('finish');log('after-recovery',{delivered:ok});}
}catch(e){out.error=String(e.stack);console.log(e.stack);process.exitCode=1;}finally{
 out.facts.finalRow=row();out.facts.binding=b();if(a)await c.archiveAgent(a.id).catch(e=>out.archiveError=String(e));await c.close();
 fs.writeFileSync(path.join(root,'../../logs/m5-3f-r1-unknown2.json'),JSON.stringify(out,null,2));process.exit(process.exitCode??0);
}
