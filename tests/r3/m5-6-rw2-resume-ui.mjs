import fs from 'node:fs';import assert from 'node:assert/strict';import {spawn} from 'node:child_process';
import {setup,wait,sleep,shot} from './m5-5b-ui-support.mjs';import {cdp,connect,click,js,close} from './cdp.mjs';import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const out={checks:[],facts:{}},root=import.meta.dirname;let h,c;
const ps=async file=>{const child=spawn('powershell',['-NoProfile','-ExecutionPolicy','Bypass','-File',root+'/'+file,...(file==='start.ps1'?['-PreserveConfig']:[])],{windowsHide:true,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);child.once('exit',()=>setTimeout(()=>{child.stdout.destroy();child.stderr.destroy();},150));const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});out.facts[file]={exit,stdout,stderr};assert.equal(exit,0,stderr);};
try{
 h=await setup();const thought='RW2_RESUME_THOUGHT_8f23',body='RW2_RESUME_ANSWER_8f23';await h.emit({type:'assistant',message:{content:[{type:'thinking',thinking:thought},{type:'text',text:body}]}});await h.control('finish');await wait(async()=>(await h.timeline()).some(e=>e.item.text===body));await wait(async()=>(await h.c.fetchAgent(h.a.id)).agent.status==='idle');
 out.facts.before=await h.timeline();await h.c.close();await cdp('Page.navigate',{url:'about:blank'});await ps('m5-3g-r2-stop-daemon.ps1');await ps('start.ps1');
 c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m5-6-rw2-resume',clientType:'cli',reconnect:{enabled:false}});await c.connect();await cdp('Page.navigate',{url:'http://127.0.0.1:18460'});await connect();await click('[data-testid="workspace-tab-agent_'+h.a.id+'"]');
 const daemon=()=>fs.readFileSync(root+'/../../paseo-home-r4/daemon.log','utf8');await wait(()=>daemon().includes('Agent resumed from persistence'));
 // Full daemon shutdown also stops its managed terminal. A new prompt restores
 // that fake runtime before bridge bind can replay the original transcript.
 await c.sendAgentMessage(h.a.id,'RW2_RESTORE_RUNTIME',{messageId:'rw2-restore-runtime'});await wait(()=>h.events().some(e=>e.event==='submit'&&e.text==='RW2_RESTORE_RUNTIME'));await h.control('finish');await wait(async()=>(await c.fetchAgentTimeline(h.a.id,{limit:1000})).entries.some(e=>e.item.text===body));await sleep(12000);
 const timeline=(await c.fetchAgentTimeline(h.a.id,{limit:1000})).entries,dom=await js('document.body.innerText');out.facts.after=timeline;out.facts.dom=dom;out.facts.resumedLines=daemon().split('\n').filter(l=>l.includes('Agent resumed from persistence'));
 assert(!dom.includes('实时内容可能不完整'));assert(!timeline.some(e=>e.item.text?.includes('实时内容可能不完整')));out.checks.push('persistence resume completes without incomplete notice');
 assert.equal(dom.split(body).length-1,1);out.checks.push('restored UI displays answer exactly once');
 out.facts.thoughtObservation={beforeReasoning:out.facts.before.filter(e=>e.item.type==='reasoning').map(e=>e.item.text),afterReasoning:timeline.filter(e=>e.item.type==='reasoning').map(e=>e.item.text),visibleOccurrences:dom.split(thought).length-1};
 await shot('m5-6-rw2-persistence-resume');
}catch(error){out.error=error.stack;out.checks.push({name:'persistence resume assertions',ok:false});process.exitCode=1;}
finally{if(c&&h)await c.archiveAgent(h.a.id).catch(()=>{});else if(h?.c.isConnected)await h.c.archiveAgent(h.a.id).catch(()=>{});await c?.close();await h?.c.close();await close();fs.writeFileSync(new URL('../../logs/m5-6-rw2-resume-ui.json',import.meta.url),JSON.stringify(out,null,2));console.log(JSON.stringify({checks:out.checks,error:out.error}));}
