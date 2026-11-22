import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DeliveryQueue, parseMessage} from '../../stage/terminal-chat/delivery.mjs';
import {buildPromptText} from '../../stage/terminal-chat/attachments.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';

const zw = '\u200B';
const at = time => ({timestamp: new Date(time).toISOString()});
const user = (content, uuid = 'receipt', fields = {}) => ({
  type: 'user', uuid, sessionId: 'session', message: {role: 'user', content}, ...fields,
});
const queued = (prompt, kind = 'human') => ({
  type: 'attachment', uuid: 'queued-receipt', sessionId: 'session',
  attachment: {type: 'queued_command', origin: {kind}, prompt},
});
const enqueueRecord = (content, fields = {}) => ({
  type: 'queue-operation', operation: 'enqueue', sessionId: 'session', content, ...fields,
});
const wrapper = (text, id = 'one') => '<pasted_content id="' + id + '">\n' + text + '\n</pasted_content id="' + id + '">';
const command = (name, args, join = '') => [
  '<command-name>' + name + '</command-name>',
  '<command-message>' + name.slice(1) + '</command-message>',
  '<command-args>' + args + '</command-args>',
].join(join);
const systemCommand = (name, args) => ({
  type: 'system', subtype: 'local_command', uuid: 'receipt', sessionId: 'session', content: command(name, args),
});

const legacySample = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/delivery-transcript-legacy-ledgers.json'), 'utf8'));
const escapedTmpdir = JSON.stringify(os.tmpdir()).slice(1, -1);

function fixture(t, {verifyMs = 20} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-transcript-'));
  const transcriptPath = path.join(directory, 'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  let now = 1000;
  let ready = true;
  const writes = [], updates = [], queues = [], errors = [];
  const open = () => {
    const queue = new DeliveryQueue({
      directory, terminalId: 'terminal', runId: 'run', verifyMs,
      now: () => now, pause: async () => {},
      inspect: async () => ({ready, reason: ready ? 'ready' : 'ended', transcriptPath, sessionId: 'session'}),
      write: async (_id, data) => { writes.push(data); }, emit: update => updates.push(update),
      log: (event, data) => { if (event === 'delivery-verify-error') errors.push(data.error); },
    });
    queue.kick = () => {};
    queues.push(queue);
    return queue;
  };
  t.after(async () => {
    for (const queue of queues) await queue.close();
    fs.rmSync(directory, {recursive: true, force: true});
  });
  let queue = open();
  const legacy = /^(?:0[3-7]|1[12])\b/.test(t.name);
  const enqueue = (raw, id = 'send', attachmentPaths = [], owner = queue) => {
    const entry = owner.enqueue({prompt: [{type: 'text', text: raw}], messageId: id, attachmentPaths})[0];
    if (legacy && owner === queue) {
      const ledger = JSON.parse(fs.readFileSync(queue.file, 'utf8'));
      const saved = ledger.entries.at(-1);
      saved.body = buildPromptText(parseMessage(raw).body, attachmentPaths);
      delete saved.textVersion;
      delete saved.echoMissing;
      fs.writeFileSync(queue.file, JSON.stringify(ledger));
      const key = JSON.stringify([raw, attachmentPaths]).replaceAll(escapedTmpdir, legacySample.placeholder);
      assert.ok(Object.hasOwn(legacySample.ledgers, key), 'legacy sample has no ledger for ' + key);
      assert.equal(fs.readFileSync(queue.file, 'utf8'), legacySample.ledgers[key].replaceAll(legacySample.placeholder, escapedTmpdir));
    }
    return entry;
  };
  const send = async (...args) => {
    let entry = enqueue(...args);
    if (legacy) {
      await queue.close();
      queue = open();
      entry = queue.state.entries.at(-1);
    }
    await queue.step();
    assert.equal(entry.state, 'verifying', 'fixture writes before adding a receipt');
    return entry;
  };
  const append = (...rows) => fs.appendFileSync(transcriptPath, rows.map(row => JSON.stringify(row) + '\n').join(''));
  const appendTimed = (...rows) => append(...rows.map(row => row === null ? row : {...at(now), ...row}));
  return {
    get queue() { return queue; }, directory, transcriptPath, writes, updates, errors, open, enqueue, send, append, appendTimed,
    advance: ms => { now += ms; }, end: () => { ready = false; },
  };
}

function matched(h, entry, uuid = 'receipt') {
  assert.equal(entry.state, 'delivered');
  assert.equal(entry.recordId, uuid);
  assert.equal(h.queue.state.recordMap[uuid], entry.id);
}
async function reachDeadline(h, entry) {
  assert.equal(entry.state, 'verifying');
  assert.equal(entry.recordId, undefined);
  h.advance(entry.verifyDeadline - h.queue.now() + 1);
  await h.queue.step();
}
async function verify(t, body, records, uuid, options = {}) {
  const h = fixture(t);
  const entry = await h.send(body, 'send', options.paths);
  if (options.storedBody !== undefined) entry.body = options.storedBody;
  h.appendTimed(...records);
  await h.queue.step();
  if (!uuid || options.waitForWeak) await reachDeadline(h, entry);
  if (uuid) matched(h, entry, uuid);
  else {
    assert.equal(entry.state, 'unverified');
    assert.equal(entry.recordId, undefined);
    assert.deepEqual(Object.keys(h.queue.state.recordMap), []);
  }
  return {h, entry};
}

test('01 missing U+200B in three sanitized incident shapes preserves submitted and displayed text', async t => {
  for (const [count, raw, seen] of [
    [2, '段落 a' + zw + 'b' + zw + 'c', '段落 abc'],
    [1, 'single ' + zw + 'marker', 'single marker'],
    [3, 'start ' + zw + 'one\n' + zw + 'two' + zw, 'start one\ntwo'],
  ]) await t.test('01 preserves a sample with ' + count + ' U+200B', async sample => {
    const h = fixture(sample);
    const entry = await h.send(raw);
    h.appendTimed(user(seen));
    await h.queue.step();
    assert.deepEqual(h.writes, ['\x1b[200~' + raw + '\x1b[201~', '\r']);
    const ledger = JSON.parse(fs.readFileSync(h.queue.file, 'utf8'));
    assert.equal(ledger.entries[0].body, raw);
    assert.equal(ledger.entries[0].display, raw);
    assert.deepEqual(Object.keys(ledger.recordMap), []);
    await reachDeadline(h, entry);
    matched(h, entry);
    assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(h.queue.file, 'utf8')).recordMap), ['receipt']);
    h.queue.replay();
    assert.equal(h.updates.findLast(update => update.sessionUpdate === 'user_message_chunk').content.text, raw);
  });
});

