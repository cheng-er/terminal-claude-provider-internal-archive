import test from 'node:test';import {readinessCase} from './m5-6-rw4-readiness-harness.mjs';
test('M5-6 R20 submitted client ID avoids replay repair after fresh tail',t=>readinessCase(t,`
 const replay=[chunk('trigger','restore-runtime','user_message_chunk'),chunk('thought','think','agent_thought_chunk'),chunk('answer','answer-r20'),{sessionUpdate:'tool_call_update',toolCallId:'delivery-trigger',status:'completed'}];
 const old=replay.map(u=>env(u,true));old[0].item.clientMessageId='trigger';
 const fresh=[...old.map(e=>e.item.type==='tool_call'?{...e,timestamp:new Date(now+1000).toISOString()}:e),...replay.filter(u=>u.sessionUpdate!=='user_message_chunk'&&!u.toolCallId).map(u=>env(u))];snapshots([old,fresh]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);assert.deepEqual(out.slice(replay.length),[]);assert(fetches()>=2);assert.equal(logs.find(x=>x[0]==='ready-reconciled')[1].missing,0);assert.equal(out.filter(u=>u.messageId==='trigger').length,1);assert(logs.some(x=>x[0]==='ready-confirmed'));
`));
test('M5-6 R20 old users without matching client identity still repair once',t=>readinessCase(t,`
 const replay=[chunk('trigger','restore-runtime','user_message_chunk'),chunk('answer','answer-r20')];const old=env(replay[0],true);old.item.clientMessageId='different-client';snapshots([[old,env(replay[1])]]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);assert.deepEqual(out.slice(replay.length),[replay[0]]);assert(logs.some(x=>x[0]==='ready-confirmed'));
`));
test('M5-6 R20 submitted user never substitutes for fresh tool watermark',t=>readinessCase(t,`
 const replay=[chunk('trigger','restore-runtime','user_message_chunk'),chunk('answer','answer-r20'),{sessionUpdate:'tool_call_update',toolCallId:'delivery-trigger',status:'completed'}];const old=replay.map(u=>env(u,true));old[0].item.clientMessageId='trigger';snapshots([old]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);assert(fetches()>=2);assert(!logs.some(x=>x[0]==='ready-confirmed'));assert(!logs.some(x=>x[0]==='ready-reconciled'));assert.equal(out.filter(u=>u.content?.text===incompleteNotice).length,1);assert.equal(out.filter(u=>u.content?.text==='answer-r20').length,1);
`));
