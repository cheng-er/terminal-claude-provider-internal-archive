// Observe an actual archived-load restoration before asking restart to absorb it.
import fs from 'node:fs';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
import {DaemonClient} from '../../stage/terminal-chat/sdk.mjs';
const root=import.meta.dirname,dir=root+'/sol-registry',file=dir+'/terminal-chat-runtime.json',r=JSON.parse(fs.readFileSync(file));
let lastObservation;
const observe=b=>{const raw=JSON.stringify(b);if(raw!==lastObservation){lastObservation=raw;fs.appendFileSync(root+'/logs/m5-5b-reset-observation.ndjson',JSON.stringify({at:Date.now(),binding:b})+'\n');}return b;};
const binding=sid=>observe(JSON.parse(fs.readFileSync(dir+'/managed/'+sid+'.json')));
const events=run=>{const file=root+'/logs/fake-'+run+'.ndjson';return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];};
const barrier=root+'/fixture/reset-start-barrier';fs.writeFileSync(barrier,'owned reset startup barrier');
r.claudeArgs=[root+'/fake-claude.mjs'];r.hiddenTerminal=true;r.launcherEnv={...r.launcherEnv,M5_FAKE_START_BARRIER:barrier};fs.writeFileSync(file,JSON.stringify(r));
const wait=async f=>{const end=Date.now()+30000;while(Date.now()<end){if(await f())return;await new Promise(r=>setTimeout(r,100));}throw Error('runtime reset timeout');};
const lock=dir+'/coordinator.lock';
if(fs.existsSync(lock)){const lease=JSON.parse(fs.readFileSync(lock));fs.writeFileSync(dir+'/stop-request.json',JSON.stringify({token:lease.token}));await wait(()=>!fs.existsSync(lock)||JSON.parse(fs.readFileSync(lock)).token!==lease.token);}
const info=JSON.parse(fs.readFileSync(root+'/fixture/m5-agent.json')),c=new DaemonClient({url:r.url,clientId:'sol-reset',clientType:'cli',reconnect:{enabled:false}});await c.connect();
try{
 const previous=binding(info.sid);assert.equal(previous.state,'archived');
 // The old fixture relied on implicit load winning the race against restart.
 await c.refreshAgent(info.agentId);
 let restored;
 await wait(()=>{const b=binding(info.sid);if(b.runId!==previous.runId&&b.state==='starting'&&b.terminalId&&b.recoveryStart?.sourceRunId===previous.runId){restored=b;return true;}return false;});
 const requestId=randomUUID(),sent=c.sendAgentMessage(info.agentId,'/restart-terminal',{messageId:requestId});let pending;
 await wait(()=>{const b=binding(info.sid);if(b.runId!==previous.runId&&b.state==='starting'&&b.recoveryRestart?.status==='pending'){pending=b;return true;}return false;});
 assert.equal(pending.runId,restored.runId);assert.equal(pending.recoveryStart,undefined);
 const intent=JSON.parse(fs.readFileSync(dir+'/intents/'+info.sid+'.json'));
 assert.equal(pending.recoveryRestart.requestId,intent.restartRequest);assert.equal(intent.restartTarget.runId,restored.runId);
 const proof={requestId,previous,restored,pending,intent,pendingObservedAt:Date.now(),releasedAt:Date.now()};
 fs.unlinkSync(barrier);await sent;
 await wait(()=>{const b=binding(info.sid);return b.runId!==previous.runId&&b.state==='running'&&events(b.runId).some(e=>e.event==='ready');});
 proof.ready=binding(info.sid);assert.equal(proof.ready.runId,pending.runId);
 const fake=events(proof.ready.runId),ready=fake.find(e=>e.event==='ready');
 assert(proof.pendingObservedAt<=proof.releasedAt&&proof.releasedAt<=ready.at,'pending must precede ready');
 const launches=fs.readdirSync(dir+'/launch').filter(n=>n.endsWith('.json')&&!/\.(settings|exit)\.json$/.test(n)).map(n=>JSON.parse(fs.readFileSync(dir+'/launch/'+n))).filter(j=>j.agentId===info.agentId).sort((a,b)=>a.epoch-b.epoch);
 assert.deepEqual(launches.map(j=>j.epoch),[1,2],'exactly two launches including the original');
 assert.equal(fake.filter(e=>e.event==='submit'&&e.text==='/exit').length,0,'restored run must not receive /exit');
 proof.launchEpochs=launches.map(j=>j.epoch);proof.exitSubmits=0;
 fs.writeFileSync(root+'/logs/m5-3h-r1-reset-barrier.json',JSON.stringify(proof,null,2));console.log('fake runtime restored, coordinator restarted, main conversation running');
}finally{if(fs.existsSync(barrier))fs.unlinkSync(barrier);await c.close();}
