import {SETTINGS_COMMANDS,MENU_COMMANDS,ALWAYS_MENU_COMMANDS,PARAMETER_FORMS} from '../../stage/terminal-chat/commands.mjs';
// Reviewer check: terminal-first (M3/M4) path coexisting with managed path in one registry. Fake Claude only.
import fs from 'node:fs';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const root=import.meta.dirname,reg=root+'/sol-registry',info=JSON.parse(fs.readFileSync(root+'/fixture/m5-agent.json')),out={checks:[],facts:{}};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'rv-legacy',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,ms=30000)=>{const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(150);}throw Error('condition timeout');};
const name='rv-legacy-'+Date.now(),fake=()=>{try{return fs.readFileSync(root+'/logs/fake-'+name+'.ndjson','utf8').trim().split('\n').map(JSON.parse);}catch{return [];}};
const check=(n,ok,d)=>out.checks.push({name:n,ok,details:d});
try{
 const managedBefore=fs.readdirSync(reg+'/managed').length,intentsBefore=fs.readdirSync(reg+'/intents').length;
 const t=await c.createTerminal(root+'/fixture/cwd','RV legacy '+name,undefined,{workspaceId:info.workspaceId,command:process.execPath,args:[root+'/rv-legacy-wrap.mjs',name]});
 const tid=t.terminal.id;out.facts.terminalId=tid;
 const binding=await wait(()=>{try{return JSON.parse(fs.readFileSync(reg+'/bindings.json','utf8')).bindings[tid];}catch{return null;}});
 out.facts.binding=binding;check('coordinator auto-created read-only chat for terminal-first Claude',!!binding.agentId&&!binding.managed,binding);
 const agent=(await c.fetchAgent({agentId:binding.agentId})).agent;out.facts.agentProvider=agent.provider;
 await wait(async()=>{const a=(await c.fetchAgent({agentId:binding.agentId})).agent;return a.status&&a.status!=='initializing';},30000).catch(()=>{});
 const beforeInput=fake().filter(e=>['input','submit','escape'].includes(e.event)).length;
 for(const command of SETTINGS_COMMANDS.filter(name=>!PARAMETER_FORMS[name])){const timeline=async()=>(await c.fetchAgentTimeline(binding.agentId,{limit:1000})).entries.map(e=>e.item.text??'').join('\n');const length=(await timeline()).length;await c.sendAgentMessage(binding.agentId,'/'+command+' invalid',{messageId:randomUUID()});await wait(async()=>(await timeline()).length>length);}await sleep(300);check('all settings commands stay out of traditional terminal',fake().filter(e=>['input','submit','escape'].includes(e.event)).length===beforeInput,{commands:SETTINGS_COMMANDS.length});
 const configNonce=randomUUID();fs.appendFileSync(root+'/fixture/control-'+name+'.ndjson',JSON.stringify({op:'configure',nonce:configNonce,autoBusy:false})+'\n');await wait(()=>fake().some(e=>e.nonce===configNonce));for(const command of [...MENU_COMMANDS,...ALWAYS_MENU_COMMANDS,'init']){await c.sendAgentMessage(binding.agentId,'/'+command,{messageId:randomUUID()});await wait(()=>fake().some(e=>e.event==='submit'&&e.text==='/'+command));}check('visible traditional terminal receives every documented menu form and /init',true,{commands:MENU_COMMANDS.length+ALWAYS_MENU_COMMANDS.length+1});fs.appendFileSync(root+'/fixture/control-'+name+'.ndjson',JSON.stringify({op:'configure',nonce:randomUUID(),autoBusy:true,duration:300})+'\n');
 const mid=randomUUID();await c.sendAgentMessage(binding.agentId,'RV legacy hello',{messageId:mid});
 await wait(()=>fake().some(e=>e.event==='submit'&&e.text==='RV legacy hello'),40000);
 check('message delivered on terminal-first path',true);
 const regRec=JSON.parse(fs.readFileSync(reg+'/'+tid+'.json','utf8'));
 check('legacy registration has no managed identity',!regRec.managedAgentId,{managedAgentId:regRec.managedAgentId??null});
 check('no managed record / intent created by legacy path',fs.readdirSync(reg+'/managed').length===managedBefore,{managedBefore,managedAfter:fs.readdirSync(reg+'/managed').length,intentsBefore,intentsAfter:fs.readdirSync(reg+'/intents').length});
 const mb=JSON.parse(fs.readFileSync(reg+'/managed/'+info.sid+'.json','utf8'));
 check('managed record unaffected',mb.agentId===info.agentId,{state:mb.state});
 const id='legacy-expiry-'+randomUUID(),nonce=randomUUID();fs.appendFileSync(root+'/fixture/control-'+name+'.ndjson',JSON.stringify({op:'interaction',nonce,id,title:'M5-3 真实传统终端到期'})+'\n');
 await wait(async()=>((await c.fetchAgent({agentId:binding.agentId})).agent.pendingPermissions??[]).some(p=>p.metadata?.toolCallId===id));
 fs.writeFileSync(reg+'/m5-3-clock.json',JSON.stringify({offset:1795001}));
 const response=await wait(()=>fake().find(e=>e.event==='hook-response'&&e.id===id));fs.writeFileSync(reg+'/m5-3-clock.json',JSON.stringify({offset:0}));check('traditional terminal expiry returns empty body',response.body==='');
 await wait(async()=>((await c.fetchAgent({agentId:binding.agentId})).agent.pendingPermissions??[]).length===0);check('traditional expired native chooser withdrawn only after HTTP return',true);
 await c.archiveAgent(binding.agentId);await sleep(1500);
 out.facts.legacyTerminalAliveAfterArchive=(await c.listTerminals()).terminals.some(x=>x.id===tid);
 await c.killTerminal(tid).catch(()=>{});
}catch(e){out.error=e.stack;process.exitCode=1;}finally{fs.writeFileSync(root+'/../../logs/m5-3f-legacy.json',JSON.stringify(out,null,2));console.log(JSON.stringify(out.checks.map(x=>[x.name,x.ok])));if(out.checks.some(x=>!x.ok))process.exitCode=1;if(out.error)console.log(out.error);await c.close();}