test('02 accepts raw equality with and without U+200B and prefers a literal receipt over a decoded one', async t => {
  for (const raw of ['a' + zw + 'b', 'plain text']) {
    await verify(t, raw, [user('\n\n' + wrapper(raw) + '\n', 'wrapped'), user(raw)], 'receipt');
  }
});

test('03 added, moved or partly removed U+200B cannot confirm a send', async t => {
  for (const [expect, seen] of [['ab', 'a' + zw + 'b'], ['a' + zw + 'bc', 'ab' + zw + 'c'], ['a' + zw + 'b' + zw + 'c', 'a' + zw + 'bc']]) {
    await verify(t, expect, [user(seen)]);
  }
});

test('04 removing U+200B cannot leave only whitespace or a tool result', async t => {
  await verify(t, zw, [user(''), user([{type: 'tool_result', content: ''}], 'tool')]);
  await verify(t, ' \t' + zw, [user(' \t')]);
  await verify(t, 'a' + zw + 'b', [user([{type: 'tool_result', content: 'ab'}])]);
});

test('05 keeps every other format character, separator, variation selector and emoji ZWJ', async t => {
  for (const n of [0x200c, 0x200d, 0x200e, 0x200f, 0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0xfeff, 0x2028, 0x2029, 0xfe0f]) {
    const raw = 'a' + String.fromCodePoint(n) + 'b';
    await verify(t, raw, [user('ab')]);
    await verify(t, raw, [user(raw)], 'receipt');
  }
  await verify(t, '👩‍💻', [user('👩💻')]);
  await verify(t, '👩‍💻', [user('👩‍💻')], 'receipt');
});

test('06 composition, full-width letters and NBSP compare literally', async t => {
  for (const [expect, seen] of [['e\u0301', 'é'], ['Ａ', 'A'], ['a\u00a0b', 'a b']]) {
    await verify(t, expect, [user(seen)]);
  }
});

