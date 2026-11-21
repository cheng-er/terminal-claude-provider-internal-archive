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
  const send = async (body, attachmentPaths = []) => {
    const [entry] = queue.enqueue({prompt: [{type: 'text', text: body}], attachmentPaths});
    await queue.step();
    return entry;
  };
  return {queue, send, writes, samples, logs, transcriptPath, now: () => time, advance: ms => { time += ms; }};
}
const userRow = (content, time, uuid = 'receipt') => ({
  type: 'user', uuid, sessionId: 'session', timestamp: new Date(time).toISOString(), message: {role: 'user', content},
});
const systemCmd = (name, args, time) => ({
  type: 'system', subtype: 'local_command', uuid: 'receipt', sessionId: 'session', timestamp: new Date(time).toISOString(),
  content: `<command-name>${name}</command-name><command-message>${name.slice(1)}</command-message><command-args>${args}</command-args>`,
});
async function verifyV2(t, body, records, expectedState, attachmentPaths = []) {
  const h = fixture(t);
  const entry = await h.send(body, attachmentPaths);
  assert.equal(entry.textVersion, 2);
  assert.equal(entry.state, 'verifying');
  fs.appendFileSync(h.transcriptPath, records.map(r => JSON.stringify(r(entry.attemptAt)) + '\n').join(''));
  await h.queue.step();
  if (entry.state === 'verifying') {
    h.advance(entry.verifyDeadline - h.now() + 1);
    await h.queue.step();
  }
  assert.equal(entry.state, expectedState);
  assert.equal(entry.recordId, expectedState === 'delivered' ? 'receipt' : undefined);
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
test('DU2-10 v2 receipt normalizes added, moved or partly removed U+200B', async t => {
  const zw = '\u200B';
  for (const [body, seen] of [['ab', 'a' + zw + 'b'], ['a' + zw + 'bc', 'ab' + zw + 'c'], ['a' + zw + 'b' + zw + 'c', 'a' + zw + 'bc']]) {
    await verifyV2(t, body, [at => userRow(seen, at)], 'delivered');
  }
});
test('DU2-11 v2 receipt rejects invisible-only normalized empty text and tool_result', async t => {
  const zw = '\u200B';
  await verifyV2(t, zw, [at => userRow('', at), at => userRow([{type: 'tool_result', content: ''}], at, 'tool')], 'unverified');
  await verifyV2(t, ' \t' + zw, [at => userRow(' \t', at)], 'unverified');
  await verifyV2(t, 'a' + zw + 'b', [at => userRow([{type: 'tool_result', content: 'ab'}], at)], 'unverified');
});
test('DU2-12 v2 receipt delivers format chars, separators, VS16 and emoji ZWJ', async t => {
  for (const n of [0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0xfeff, 0x2028, 0x2029, 0xfe0f]) {
    const raw = 'a' + String.fromCodePoint(n) + 'b';
    await verifyV2(t, raw, [at => userRow('ab', at)], 'delivered');
    await verifyV2(t, raw, [at => userRow(raw, at)], 'delivered');
  }
  await verifyV2(t, '👩‍💻', [at => userRow('👩💻', at)], 'delivered');
  await verifyV2(t, '👩‍💻', [at => userRow('👩‍💻', at)], 'delivered');
});
test('DU2-13 v2 receipt accepts NFC but rejects full-width folding and NBSP', async t => {
  await verifyV2(t, 'e\u0301', [at => userRow('é', at)], 'delivered');
  await verifyV2(t, 'Ａ', [at => userRow('A', at)], 'unverified');
  await verifyV2(t, 'a\u00a0b', [at => userRow('a b', at)], 'unverified');
});
test('DU2-14 v2 receipt preserves cleanPromptBody newlines and distinguishes tabs/spaces', async t => {
  for (const [body, seen] of [['a\r\nb', 'a\nb'], ['a\rb', 'a\nb'], ['a\r\nb\rc\td', 'a\nb\nc\td']]) {
    await verifyV2(t, body, [at => userRow(seen, at)], 'delivered');
  }
  for (const [body, seen] of [['a\tb', 'a b'], ['a \nb', 'a\nb'], [' a ', 'a']]) {
    await verifyV2(t, body, [at => userRow(seen, at)], 'unverified');
  }
});
test('DU2-15 v2 slash commands require exact text and trusted provenance even with leading invisible chars', async t => {
  const zw = '\u200B';
  await verifyV2(t, '/compact', [at => systemCmd('/compact', '', at)], 'delivered');
  await verifyV2(t, '/compact keep notes', [at => systemCmd('/compact', 'keep notes', at)], 'delivered');
  for (const [body, makeRow] of [
    ['/com' + zw + 'pact', at => systemCmd('/compact', '', at)],
    ['/compact keep' + zw + ' notes', at => systemCmd('/compact', 'keep notes', at)],
    ['/compact keep' + zw + ' notes', at => userRow('/compact keep notes', at)],
    [zw + '/compact', at => userRow('/compact', at)],
    ['/compact ' + path.join(os.tmpdir(), 'a' + zw + 'b'), at => systemCmd('/compact', path.join(os.tmpdir(), 'ab'), at)],
    ['/compact', at => userRow('<command-name>/compact</command-name>\n            <command-message>compact</command-message>\n            <command-args></command-args>', at)],
    ['/compact', at => ({type: 'system', subtype: 'compact_boundary', uuid: 'receipt', sessionId: 'session', timestamp: new Date(at).toISOString(), compactMetadata: {trigger: 'manual'}})],
  ]) await verifyV2(t, body, [makeRow], 'unverified');
});
test('DU2-16 v2 attachment caption allows normalized text when non-empty and keeps path suffix exact', async t => {
  const zw = '\u200B';
  const [a, b] = [path.join(os.tmpdir(), 'a' + zw + 'b.png'), path.join(os.tmpdir(), 'second.png')];
  const payload = (caption, files) => caption + '\n' + files.map(file => '（附图：' + file + '）').join('\n');
  await verifyV2(t, 'cap' + zw + 'tion', [at => userRow(payload('caption', [a, b]), at)], 'delivered', [a, b]);
  for (const paths of [[a.replace(zw, ''), b], [b, a], [a, b + '.different']]) {
    await verifyV2(t, 'caption', [at => userRow(payload('caption', paths), at)], 'unverified', [a, b]);
  }
  await verifyV2(t, zw, [at => userRow(payload('', [a, b]), at)], 'unverified', [a, b]);
});
