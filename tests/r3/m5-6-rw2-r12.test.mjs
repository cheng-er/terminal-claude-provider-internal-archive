import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {spawnSync} from 'node:child_process';
// Shape from logs/m5-6-evidence-resume-timeline.json: messages/reasoning append,
// tools update in place, envelopes carry daemon timestamps and sequence ranges.
function check(t,scenario){
 const dir=fs.mkdtempSync(path.join(process.env.TEMP,'m5-6-rw2-r12-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(dir+'/package.json','{"type":"module"}');fs.writeFileSync(dir+'/index.js',`export const createPaseoApi=()=>({agents:{subscribe(){},list:async()=>[]},dispose:async()=>{}});`);
 fs.writeFileSync(dir+'/daemon-client.js',`import fs from 'node:fs';export class DaemonClient{async connect(){}async close(){}getLastServerInfoMessage(){return {version:'0.18.2',serverId:'fixture',permissions:['daemon.read'],protocolVersion:1};}async getDaemonStatus(){return {serverId:'fixture'};}async fetchAgentTimeline(){return {entries:JSON.parse(fs.readFileSync(new URL('./timeline.json',import.meta.url))),hasOlder:false,hasNewer:false};}}`);
 const worker=`import assert from 'node:assert/strict';import fs from 'node:fs';import {pathToFileURL} from 'node:url';
 const {ReadinessBarrier,incompleteNotice}=await import(pathToFileURL(process.env.M5_SUT+'/readiness.mjs'));
 const scenario=${JSON.stringify(scenario)},out=[],logs=[],b=new ReadinessBarrier({agentId:'a',url:'ws://127.0.0.1:6960/ws',emit:u=>out.push(u),log:(...x)=>logs.push(x),timeoutMs:500,reconcileDelayMs:1});await b.prepare();
 const chunk=(messageId,text,sessionUpdate='agent_message_chunk')=>({sessionUpdate,messageId,content:{type:'text',text}}),replay=[chunk('u','question','user_message_chunk'),chunk('short','b','agent_thought_chunk'),{sessionUpdate:'tool_call',toolCallId:'tool',status:'completed'},chunk('thought','beta','agent_thought_chunk'),chunk('answer','answer')];
 const item=u=>u.toolCallId?{type:'tool_call',callId:u.toolCallId,status:'completed'}:{type:u.sessionUpdate==='agent_thought_chunk'?'reasoning':u.sessionUpdate==='user_message_chunk'?'user_message':'assistant_message',...(u.sessionUpdate==='agent_thought_chunk'?{}:{messageId:u.messageId}),text:u.content.text};
 let seq=0;const env=(u,old)=>({provider:'terminal-claude',item:item(u),timestamp:new Date(Date.now()+(old?-3600000:1000)).toISOString(),seqStart:++seq,seqEnd:seq,sourceSeqRanges:[],collapsed:false});
 const copies=scenario==='refresh'?0:scenario==='many'?5:1,entries=[];for(let i=0;i<copies;i++)entries.push(...replay.filter(u=>!u.toolCallId||i===0).map(u=>env(u,true)));
 // Paseo timeline-projection.js:92 keeps a tool's position but takes the new
 // entry timestamp. Unchanged old message/thought copies keep old timestamps.
 const current=replay.filter(u=>!(scenario==='lost-thought'&&u.messageId==='short')&&!(scenario==='lost-message'&&u.messageId==='u')&&!(scenario==='stale'&&u.messageId==='answer'));
 for(const u of current){const next=env(u,false),at=entries.findIndex(e=>u.toolCallId&&e.item.callId===u.toolCallId);if(at<0)entries.push(next);else entries[at]={...entries[at],item:next.item,timestamp:next.timestamp,seqEnd:next.seqEnd};}fs.writeFileSync(new URL('./timeline.json',import.meta.url),JSON.stringify(entries));
 for(const u of replay)b.push(u);b.arm();await b.open(true);await b.open(true);
 const repairs=out.slice(replay.length),expected=scenario==='lost-thought'?[replay[1]]:scenario==='lost-message'?[replay[0]]:[];
 if(scenario==='stale'){assert(logs.some(x=>x[0]==='ready-timeout'));assert(logs.some(x=>x[0]==='ready-snapshot-stale'));assert(!logs.some(x=>x[0]==='ready-reconcile-error'&&!String(x[1]?.error).includes('快照')));assert.equal(repairs.filter(u=>u.params?.message===incompleteNotice).length,1);}
 else{assert(logs.some(x=>x[0]==='ready-confirmed'),JSON.stringify(logs));assert.deepEqual(repairs,expected);assert(!out.some(u=>u.params?.message===incompleteNotice));}
 await b.close();console.log(JSON.stringify({scenario,copies,repairs,logs}));`;
 fs.writeFileSync(dir+'/worker.mjs',worker);const r=spawnSync(process.execPath,[dir+'/worker.mjs'],{env:{...process.env,TERMINAL_CHAT_SDK_DIST:dir},encoding:'utf8',windowsHide:true});console.log(r.stdout);assert.equal(r.status,0,r.stderr);
}
test('M5-6 R12 one persisted copy plus load replay confirms without repair',t=>check(t,'one'));
test('M5-6 R12 many persisted copies with tools updated in place confirm without repair',t=>check(t,'many'));
test('M5-6 R12 current load missing short thought repairs once despite old copies and beta',t=>check(t,'lost-thought'));
test('M5-6 R12 current load missing user repairs once despite old matching IDs',t=>check(t,'lost-message'));
test('M5-6 R12 old tail cannot acknowledge freshness of current load',t=>check(t,'stale'));
test('M5-6 R12 manual refresh single timeline preserves no-repair behavior',t=>check(t,'refresh'));