test('07 verifier preserves line endings and spaces while enqueue retains its existing sanitation', async t => {
  for (const [expect, seen] of [['a\r\nb', 'a\nb'], ['a\rb', 'a\nb'], ['a\tb', 'a b'], ['a \nb', 'a\nb'], [' a ', 'a']]) {
    await verify(t, expect, [user(seen)], undefined, {storedBody: expect});
  }
  const {h, entry} = await verify(t, 'a\r\nb\rc\td', [user('a\nb\nc\td')], 'receipt');
  assert.equal(entry.display, 'a\r\nb\rc\td');
  assert.equal(entry.body, 'a\nb\nc\td');
  assert.deepEqual(h.writes, ['\x1b[200~a\nb\nc\td\x1b[201~', '\r']);
});

test('08 UUID-less enqueue only extends verification, then a human queued_command can deliver', async t => {
  for (const first of ['a' + zw + 'b', 'ab']) {
    const h = fixture(t);
    const entry = await h.send('a' + zw + 'b');
    h.appendTimed(enqueueRecord(first), queued('ab', 'agent'));
    if (first.includes(zw)) await h.queue.step();
    else assert.equal(h.queue.displayRecord(enqueueRecord(first)), undefined);
    assert.equal(entry.state, 'verifying');
    assert.equal(entry.verifyDeadline, 1000 + 1800000);
    assert.equal(entry.claudeQueuedAt, 1000);
    assert.deepEqual(Object.keys(h.queue.state.recordMap), []);
    h.advance(5000);
    h.appendTimed(queued('ab'));
    await h.queue.step();
    await reachDeadline(h, entry);
    matched(h, entry, 'queued-receipt');
  }
});

test('09 user strings and LF text blocks and both full wrappers are decoded for each transcript form', async t => {
  const text = 'a \n b\n';
  await verify(t, text, [user(text)], 'receipt');
  await verify(t, text, [user([{type: 'text', text: 'a '}, {type: 'text', text: ' b'}, {type: 'text', text: ''}])], 'receipt');
  for (const format of [wrapper, raw => '\n\n' + wrapper(raw) + '\n']) {
    await verify(t, text, [user(format(text)), user(text)], 'receipt');
    await verify(t, text, [user(format(text))], 'receipt', {waitForWeak: true});
    const h = fixture(t);
    const entry = await h.send('a' + zw + ' \n b\n');
    h.appendTimed(enqueueRecord(format(text)));
    await h.queue.step();
    assert.equal(entry.claudeQueuedAt, 1000);
    h.appendTimed(queued(format(text)));
    assert.equal(h.queue.displayRecord(queued(format(text))), undefined);
    await reachDeadline(h, entry);
    matched(h, entry, 'queued-receipt');
    assert.deepEqual(Object.keys(h.queue.state.recordMap), ['queued-receipt']);
  }
  await verify(t, 'a' + zw + 'b', [user(wrapper('ab')), user('ab')], 'receipt', {waitForWeak: true});
});

test('10 literal tags still match exactly, malformed, nested and partial wrappers stay literal', async t => {
  await verify(t, wrapper('inside'), [user(wrapper('inside'))], 'receipt');
  for (const [body, record] of [
    ['inside', wrapper('inside').replace('</pasted_content id="one">', '</pasted_content id="two">')],
    ['inside', wrapper('inside', '')],
    ['inside', wrapper('inside', 'quote"')],
    ['inside', wrapper('inside', 'break\n')],
    ['inside', 'prefix\n' + wrapper('inside')],
    ['inside', wrapper('inside') + '\n'],
    ['inside', wrapper('inside') + '\u2028'],
    ['inside', wrapper('inside') + '\nsuffix'],
    ['inside', '\n' + wrapper('inside')],
    [wrapper('inside', 'different'), '\n\n' + wrapper(wrapper('inside', 'different')) + '\n'],
    [wrapper('inside') + '\n' + wrapper('inside', 'different'), '\n\n' + wrapper(wrapper('inside') + '\n' + wrapper('inside', 'different')) + '\n'],
  ]) await verify(t, body, [user(record)]);
});

