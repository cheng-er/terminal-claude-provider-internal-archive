// Reviewer SDK-only checks on the isolated 6960 daemon (fake Claude only, no browser).
import fs from 'node:fs';import {randomUUID} from 'node:crypto';import {spawnSync} from 'node:child_process';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
import {connect,click,js,shot,close} from './cdp.mjs';
const root=import.meta.dirname,info=JSON.parse(fs.readFileSync(root+'/fixture/m5-agent.json')),out={checks:[],facts:{}};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'rv-e2e',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('condition timeout');};
const binding=()=>JSON.parse(fs.readFileSync(root+'/sol-registry/managed/'+info.sid+'.json','utf8'));
const intent=()=>JSON.parse(fs.readFileSync(root+'/sol-registry/intents/'+info.sid+'.json','utf8'));
const fake=()=>fs.readFileSync(root+'/logs/fake-'+binding().runId+'.ndjson','utf8').trim().split('\n').map(JSON.parse);
const timelineText=async()=>(await c.fetchAgentTimeline(info.agentId,{limit:1000})).entries.map(e=>e.item?.text??'').join('\n');
const check=(name,ok,details)=>{out.checks.push({name,ok,details});};
try{
 await connect();await click('[data-testid="workspace-tab-agent_'+info.agentId+'"]');
 const b0=binding();
 // 1 delivery
 await c.sendAgentMessage(info.agentId,'RV hello one',{messageId:randomUUID()});
 await wait(()=>fake().some(e=>e.event==='submit'&&e.text==='RV hello one'));
 check('message delivered to fake',true);
 await wait(async()=>(await c.fetchAgent({agentId:info.agentId})).agent.status!=='running',30000).catch(()=>{});
 // 2 options while running: low then back to high
 const inputCount=()=>fake().filter(e=>["input","submit","escape"].includes(e.event)).length;const before=inputCount();
 await c.setAgentThinkingOption(info.agentId,'low');
 await wait(()=>intent().pendingOptions?.effort==='low');
 await c.setAgentThinkingOption(info.agentId,'high');
 await sleep(1500);
 const agentAfter=(await c.fetchAgent({agentId:info.agentId})).agent;
 out.facts.options={effective:binding().effectiveOptions,pendingIntent:intent().pendingOptions,pasoShownThinking:agentAfter.thinkingOptionId??agentAfter.config?.thinkingOptionId??null,fakeEventsAdded:inputCount()-before};
 check('revert to effective value clears pending (expected)',intent().pendingOptions.effort==='high',out.facts.options);
 check('option change writes nothing to terminal',inputCount()===before,{added:inputCount()-before});
 check('deferred notice visible',(await timelineText()).includes('下一条消息生效'));
 await c.setAgentMode(info.agentId,'bypassPermissions');await wait(()=>intent().pendingOptions.mode==='bypassPermissions');await c.setAgentMode(info.agentId,b0.effectiveOptions.mode);await wait(()=>intent().pendingOptions.mode===b0.effectiveOptions.mode);check('permission revert cancels pending bypass',intent().pendingOptions.mode===b0.effectiveOptions.mode);
 await wait(()=>js('document.body.innerText.includes("下一条消息生效")'));await shot('m5-r3-revert-options');check('native conversation displays deferred option values',await js('document.body.innerText.includes("下一条消息生效")'));
 // 3 /show-terminal viewer
 const termsBefore=(await c.listTerminals()).terminals;
 out.facts.claudeTerminal=termsBefore.find(t=>t.id===b0.terminalId);
 check('Claude terminal not in project workspace',out.facts.claudeTerminal&&out.facts.claudeTerminal.workspaceId!==info.workspaceId,out.facts.claudeTerminal);
 await c.sendAgentMessage(info.agentId,'/show-terminal',{messageId:randomUUID()});
 const viewer=await wait(async()=>(await c.listTerminals()).terminals.find(t=>!termsBefore.some(x=>x.id===t.id)));
 out.facts.viewer=viewer;
 check('viewer opened in project workspace',viewer.workspaceId===info.workspaceId,viewer);
 check('/show-terminal not sent into Claude',!fake().some(e=>JSON.stringify(e).includes('show-terminal')));
 const cap=await wait(async()=>{const f=await c.captureTerminal(viewer.id,{stripAnsi:true});return f.lines?.join('\n').includes('只读查看')&&f;},10000);
 out.facts.viewerTitle=viewer.name??viewer.title;out.facts.viewerFirstLine=cap.lines.find(l=>l.includes('只读'));
 const n=inputCount();
 c.sendTerminalInput(viewer.id,{type:'input',data:'typed-in-viewer'});c.sendTerminalInput(viewer.id,{type:'input',data:'\r'});c.sendTerminalInput(viewer.id,{type:'input',data:'\x1b'});
 await sleep(2500);
 check('viewer input not forwarded',inputCount()===n&&!fake().some(e=>JSON.stringify(e).includes('typed-in-viewer')),{added:inputCount()-n});
 await c.sendAgentMessage(info.agentId,'/show-terminal',{messageId:randomUUID()});await sleep(500);check('one viewer reused',(await c.listTerminals()).terminals.filter(t=>t.workspaceId===info.workspaceId&&t.id!==b0.terminalId).length===1);
 // viewer resource use over 20 s
 const ps=()=>JSON.parse(spawnSync('powershell',['-NoProfile','-Command',"Get-CimInstance Win32_Process | ?{$_.CommandLine -like '*managed-viewer.mjs*' -and $_.Name -eq 'node.exe'} | Select ProcessId,KernelModeTime,UserModeTime,WorkingSetSize,HandleCount | ConvertTo-Json -Compress"],{encoding:'utf8'}).stdout||'null');
 const p1=ps();await sleep(20000);const p2=ps();out.facts.viewerProc={p1,p2};
 if(p1&&p2&&!Array.isArray(p1)){out.facts.viewerCpuPct=((p2.KernelModeTime+p2.UserModeTime-p1.KernelModeTime-p1.UserModeTime)/1e7/20*100).toFixed(2);out.facts.viewerWorkingSetMB=(p2.WorkingSetSize/1048576).toFixed(1);}
 await c.killTerminal(viewer.id);await sleep(1500);
 check('closing viewer keeps Claude',(await c.listTerminals()).terminals.some(t=>t.id===b0.terminalId)&&binding().state==='running'&&binding().runId===b0.runId);
}catch(e){out.error=e.stack;process.exitCode=1;}finally{fs.writeFileSync(root+'/../../logs/m5-3r1-e2e.json',JSON.stringify(out,null,2));console.log(JSON.stringify(out.checks.map(x=>[x.name,x.ok])));if(out.checks.some(x=>!x.ok))process.exitCode=1;if(out.error)console.log(out.error);await c.close();await close();}
