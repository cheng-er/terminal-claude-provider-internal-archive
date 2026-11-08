import test from 'node:test';import {readinessCase} from './m5-6-rw4-readiness-harness.mjs';
for(const tail of ['tool','cancelled','unverified','ended'])for(const thought of [false,true])test(`M5-6 R19 ${tail} tail thought=${thought} waits for current snapshot without duplicate replay`,t=>readinessCase(t,`
 const tail=${JSON.stringify(tail)},thought=${thought};
 const tool={sessionUpdate:'tool_call_update',toolCallId:tail==='tool'?'tool-last':'delivery-last',status:['unverified','ended'].includes(tail)?'failed':'completed',...(tail==='ended'?{rawOutput:{message:'Claude 已退出'}}:{})};
 const replay=[chunk('user','question','user_message_chunk'),...(thought?[chunk('thought','b','agent_thought_chunk'),chunk('beta','beta','agent_thought_chunk')]:[]),chunk('answer','answer-r19'),tool];
 const old=replay.map(u=>env(u,true));
 // Paseo timeline-projection.js:92: same tool position, newest timestamp.
 const fresh=[...old.map(e=>e.item.type==='tool_call'?{...e,timestamp:new Date(now+1000).toISOString()}:e),...replay.filter(u=>!u.toolCallId).map(u=>env(u))];snapshots([old,fresh]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);
 assert.deepEqual(out.slice(replay.length),[],'no repairs or incomplete notice');assert.equal(out.filter(u=>u.content?.text==='answer-r19').length,1,'body emitted exactly once');assert(fetches()>=2,'old tail cannot confirm freshness');assert(logs.some(x=>x[0]==='ready-snapshot-stale'));assert(logs.some(x=>x[0]==='ready-confirmed'));assert.equal(logs.find(x=>x[0]==='ready-reconciled')[1].missing,0);
`));