test('11 slash commands require exact command and argument text and trusted transcript provenance', async t => {
  await verify(t, '/compact', [systemCommand('/compact', '')], 'receipt');
  await verify(t, '/compact keep notes', [systemCommand('/compact', 'keep notes')], 'receipt');
  for (const [body, row] of [
    ['/com' + zw + 'pact', systemCommand('/compact', '')],
    ['/compact keep' + zw + ' notes', systemCommand('/compact', 'keep notes')],
    ['/compact keep' + zw + ' notes', user('/compact keep notes')],
    [zw + '/compact', user('/compact')],
    ['/compact ' + path.join(os.tmpdir(), 'a' + zw + 'b'), systemCommand('/compact', path.join(os.tmpdir(), 'ab'))],
    ['/compact', user(command('/compact', '', '\n            '))],
    ['/compact keep notes', user(command('/compact', 'keep notes', '\n            '))],
    ['/compact', {type: 'system', subtype: 'compact_boundary', uuid: 'receipt', sessionId: 'session', compactMetadata: {trigger: 'manual'}}],
  ]) await verify(t, body, [row]);
});

test('12 only the caption may lose U+200B while the complete generated path suffix stays exact', async t => {
  const [a, b] = [path.join(os.tmpdir(), 'a' + zw + 'b.png'), path.join(os.tmpdir(), 'second.png')];
  const payload = (caption, files) => caption + '\n' + files.map(file => '（附图：' + file + '）').join('\n');
  await verify(t, 'cap' + zw + 'tion', [user(payload('caption', [a, b]))], 'receipt', {paths: [a, b], waitForWeak: true});
  for (const paths of [[a.replace(zw, ''), b], [b, a], [a, b + '.different']]) {
    await verify(t, 'caption', [user(payload('caption', paths))], undefined, {paths: [a, b]});
  }
  await verify(t, zw, [user(payload('', [a, b]))], undefined, {paths: [a, b]});
});

test('13 prefers exact UUIDs, rejects ambiguous UUIDs and overlapping sends, and respects disjoint windows', async t => {
  const body = 'a' + zw + 'bc';
  await verify(t, body, [user('abc', 'loose'), user(body)], 'receipt');
  await verify(t, body, [user('abc'), user('abc', 'ambiguous')]);
  await verify(t, body, [user('abc', 'loose'), user(wrapper(body))]);
  for (const [otherText, expected] of [['ab' + zw + 'c', null], ['abc', 'second']]) {
    const h = fixture(t);
    const first = await h.send(body, 'first');
    const second = h.enqueue(otherText, 'second');
    Object.assign(second, {
      state: 'verifying', startOffset: first.startOffset, sessionId: first.sessionId,
      transcriptPath: h.transcriptPath, transcriptIdentity: first.transcriptIdentity,
      attemptAt: first.attemptAt, verifyDeadline: first.verifyDeadline, writtenVerifyDeadline: first.verifyDeadline,
    });
    h.appendTimed(enqueueRecord('abc'), user('abc'));
    if (!expected) {
      assert.equal(h.queue.displayRecord(user('abc')), undefined);
      assert.equal(first.claudeQueuedAt, undefined);
      assert.equal(second.claudeQueuedAt, undefined);
      h.advance(21);
      assert.equal(h.queue.displayRecord(user('abc')), undefined);
    } else {
      assert.equal(h.queue.displayRecord(user('abc')), second);
    }
    assert.equal(first.recordId, undefined);
    assert.equal(second.recordId, expected ? 'receipt' : undefined);
  }
  const h = fixture(t);
  const first = await h.send(body, 'first');
  h.appendTimed(user('abc', 'first-receipt'));
  await reachDeadline(h, first);
  matched(h, first, 'first-receipt');
  const second = await h.send('ab' + zw + 'c', 'second');
  h.appendTimed(user('abc', 'second-receipt'));
  await reachDeadline(h, second);
  matched(h, second, 'second-receipt');
});

