import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';import {connect,click,js,shot,close,sleep} from './cdp.mjs';
const root=import.meta.dirname,info=JSON.parse(fs.readFileSync(root+'/fixture/m5-agent.json'));const result={checks:[]};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m5-ui',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const wait=async(fn,ms=20000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await sleep(100);}throw Error('condition timeout');};
const binding=()=>JSON.parse(fs.readFileSync(root+'/m5-registry/managed/'+info.sid+'.json'));
const fake=b=>fs.readFileSync(root+'/logs/fake-'+b.runId+'.ndjson','utf8').trim().split('\n').map(JSON.parse);
try{
 await connect();await click('[data-testid="workspace-tab-agent_'+info.agentId+'"]');
 await wait(()=>js(`document.body.innerText.includes('终端位于项目工作区')`));await shot('m5-2-created');result.checks.push('visible terminal location');
 assert(await js(`document.body.innerText.includes(${JSON.stringify('终端 Claude · M5 零消息启动')})`));result.checks.push('terminal renamed to visible conversation title');
 await c.setAgentThinkingOption(info.agentId,'low');
 await wait(()=>js(`document.body.innerText.includes('下次启动生效')`));await shot('m5-2-options');result.checks.push('visible deferred options notice');
 assert.equal((await c.fetchAgent({agentId:info.agentId})).agent.effectiveThinkingOptionId,'high');assert.equal(binding().effectiveOptions.effort,'high');await wait(()=>binding().pendingOptions.effort==='low');result.checks.push('effective high and pending low separated');
 const b=binding();const before=fake(b).filter(x=>x.event==='escape').length;
 fs.appendFileSync(root+'/fixture/control-'+b.runId+'.ndjson',JSON.stringify({op:'configure',duration:60000,autoBusy:true})+'\n');
 await c.sendAgentMessage(info.agentId,'M5 busy close',{messageId:randomUUID()});await wait(()=>fake(b).some(x=>x.event==='submit'&&x.text==='M5 busy close'));
 await shot('m5-2-busy');await click('[data-testid="workspace-agent-close-'+info.agentId+'"]');
 await wait(async()=>!!(await c.fetchAgent({agentId:info.agentId}))?.agent?.archivedAt);result.checks.push('tab close archives agent');
 await wait(()=>binding().state==='archived',15000);const events=fake(b);assert.equal(events.filter(x=>x.event==='escape').length,before+1);assert(events.some(x=>x.event==='submit'&&x.text==='/exit'));assert(events.findIndex(x=>x.event==='escape')<events.findIndex(x=>x.event==='submit'&&x.text==='/exit'));result.checks.push('busy archive Esc then exit');assert(!(await c.listTerminals()).terminals.some(t=>t.id===b.terminalId));result.checks.push('terminal closed after fake exits');await shot('m5-2-archived');
 const record=(await c.fetchAgent({agentId:info.agentId})).agent;
 await c.refreshAgent(info.agentId);await wait(()=>binding().state==='running');const restored=binding();assert.notEqual(restored.terminalId,b.terminalId);assert.equal(restored.claudeSessionId,b.claudeSessionId);assert(fake(restored).find(x=>x.event==='ready').args.includes('--resume'));assert.equal(restored.effectiveOptions.effort,'low');result.checks.push('unarchive resumes same Claude id with pending low applied');
 await click('[data-testid$="'+info.workspaceId+'"]');await sleep(500);await shot('m5-2-restored');
 await c.archiveAgent(info.agentId);await wait(()=>binding().state==='archived',15000);assert(fake(restored).some(x=>x.event==='submit'&&x.text==='/exit'));assert(!fake(restored).some(x=>x.event==='escape'));result.checks.push('idle archive exits without Esc');
}catch(e){result.error=e.stack;process.exitCode=1;}finally{fs.writeFileSync(root+'/../../logs/m5-2-r3-ui.json',JSON.stringify(result,null,2));await c.close();await close();console.log(JSON.stringify(result));}
