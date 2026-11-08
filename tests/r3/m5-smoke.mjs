import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
const root=import.meta.dirname,registry=root+'/sol-registry',log={checks:[]};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m5-smoke',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const wait=async(fn,ms=25000)=>{const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await new Promise(r=>setTimeout(r,100));}throw Error('condition timeout');};
let sid;const binding=()=>{try{return JSON.parse(fs.readFileSync(registry+'/managed/'+sid+'.json','utf8'));}catch{return null;}};
try{
 const cwd=path.join(root,'fixture/cwd');const workspace=await c.createWorkspace({source:{kind:'directory',path:cwd},title:'M5 实施 · 假 Claude'});fs.writeFileSync(root+'/fixture/workspace.json',JSON.stringify(workspace));
 const opts=defaults();const agent=await c.createAgent({workspaceId:workspace.workspace.id,config:{provider:'terminal-claude',cwd,title:'M5 零消息启动',model:opts.model,thinkingOptionId:'high',modeId:'plan'}});sid=agent.persistence.sessionId;log.agent=agent;log.workspace=workspace;
 const b=await wait(()=>binding()?.state==='running'&&binding());log.binding=b;assert.equal(b.effectiveOptions.effort,'high');assert.equal(b.effectiveOptions.mode,'plan');log.checks.push('zero-prompt startup uses selected effort and mode');
 const fakes=()=>fs.readFileSync(root+'/logs/fake-'+b.runId+'.ndjson','utf8').trim().split('\n').map(JSON.parse);
 const ready=fakes().find(e=>e.event==='ready');assert(ready.args.includes('--model'));assert(ready.args.includes('--permission-mode'));log.checks.push('fake receives argv');
 assert(!fakes().some(e=>e.event==='submit'));log.checks.push('no prompt submitted before startup');
 fs.writeFileSync(root+'/fixture/m5-agent.json',JSON.stringify({agentId:agent.id,sid,workspaceId:workspace.workspace.id,runId:b.runId}));
}catch(e){log.error=e.stack;process.exitCode=1;}finally{fs.writeFileSync(root+'/../../logs/m5-2-r4-smoke.json',JSON.stringify(log,null,2));await c.close();console.log(JSON.stringify({checks:log.checks,error:log.error}));}