test('14 requires a complete main-chain, same-session, unclaimed UUID within the send window', async t => {
  const h = fixture(t);
  h.append(user('abc', 'before-write'));
  const entry = await h.send('a' + zw + 'bc', 'first');
  h.queue.state.recordMap.claimed = 'prior';
  h.appendTimed(
    user('abc', 'different-session', {sessionId: 'other'}),
    user('abc', 'sidechain', {isSidechain: true}),
    user('abc', 'claimed'), user('abc', null),
    user('abc', 'summary', {isCompactSummary: true}),
    user('abc', 'meta', {isMeta: true}),
    user('abc', 'nonhuman', {origin: {kind: 'agent'}}),
    user([{type: 'text', text: 'abc'}, {type: 'tool_result', content: 'tool'}], 'mixed-tool-result'),
  );
  fs.appendFileSync(h.transcriptPath, JSON.stringify(user('abc', 'receipt', at(h.queue.now()))));
  await h.queue.step();
  assert.equal(entry.state, 'verifying');
  fs.appendFileSync(h.transcriptPath, '\n');
  await reachDeadline(h, entry);
  matched(h, entry);

  const split = fixture(t);
  fs.appendFileSync(split.transcriptPath, '{"partial":');
  const midline = await split.send('a' + zw + 'bc');
  split.appendTimed(user('abc', 'suffix-of-broken-line'), null,
    user([null, {type: 'text', text: 'abc'}], 'malformed-block'));
  await split.queue.step();
  assert.equal(midline.state, 'verifying');
  split.appendTimed(user('abc'));
  await reachDeadline(split, midline);
  matched(split, midline);

  const next = fixture(t);
  const earlier = await next.send('a' + zw + 'bc', 'old');
  next.advance(21);
  await next.queue.step();
  assert.equal(earlier.state, 'unverified');
  await next.send('another body', 'new');
  next.appendTimed(user('abc'));
  assert.equal(next.queue.displayRecord(user('abc')), undefined);
  assert.equal(earlier.state, 'unverified');

  for (const text of ['<task-notification>abc</task-notification>', '<system-reminder>abc</system-reminder>', '[Request interrupted abc]']) {
    await verify(t, text.replace('abc', 'a' + zw + 'bc'), [user(text)]);
  }
});

test('15 polling, late display and restart use one claim; actual timeout and exit still fail', async t => {
  const h = fixture(t);
  const entry = await h.send('a' + zw + 'b');
  const failures = [];
  const activity = new Activity({
    queue: h.queue, formal: true, fail: (...args) => failures.push(args), result() {}, emit() {},
    now: () => 1000, pollMs: 60000,
  });
  t.after(() => activity.close());
  activity.open('turn', [entry]);
  h.advance(21);
  await h.queue.step();
  activity.checkDelivery();
  assert.equal(entry.state, 'unverified');
  assert.ok(failures.some(args => JSON.stringify(args).includes('DeliveryUnconfirmed')));
  h.append(user('ab', 'receipt', at(entry.verifyDeadline)));
  const late = h.queue.displayRecord(user('ab'));
  assert.equal(late, entry);
  assert.equal(entry.cardSnapshot.rawInput.reconciled, true);
  matched(h, entry);
  assert.equal(h.queue.displayRecord(user('ab')), entry);
  await h.queue.close();

  const reopened = h.open();
  const second = h.enqueue('a' + zw + 'b', 'second', [], reopened);
  await reopened.step();
  h.appendTimed(user('ab'));
  await reopened.step();
  assert.equal(second.state, 'verifying');
  assert.equal(reopened.displayRecord(user('ab')).id, entry.id);
  assert.deepEqual(reopened.state.recordMap, {receipt: entry.id});
  h.end();
  const expired = h.enqueue('a' + zw + 'b', 'expired', [], reopened);
  h.advance(21);
  await reopened.step();
  await reopened.step();
  assert.equal(expired.state, 'expired');
  h.append(user('ab', 'after-exit'));
  assert.equal(reopened.displayRecord(user('ab', 'after-exit')), undefined);
  assert.equal(expired.state, 'expired');
});

test('A1 exact user receipt arrives on the next scan within original deadline', async t => {
  for (const weak of ['AB', wrapper('A' + zw + 'B')]) {
    const h = fixture(t, {verifyMs: 20000});
    const entry = await h.send('A' + zw + 'B', 'first');
    h.append(user(weak, 'other', at(1000)));
    h.advance(1000);
    await h.queue.step();
    assert.equal(entry.state, 'verifying');
    assert.deepEqual(h.queue.state.recordMap, {});
    const exact = user('A' + zw + 'B', 'ours', at(3000));
    h.append(exact);
    h.advance(1000);
    assert.equal(h.queue.displayRecord(exact), entry);
    await h.queue.step();
    matched(h, entry, 'ours');
    assert.deepEqual(h.queue.state.recordMap, {ours: 'first'});
  }
});

