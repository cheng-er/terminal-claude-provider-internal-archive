import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';import {connect,click,js,shot,close,sleep} from './cdp.mjs';
const root=import.meta.dirname,dir=root+'/sol-registry',runtimeFile=dir+'/terminal-chat-runtime.json',runtime=JSON.parse(fs.readFileSync(runtimeFile)),out={checks:[],facts:{}};
const wait=async(fn,ms=35000)=>{const end=Date.now()+ms;while(Date.now()<end){const r=await fn();if(r)return r;await sleep(100);}throw Error('restart failure timeout');};
const stopOwner=async()=>{const file=dir+'/coordinator.lock';if(fs.existsSync(file)){const l=JSON.parse(fs.readFileSync(file));fs.writeFileSync(dir+'/stop-request.json',JSON.stringify({token:l.token}));await wait(()=>!fs.existsSync(file)||JSON.parse(fs.readFileSync(file)).token!==l.token);}};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'m5-3-restart-failure',clientType:'cli',reconnect:{enabled:false}});await c.connect();let a,sid;
const binding=()=>{try{return JSON.parse(fs.readFileSync(dir+'/managed/'+sid+'.json'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const fake=b=>{try{return fs.readFileSync(root+'/logs/fake-'+b.runId+'.ndjson','utf8').trim().split('\n').filter(Boolean).map(JSON.parse);}catch(e){if(e.code==='ENOENT')return [];throw e;}};
async function fixtureReady(){let selected;await wait(()=>{const x=binding();if(x?.state==='running'&&fake(x).some(r=>r.event==='ready')){selected=x;return true;}});await sleep(100);const stable=binding();assert.equal(stable.runId,selected.runId,'fixture run changed after one poll');assert.equal(stable.state,'running');assert(fake(stable).some(r=>r.event==='ready'));return stable;}
try{
 await stopOwner();fs.writeFileSync(runtimeFile,JSON.stringify({...runtime,claudeArgs:[root+'/m5-3-fail-restart.mjs']}));
 const info=JSON.parse(fs.readFileSync(root+'/fixture/m5-agent.json'));
 a=await c.createAgent({workspaceId:info.workspaceId,config:{provider:'terminal-claude',cwd:root+'/fixture/cwd',title:'M5-3 重启失败重试',modeId:'default',model:'claude-opus-4-6',thinkingOptionId:'high'}});sid=a.persistence.sessionId;
 await wait(()=>binding()?.state==='running');const first=binding();
 await c.sendAgentMessage(a.id,'M5-3 establish transcript',{messageId:randomUUID()});await wait(()=>fake(first).some(r=>r.event==='submit'&&r.text==='M5-3 establish transcript'));await wait(async()=>(await c.fetchAgent(a.id)).agent.status==='idle');
 await connect();await click('[data-testid="workspace-tab-agent_'+a.id+'"]');
 await c.setAgentThinkingOption(a.id,'low');await c.sendAgentMessage(a.id,'M5-3 must not deliver on failure',{messageId:randomUUID()});await wait(()=>binding()?.state==='start-failed');
 await wait(()=>js('document.body.innerText.includes("按新选项重启失败")'));assert(!fake(first).some(r=>r.event==='submit'&&r.text==='M5-3 must not deliver on failure'));await shot('m5-3-restart-failed');out.checks.push('changed-option restart failure visible; message not written');
 await c.sendAgentMessage(a.id,'/restart-terminal',{messageId:randomUUID()});const second=await fixtureReady(),argv=fake(second).find(r=>r.event==='ready').args;assert.equal(argv[argv.indexOf('--resume')+1],first.claudeSessionId);assert.equal(argv[argv.indexOf('--effort')+1],'low');out.checks.push('explicit retry resumes original Claude session with new effort');
 await c.sendAgentMessage(a.id,'M5-3 resend after retry',{messageId:randomUUID()});await wait(()=>fake(second).some(r=>r.event==='submit'&&r.text==='M5-3 resend after retry'));out.checks.push('resubmitted text delivered only after successful retry');out.facts={first,second};
}catch(e){out.error=e.stack;out.checks.push({name:'restart failure scenario aborted: '+e.message,ok:false});try{out.facts.failureBinding=binding();out.facts.failureFake=out.facts.failureBinding?fake(out.facts.failureBinding):[];out.facts.failureAgent=a?await c.fetchAgent(a.id):null;}catch(diagnosticError){out.facts.diagnosticError=String(diagnosticError);}process.exitCode=1;}finally{
 if(a){await c.archiveAgent(a.id);await wait(()=>binding()?.state==='archived').catch(e=>{out.cleanupError=String(e);process.exitCode=1;});}
 fs.writeFileSync(runtimeFile,JSON.stringify(runtime));await stopOwner();await c.close();await close();fs.writeFileSync(root+'/../../logs/m5-3f-restart-failure.json',JSON.stringify(out,null,2));console.log(JSON.stringify(out));
}
