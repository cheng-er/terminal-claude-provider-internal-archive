import test from 'node:test';import {readinessCase} from './m5-6-rw4-readiness-harness.mjs';
test('M5-6 R20 restore trigger identity is not the replayed historical user identity',t=>readinessCase(t,`
 const replay=[chunk('provider-initial','initialize M5-5b','user_message_chunk'),chunk('answer','answer-r20')];
 const submitted=env(chunk('rw2-restore-runtime','RW2_RESTORE_RUNTIME','user_message_chunk'),true);submitted.item.clientMessageId='rw2-restore-runtime';snapshots([[submitted,env(replay[1])]]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);assert.notEqual(submitted.item.clientMessageId,replay[0].messageId);assert.deepEqual(out.slice(replay.length),[replay[0]]);assert(logs.some(x=>x[0]==='ready-confirmed'));
`));
test('M5-6 R20 equal text without matching provider and client IDs cannot establish identity',t=>readinessCase(t,`
 const replay=[chunk('provider-trigger','restore-runtime','user_message_chunk'),chunk('answer','answer-r20')];const old=env(replay[0],true);old.item.messageId='client-trigger';old.item.clientMessageId='client-trigger';snapshots([[old,env(replay[1])]]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);assert.deepEqual(out.slice(replay.length),[replay[0]]);assert(logs.some(x=>x[0]==='ready-confirmed'));
`));
test('M5-6 R20 submitted user never substitutes for fresh tool watermark',t=>readinessCase(t,`
 const replay=[chunk('trigger','restore-runtime','user_message_chunk'),chunk('answer','answer-r20'),{sessionUpdate:'tool_call_update',toolCallId:'delivery-trigger',status:'completed'}];const old=replay.map(u=>env(u,true));old[0].item.clientMessageId='trigger';snapshots([old]);
 for(const u of replay)b.push(u);b.arm();await b.open(true);assert(fetches()>=2);assert(!logs.some(x=>x[0]==='ready-confirmed'));assert(!logs.some(x=>x[0]==='ready-reconciled'));assert.equal(out.filter(u=>u.params?.message===incompleteNotice).length,1);assert.equal(out.filter(u=>u.content?.text==='answer-r20').length,1);
`));