test('A2 two distinct lossy enqueue events must not lengthen the deadline', async t => {
  const event = uuid => enqueueRecord('AB', {uuid, ...at(1000)});
  for (const events of [
    [event('event-a'), event('event-b')],
    [event(), event()],
    [event('event-a'), enqueueRecord(wrapper('A' + zw + 'B'), {uuid: 'wrapped-event', ...at(1000)})],
  ]) {
    const h = fixture(t, {verifyMs: 20000});
    const entry = await h.send('A' + zw + 'B', 'first');
    h.append(...events);
    await h.queue.step();
    assert.equal(entry.verifyDeadline, 21000);
    assert.equal(entry.claudeQueuedAt, undefined);
    await reachDeadline(h, entry);
    assert.equal(entry.state, 'unverified');
  }

  const h = fixture(t, {verifyMs: 20000});
  const entry = await h.send('A' + zw + 'B', 'first');
  h.append(event('event-a'), event('event-a'));
  await h.queue.step();
  assert.equal(entry.verifyDeadline, 1801000);
  assert.equal(entry.claudeQueuedAt, 1000);
  await h.queue.close();
  const reopened = h.open();
  const reloaded = reopened.findEntry(entry.id);
  h.append(event('event-b'));
  h.advance(5000);
  await reopened.step();
  assert.equal(reloaded.verifyDeadline, 21000);
  assert.equal(reloaded.claudeQueuedAt, undefined);
  h.advance(15000);
  await reopened.step();
  assert.equal(reloaded.state, 'verifying');
  h.advance(1);
  await reopened.step();
  assert.equal(reloaded.state, 'unverified');
});

test('A3 stale receipt timestamp predates second submit and exactly matches outstanding first send', async t => {
  for (const secondBody of ['A' + zw + 'B', 'AB']) {
    const h = fixture(t, {verifyMs: 20000});
    const first = await h.send('AB', 'first');
    h.append({type: 'progress', sessionId: 'session', uuid: 'activity'});
    h.advance(20001);
    await h.queue.step();
    assert.equal(first.state, 'unverified');
    const second = await h.send(secondBody, 'second');
    assert.ok(second.startOffset > first.startOffset);
    assert.equal(second.attemptAt, 21001);
    h.append(user('AB', 'from-first', at(1200)));
    await h.queue.step();
    await reachDeadline(h, second);
    assert.equal(second.state, 'unverified');
    assert.deepEqual(h.queue.state.recordMap, {});
    const current = user(secondBody, 'from-second', at(second.attemptAt));
    h.append(current);
    assert.equal(h.queue.displayRecord(current), second);
    matched(h, second, 'from-second');
    assert.equal(first.recordId, undefined);
  }
});

test('A4 valid exact receipt survives a subsequent unrelated malformed UUID-less command row', async t => {
  const malformed = {
    type: 'system', subtype: 'local_command', sessionId: 'session', message: {content: [null]},
  };
  const h = fixture(t);
  const entry = await h.send('A' + zw + 'B', 'first');
  h.append(user(entry.body, 'exact'), malformed, {...malformed, uuid: 'malformed-command'});
  await h.queue.step();
  matched(h, entry, 'exact');
  assert.deepEqual(h.errors, []);
  assert.deepEqual(h.queue.state.recordMap, {exact: 'first'});

  const bad = fixture(t);
  const other = await bad.send('42', 'first');
  bad.append(user([{type: 'text', text: 42}], 'malformed-block'));
  await bad.queue.step();
  assert.equal(other.state, 'verifying');
  assert.deepEqual(bad.queue.state.recordMap, {});
  assert.deepEqual(bad.errors, []);
  bad.append(user('42', 'valid'));
  await bad.queue.step();
  matched(bad, other, 'valid');

  const broken = fixture(t);
  const target = await broken.send('before\uFFFDafter', 'first');
  const row = JSON.stringify(user('before|invalid|after', 'invalid-utf8')).split('|invalid|');
  fs.appendFileSync(broken.transcriptPath, Buffer.concat([
    Buffer.from(row[0]), Buffer.from([0xff]), Buffer.from(row[1] + '\n'),
  ]));
  await broken.queue.step();
  assert.equal(target.state, 'verifying');
  assert.deepEqual(broken.errors, []);
  broken.append(user(target.body, 'valid'));
  await broken.queue.step();
  matched(broken, target, 'valid');
});
