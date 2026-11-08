import fs from 'node:fs';import {js,cdp,click,shot,connect,close} from './cdp.mjs';import {root,sleep,wait,aid} from './common.mjs';import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m4-gate-ui',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const gate=JSON.parse(fs.readFileSync(root+'/fixture/gate-agent.json')).id,e={checks:[]};
const logs=()=>fs.existsSync(root+'/logs/gate-acp.ndjson')?fs.readFileSync(root+'/logs/gate-acp.ndjson','utf8').trim().split('\n').map(JSON.parse):[];
const send=async text=>{await js(`(()=>{const e=[...document.querySelectorAll('textarea[placeholder]')].find(e=>e.getBoundingClientRect().width>0);e.focus()})()`);await cdp('Input.insertText',{text});for(const type of ['keyDown','keyUp'])await cdp('Input.dispatchKeyEvent',{type,key:'Enter',code:'Enter',windowsVirtualKeyCode:13});};
try{
 await connect();await click('[data-testid="workspace-tab-agent_'+gate+'"]');await sleep(1000);
 e.idleStop=await js(`!!document.querySelector('[aria-label="停止 Agent"]')`);e.idleBody=await js('document.body.innerText');await shot('gate-idle-no-stop');
 await send('GATE-B-FIRST');await wait(()=>logs().some(r=>r.method==='session/prompt'));await shot('gate-active-stop');
 const before=logs().length;await send('GATE-B-SECOND');await sleep(800);e.secondWhileActive=logs().slice(before);e.activeBody=await js('document.body.innerText');await shot('gate-second-during-active');
 await c.cancelAgent(gate).catch(err=>{e.stopError=String(err);});await sleep(300);
 for(const behavior of ['steer','interrupt']){
  const mark='GATE-C-'+behavior;await c.sendAgentMessage(gate,mark+'-FIRST');await wait(()=>logs().some(r=>r.params?.prompt?.some?.(b=>b.text?.includes(mark+'-FIRST'))));
  const start=logs().length;await c.sendAgentMessage(gate,mark+'-FROM-AGENT',{sourceAgentId:aid('alpha'),activeTurnBehavior:behavior});await wait(()=>logs().slice(start).some(r=>r.method==='session/prompt'&&r.params?.prompt?.some?.(b=>b.text?.includes(mark+'-FROM-AGENT'))),20000);e[behavior]=logs().slice(start);await shot('gate-agent-'+behavior);await c.cancelAgent(gate);await sleep(500);
 }
 e.checks=[{name:'a idle composer has no stop',passed:e.idleStop===false},{name:'b capture active new-message behavior',passed:e.secondWhileActive.some(r=>r.method==='session/cancel')},{name:'c both behaviors dispatch observed',passed:!!e.steer?.some(r=>r.method==='session/prompt')&&!!e.interrupt?.some(r=>r.method==='session/prompt')}];if(e.checks.some(c=>!c.passed))process.exitCode=1;
}catch(err){e.error=String(err);process.exitCode=1;}finally{fs.writeFileSync(root+'/logs/gate-ui.json',JSON.stringify(e,null,2));await c.close();await close();console.log(JSON.stringify(e));}

