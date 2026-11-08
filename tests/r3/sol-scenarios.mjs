import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {missingRecoveryNotice} from '../../stage/terminal-chat/recovery-access.mjs';
const root=import.meta.dirname,dir=root+'/sol-registry',info=JSON.parse(fs.readFileSync(root+'/fixture/m5-agent.json')),checks=[],facts={};
const c=new DaemonClient({url:'ws://127.0.0.1:6960/ws',clientId:'sol-scenarios',clientType:'cli',reconnect:{enabled:false}});await c.connect();
const sleep=ms=>new Promise(r=>setTimeout(r,ms)),wait=async(f,ms=30000)=>{const until=Date.now()+ms;while(Date.now()<until){const v=await f();if(v)return v;await sleep(100);}throw Error('condition timeout');};
const file=sid=>dir+'/managed/'+sid+'.json',binding=sid=>{try{return JSON.parse(fs.readFileSync(file(sid)));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const events=b=>fs.readFileSync(root+'/logs/fake-'+b.runId+'.ndjson','utf8').trim().split('\n').map(JSON.parse);
const timeline=async id=>(await c.fetchAgentTimeline(id,{limit:1000})).entries.map(e=>e.item?.text??'').join('\n');
const send=(id,text)=>c.sendAgentMessage(id,text,{messageId:randomUUID()});
const create=title=>c.createAgent({workspaceId:info.workspaceId,config:{provider:'terminal-claude',cwd:root+'/fixture/cwd',title}});
const archive=async a=>{await c.archiveAgent(a.id);await wait(()=>binding(a.persistence.sessionId)?.state==='archived',20000);};
const launchCount=()=>fs.readdirSync(dir+'/launch').filter(n=>n.endsWith('.json')&&!n.endsWith('.exit.json')).length;
try{
 // Real ACP load establishes access before a separate cleanup instance runs.
 const a=await create('Sol N-1 恢复保留'),sid=a.persistence.sessionId;
 await wait(()=>binding(sid)?.state==='running');const first=binding(sid);await archive(a);
 const aged={...binding(sid),terminalAt:new Date(Date.now()-100*86400000).toISOString()};fs.writeFileSync(file(sid),JSON.stringify(aged));
 await c.refreshAgent(a.id);await wait(()=>fs.existsSync(dir+'/intents/'+sid+'.json'));
 const o=new ManagedOwner({directory:dir,runtime:JSON.parse(fs.readFileSync(dir+'/terminal-chat-runtime.json')),log(){}});
 await o.cleanup({bindings:{}},async()=>{},(await c.listTerminals()).terminals);
 assert(fs.existsSync(file(sid)));await send(a.id,'Sol preserved context');await wait(()=>binding(sid)?.state==='running');const resumed=binding(sid);
 await wait(()=>events(resumed).some(e=>e.event==='submit'&&e.text==='Sol preserved context'));
 assert.equal(resumed.claudeSessionId,first.claudeSessionId);assert(events(resumed).find(e=>e.event==='ready').args.includes('--resume'));
 checks.push('N-1 real ACP open -> cleanup -> message resumes original UUID');facts.resume={original:first.claudeSessionId,resumed:resumed.claudeSessionId};await archive(a);
 // Recovery truly missing: exact visible notice, no launch until explicit command.
 const m=await create('Sol N-1 记录缺失'),msid=m.persistence.sessionId;await wait(()=>binding(msid)?.state==='running');const mb=binding(msid);await archive(m);
 for(const d of ['managed','intents','intents-done']){const p=dir+'/'+d+'/'+msid+'.json';if(fs.existsSync(p))fs.unlinkSync(p);}
 const count=launchCount();await c.refreshAgent(m.id);await send(m.id,'Sol ordinary message without recovery');await wait(async()=>(await timeline(m.id)).includes(missingRecoveryNotice));await sleep(1200);
 assert.equal(launchCount(),count);assert(!(await c.listTerminals()).terminals.some(t=>t.id===mb.terminalId));checks.push('N-1 missing recovery shows exact notice and normal message never launches');
 await send(m.id,'/restart-terminal');await wait(()=>binding(msid)?.state==='running');const fresh=binding(msid);assert.notEqual(fresh.claudeSessionId,mb.claudeSessionId);assert(!events(fresh).find(e=>e.event==='ready').args.includes('--resume'));checks.push('N-1 only explicit restart starts fresh context');await archive(m);
 // Real delete during a busy turn must follow Esc -> /exit -> close -> deactivate.
 const d=await create('Sol N-4 删除繁忙对话'),dsid=d.persistence.sessionId;await wait(()=>binding(dsid)?.state==='running');const db=binding(dsid);
 fs.appendFileSync(root+'/fixture/control-'+db.runId+'.ndjson',JSON.stringify({op:'configure',duration:60000,autoBusy:true})+'\n');await sleep(100);await send(d.id,'Sol busy before delete');await wait(()=>events(db).some(e=>e.event==='submit'&&e.text==='Sol busy before delete'));
 const began=Date.now();await c.deleteAgent(d.id);await sleep(1500);assert(fs.existsSync(dir+'/intents/'+dsid+'.json'));assert((await c.listTerminals()).terminals.some(t=>t.id===db.terminalId));checks.push('N-4 first missing observation keeps intent and terminal');
 await wait(()=>binding(dsid)?.state==='archived',25000);await wait(()=>!fs.existsSync(dir+'/intents/'+dsid+'.json'));
 const elapsed=Date.now()-began;assert(elapsed>=10000);const log=events(db),escape=log.findIndex(e=>e.event==='escape'),exit=log.findIndex(e=>e.event==='submit'&&e.text==='/exit'),ended=log.findIndex(e=>e.event==='exit');assert(escape>=0&&exit>escape&&ended>exit);assert(!(await c.listTerminals()).terminals.some(t=>t.id===db.terminalId));
 checks.push('N-4 two confirmed misses >=10s; Esc -> /exit -> terminal gone -> intent deactivated');facts.deletion={elapsed,escape,exit,ended};
}catch(e){facts.error=e.stack;process.exitCode=1;}finally{console.log(JSON.stringify({checks,facts}));fs.writeFileSync(root+'/../../logs/m5-2-r4-scenarios.json',JSON.stringify({checks,facts},null,2));await c.close();}
