import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';

const paste = body => '\x1b[200~' + body + '\x1b[201~';
function fixture(t, {frame, lifecycle = false, ready = true} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'du2-'));
  const transcriptPath = path.join(directory, 'receipt.jsonl');
  fs.writeFileSync(transcriptPath, '');
  let time = 0;
  const samples = [], writes = [], logs = [];
  const queue = new DeliveryQueue({
    directory, runId: 'run', terminalId: 'terminal', lifecycle, now: () => time,
    pause: async ms => { time += ms; },
    inspect: async () => ({ready, reason: ready ? 'ready' : 'draft', sessionId: 'session', transcriptPath}),
    echo: frame && (() => {
      samples.push({time, state: queue.state.entries[0].state});
      return {lines: frame(time)};
    }),
    write: async (id, data) => writes.push({id, data, time}),
    log: (event, data) => logs.push({event, data}), emit() {},
  });
  queue.kick = () => {};
  t.after(async () => { await queue.close(); fs.rmSync(directory, {recursive: true, force: true}); });
  const send = async body => {
    const [entry] = queue.enqueue({prompt: [{type: 'text', text: body}]});
    await queue.step();
    return entry;
  };
  return {queue, send, writes, samples, logs, transcriptPath, advance: ms => { time += ms; }};
}

test('DU2-01 stale placeholder reaches deadline and records missing echo', async t => {
  const h = fixture(t, {frame: () => ['❯ [Pasted text #1]', '❯ ']});
  const e = await h.send('message');
  assert.equal(h.writes.at(-1).time, 5000);
  assert.equal(e.echoMissing, true);
  assert.deepEqual(h.logs.filter(x => x.event === 'delivery-echo-missing').map(x => x.data.id), [e.id]);
});
test('DU2-02 consecutive identical folded frames after lag', async t => {
  const h = fixture(t, {frame: ms => ms < 600 ? ['❯ '] :
    [ms === 600 ? '❯ [Pasted text #1]' : '❯ [Pasted text #12 +3 lines]']});
  await h.send('a\nb');
  assert.deepEqual(h.samples.map(x => x.time), [100,200,300,400,500,600,700,800]);
  assert.equal(h.writes.at(-1).time, 800);
});
test('DU2-03 Chinese and Japanese needle appears on the second frame', async t => {
  const body = '中文回显と日本語の確認';
  const h = fixture(t, {frame: ms => ms === 100 ? ['❯ '] : ['❯ 中文回显', 'と日本語の確認']});
  const e = await h.send(body);
  assert.ok(h.samples.length >= 2);
  assert.ok(h.samples.every(x => x.state === 'writing'));
  assert.equal(e.echoMissing, false);
  assert.equal(h.writes.at(-1).time, 600);
});
test('DU2-04 thrown capture stays bounded', async t => {
  const h = fixture(t, {frame() { throw Error('capture unavailable'); }});
  const e = await h.send('message');
  assert.equal(h.writes.at(-1).time, 5000);
  assert.equal(e.state, 'verifying');
  assert.ok(h.logs.some(x => x.event === 'delivery-echo-missing'));
});
test('DU2-05 paste and submit exactly once on missing echo', async t => {
  const h = fixture(t, {frame: () => []});
  await h.send('text');
  await h.queue.step();
  assert.deepEqual(h.writes.map(w => w.data), [paste('text'), '\r']);
});
test('DU2-06 clean before protecting leading bang', async t => {
  const h = fixture(t);
  await h.send('\uFEFF!ls');
  assert.equal(h.writes[0].data, paste(' !ls'));
});
test('DU2-07 slash stays literal and lifecycle skips echo', async t => {
  const slash = fixture(t, {frame: () => ['❯ /clear']});
  await slash.send('/clear');
  assert.equal(slash.writes[0].data, paste('/clear'));
  assert.ok(slash.samples.length > 0);
  const exit = fixture(t, {frame: () => [], lifecycle: true});
  await exit.send('/exit');
  assert.deepEqual(exit.samples, []);
  assert.equal(exit.writes[0].data, paste('/exit'));
  assert.equal(exit.writes.at(-1).time, 501);
});
test('DU2-08 new entry accepts normalized transcript at window closure', async t => {
  const h = fixture(t);
  const e = await h.send('cafe\u0301\t確認 ');
  assert.equal(e.textVersion, 2);
  fs.appendFileSync(h.transcriptPath, JSON.stringify({type: 'user', sessionId: 'session', uuid: 'receipt',
    timestamp: new Date(1000).toISOString(), message: {role: 'user', content: 'café    確認'}}) + '\n');
  h.advance(20001);
  await h.queue.step();
  assert.equal(e.recordId, 'receipt');
  assert.equal(e.state, 'delivered');
});
test('DU2-09 draft reason', async t => {
  const h = fixture(t, {ready: false});
  const e = await h.send('later');
  assert.equal(e.reason, '输入框里有内容');
});
