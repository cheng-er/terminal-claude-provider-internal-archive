import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {Streaming} from '../../stage/terminal-chat/streaming.mjs';
import {hostReplyPacket, incompleteNotice, missingReplay, readTimeline, ReadinessBarrier} from '../../stage/terminal-chat/readiness.mjs';
import {TranscriptExtras} from '../../stage/terminal-chat/transcript-extras.mjs';

const boundary = Date.UTC(2026, 0, 2);
function history() {
  return Array.from({length: 11000}, (_, seq) => ({
    seqStart: seq, seqEnd: seq, sourceSeqRanges: [{startSeq: seq, endSeq: seq}], collapsed: [],
    timestamp: new Date(boundary + seq - 10000).toISOString(),
    item: {type: 'assistant_message', messageId: String(seq), text: 'text'}
  }));
}
async function readPages(rows, qualify = true) {
  let calls = 0;
  const result = await readTimeline(async ({limit, cursor, direction}) => {
    calls++;
    assert.equal(direction, cursor ? 'before' : undefined);
    const end = cursor ? rows.findIndex(row => row.seqStart === cursor.seq) : rows.length;
    const entries = rows.slice(Math.max(0, end - limit), end);
    return {
      entries, epoch: 'one', hasOlder: entries[0] !== rows[0],
      window: qualify ? {maxSeq: 10999} : undefined,
      startCursor: {epoch: 'one', seq: entries[0].seqStart}
    };
  }, boundary);
  return {calls, result};
}
test('an unbroken tail plus one old page yields the full-scan result', async () => {
  const rows = history();
  const fast = await readPages(rows), full = await readPages(rows, false);
  assert.equal(fast.calls, 2);
  assert.equal(full.calls, 11);
  assert.equal(fast.result.length, 1000);
  assert.deepEqual(fast.result, full.result);
});
test('a source-sequence hole reveals an unseen old-position tool with a new timestamp', async () => {
  const rows = history(), [latest] = rows.splice(10201, 1);
  Object.assign(rows[0], {item: {type: 'tool_call', callId: 'merged'}, seqEnd: latest.seqEnd,
    sourceSeqRanges: [...rows[0].sourceSeqRanges, ...latest.sourceSeqRanges],
    timestamp: latest.timestamp, collapsed: ['tool_lifecycle']});
  const observed = await readPages(rows);
  assert.equal(observed.calls, 11);
  assert.deepEqual(observed.result, rows.filter(r => Date.parse(r.timestamp) >= boundary).map(r => r.item));
});
for (const kind of ['assistant_merge', 'reasoning_merge', 'tool_lifecycle', 'unmerged tool below boundary']) {
  test(kind + ' preserves a provable two-page boundary', async () => {
    const rows = history();
    if (kind === 'unmerged tool below boundary') {
      rows[9500].item = {type: 'tool_call', callId: 'old', status: 'running'};
    } else {
      const anchor = rows[10500], interleaved = kind === 'tool_lifecycle';
      const [tail] = rows.splice(interleaved ? 10502 : 10501, 1);
      anchor.seqEnd = tail.seqEnd;
      anchor.sourceSeqRanges = interleaved ? [...anchor.sourceSeqRanges, ...tail.sourceSeqRanges] :
        [{startSeq: anchor.seqStart, endSeq: tail.seqEnd}];
      anchor.timestamp = tail.timestamp;
      anchor.collapsed = [kind];
      anchor.item = kind === 'tool_lifecycle' ? {type: 'tool_call', callId: 't', status: 'completed'} :
        kind === 'reasoning_merge' ? {type: 'reasoning', text: 'streamed thought'} : {...anchor.item, text: 'streamed text'};
    }
    const fast = await readPages(rows), full = await readPages(rows, false);
    assert.ok(fast.calls <= 2);
    assert.deepEqual(fast.result, full.result);
  });
}
test('a source-clock reversal disables the cutoff even on later pages', async () => {
  const rows = history();
  rows[10500].timestamp = rows[10999].timestamp;
  assert.deepEqual(await readPages(rows), await readPages(rows, false));
});

const hook = (extra = {}) => ({hook_event_name: 'MessageDisplay', session_id: 's', runId: 'r',
  turn_id: 't', message_id: 'm', index: 0, delta: 'abc', final: false, ...extra});
const assistant = (text, id = 'm') => ({type: 'assistant', uuid: 'row-' + id, sessionId: 's',
  turn_id: 't', message: {id, content: [{type: 'text', text}]}});
function streamFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'u4a-stream-'));
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const out = [], conflicts = [], events = [], scope = {turnId: 't', epoch: 1};
  const create = () => new Streaming({directory, terminalId: 'terminal', runId: 'r', sessionId: 's',
    activity: {terminalHookScope: () => ({...scope}), hook: event => events.push(event.hook_event_name)},
    emit: update => out.push(update.content.text), onConflict: reason => conflicts.push(reason)});
  const stream = create();
  return {out, events, scope, conflicts, create, stream, display: extra => stream.process(JSON.stringify(hook(extra)), 0, false)};
}
test('child, foreign and stale deltas cannot publish or hold back Stop', t => {
  const f = streamFixture(t);
  for (const marker of [{agent_id: 'child'}, {agent_type: 'reviewer'}, {turn_id: 'old'}, {session_id: 'other'}, {runId: 'old'}])
    f.display({...marker, index: 1});
  assert.ok([...f.stream.messages.values()].every(m => m.agentScoped && !m.chunks));
  assert.deepEqual(f.out, []);
  assert.equal(f.stream.hasPending(), false);
  f.display({hook_event_name: 'Stop'});
  f.stream.drainLifecycle();
  assert.ok(f.events.includes('Stop'));
  f.display({});
  assert.equal(f.stream.hasPending(), true);
  f.scope.epoch++;
  f.display({index: 1, delta: 'stale'});
  assert.deepEqual(f.out, ['abc']);
  assert.equal(f.stream.hasPending(), false);
});
test('live non-prefix conflict reports its owner once and cold replay emits canonical bytes', t => {
  const f = streamFixture(t);
  fs.mkdirSync(path.dirname(f.stream.file), {recursive: true});
  fs.writeFileSync(f.stream.file, JSON.stringify(hook()) + '\n');
  f.stream.poll();
  const row = assistant('a新\n文');
  const result = f.stream.reconcileTranscript(row);
  assert.equal(result.match, 'conflict');
  assert.equal(result.suppress, true);
  assert.deepEqual(result.conflict, {reason: 'non-prefix', runId: 'r', sessionId: 's', turnId: 't', messageId: 'm',
    recordId: 'row-m', count: 1, streamLength: 3, transcriptLength: 4, firstDifference: 1});
  assert.equal(f.stream.transcript(row), true);
  assert.deepEqual(f.conflicts, [result.conflict]);
  assert.deepEqual(f.out, ['abc']);
  f.out.length = 0;
  const reopened = f.create();
  reopened.poll({replay: true});
  reopened.transcript(row);
  reopened.finishReplay();
  assert.deepEqual(f.out, [row.message.content[0].text]);
});
test('a shared first delta stays buffered until the late stream is identifiable', t => {
  const f = streamFixture(t);
  f.stream.transcript(assistant('abc one', 'one'));
  f.stream.transcript(assistant('abc two', 'two'));
  f.display({});
  assert.deepEqual(f.out, []);
  assert.deepEqual(Object.keys(f.stream.mapping), []);
  f.display({index: 1, delta: ' two', final: true});
  assert.deepEqual(Object.keys(f.stream.mapping), ['row-two']);
  assert.deepEqual(f.out, []);
});
test('pre-checkpoint mappings with a delimiter in the old hook ID retain their published identity', t => {
  const f = streamFixture(t);
  fs.mkdirSync(path.dirname(f.stream.file), {recursive: true});
  fs.writeFileSync(f.stream.file, JSON.stringify(hook({message_id: 'display:id', final: true})) + '\n');
  fs.writeFileSync(f.stream.mapFile, JSON.stringify({'row-api': 's:t:display:id'}));
  for (let i = 0; i < 2; i++) {
    const replay = f.create(), updates = [];
    replay.emit = u => updates.push(u);
    replay.poll({replay: true});
    assert.equal(replay.transcript(assistant('canonical', 'api')), true);
    replay.finishReplay();
    assert.deepEqual(updates.map(u => [u.messageId, u.content.text]), [['stream-s:t:display:id', 'canonical']]);
  }
});
function activeFixture(t) {
  const queue = {
    state: {entries: [{id: 'e1', state: 'delivered', body: 'hi', recordId: 'u1'}]},
    findEntry(id) { return this.state.entries.find(e => e.id === id); },
    card() {}, closeCards() {}, resumeQueue() {}
  };
  const activity = new Activity({queue, formal: true, result() {}, fail() {}, emit() {}, lifecycle() {}});
  t.after(() => activity.close());
  const f = streamFixture(t);
  f.stream.activity = activity;
  activity.open('req', queue.state.entries, 'fg');
  f.display({hook_event_name: 'UserPromptSubmit'});
  return {...f, activity, queue};
}
for (const [scenario, canonical, apiId, expected] of [
  ['Stop before JSONL', 'abc', 'm', 'identity'],
  ['conflict after Stop', 'changed', 'm', 'conflict'],
  ['unique same-session prefix after Stop', 'abc tail', 'api', 'unique-prefix'],
  ['next submission before JSONL', 'abc', 'm', 'identity'],
]) {
  test(scenario + ' reconciles an assistant record without a turn ID', t => {
    const f = activeFixture(t);
    f.display({final: true});
    f.display({hook_event_name: 'Stop'});
    f.stream.drainLifecycle();
    assert.equal(f.activity.active, null);
    if (scenario === 'next submission before JSONL') {
      f.display({hook_event_name: 'UserPromptSubmit', turn_id: 'next'});
      f.display({turn_id: 'next', message_id: 'other', delta: 'abc', final: true});
    }
    const row = assistant(canonical, apiId);
    delete row.turn_id;
    assert.equal(f.stream.reconcileTranscript(row).match, expected);
    assert.equal(f.stream.suppress(row.uuid + ':0'), true);
    assert.equal(f.conflicts.length, expected === 'conflict' ? 1 : 0);
    assert.deepEqual(f.out, scenario === 'next submission before JSONL' ? ['abc', 'abc'] :
      expected === 'unique-prefix' ? ['abc', ' tail'] : ['abc']);
  });
}
test('a delivered steer changes submission while an established stream keeps its next index', t => {
  const f = activeFixture(t);
  f.display({});
  const before = f.activity.terminalHookScope();
  const steer = {id: 'e2', state: 'delivered', body: 'steer', recordId: 'u2'};
  f.queue.state.entries.push(steer);
  assert.ok(f.activity.append([steer]));
  assert.notEqual(f.activity.terminalHookScope().submission, before.submission);
  f.display({index: 1, delta: ' tail', final: true});
  const row = assistant('abc tail');
  delete row.turn_id;
  assert.equal(f.stream.transcript(row), true);
  assert.deepEqual(f.out, ['abc', ' tail']);
});
for (const [scenario, earlier] of [['strict prefix', ['abc longer']], ['duplicate text', ['abc', 'abc']]]) {
  test('final releases held text once for ' + scenario, t => {
    const f = streamFixture(t);
    earlier.forEach((value, i) => f.stream.transcript(assistant(value, 'prior' + i)));
    f.display({});
    assert.deepEqual(f.out, []);
    f.display({index: 1, delta: '', final: true});
    f.stream.finishReplay();
    assert.deepEqual(f.out, ['abc']);
    assert.equal(f.stream.hasPending(), false);
  });
}
test('finishReplay releases unconfirmed held bytes before continuing live', t => {
  const f = streamFixture(t);
  f.stream.transcript(assistant('abc longer', 'prior'));
  f.stream.process(JSON.stringify(hook()), 0, true);
  f.stream.finishReplay(); f.stream.finishReplay();
  f.display({index: 1, delta: '!', final: true});
  assert.deepEqual(f.out, ['abc', '!']);
});
test('an empty block before the real body leaves the stream pending and conflict-free', t => {
  const f = streamFixture(t);
  f.display({});
  assert.equal(f.stream.transcript(assistant('')), false);
  assert.equal(f.stream.hasPending(), true);
  assert.equal(f.stream.transcripts.size, 0);
  assert.equal(f.stream.transcript({...assistant('abc'), uuid: 'final'}), true);
  assert.deepEqual(f.out, ['abc']);
  assert.deepEqual(f.conflicts, []);
});
test('rebind preserves confirmed mappings and pending bytes in the replacement ledger', t => {
  const f = streamFixture(t);
  f.display({});
  f.stream.transcript(assistant('abc'));
  f.display({message_id: 'later', delta: 'next'});
  const pending = f.stream.messages.get('s:t:later');
  f.stream.rebind({terminalId: 'new', runId: 'new-run'});
  const saved = JSON.parse(fs.readFileSync(f.stream.mapFile));
  assert.equal(saved.mapping['row-m'], 's:t:m');
  assert.equal(saved.pendingStart, 0);
  assert.equal(f.stream.messages.get('s:t:later'), pending);
  f.display({runId: 'new-run', message_id: 'later', index: 1, delta: '!', final: true});
  assert.deepEqual(f.out, ['abc', 'next', '!']);
});

test('ordinary first delta processing stays within the 50 ms budget', t => {
  const f = streamFixture(t), samples = [];
  for (let i = 0; i < 30; i++) {
    const start = performance.now();
    f.display({message_id: String(i)});
    samples.push(performance.now() - start);
    assert.equal(f.out.length, i + 1);
  }
  const p95 = samples.sort((a, b) => a - b)[28];
  t.diagnostic('first delta P95 (30 observations): ' + p95.toFixed(3) + ' ms');
  assert.ok(p95 <= 50);
});
test('observed thinking blocks retain order, report a fork without text and reject late or hidden blocks', () => {
  const extras = new TranscriptExtras(), conflicts = [];
  const block = thinking => ({type: 'thinking', thinking});
  const row = (...content) => ({...assistant(''), message: {id: 'm', content}});
  const observe = r => extras.observe(r, {onConflict: c => conflicts.push(c)}).map(u => u.content.text);
  assert.deepEqual(observe(row(block('a'), block('a'))), ['a', 'a']);
  assert.deepEqual(observe(row(block('ab'), block('x'))), ['b']);
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].blockIndex, 1);
  assert.equal(conflicts[0].reason, 'non-prefix');
  assert.deepEqual(observe(row(block('abc'), block('ab'))), ['c', 'b']);
  assert.deepEqual(observe({...row(block('private')), isSidechain: true}), []);
  assert.deepEqual(observe(row({type: 'redacted_thinking', data: 'private'}, {...block('private'), display: 'omitted'})), []);
  observe({type: 'user', sessionId: 's', uuid: 'next', message: {content: 'next turn'}});
  assert.deepEqual(observe(row(block('abcd'))), []);
});

test('meta users and mixed tool results retain the active thinking block', () => {
  const extras = new TranscriptExtras();
  const observe = text => extras.observe({...assistant(''), message: {id: 'm', content: [{type: 'thinking', thinking: text}]}})
    .map(u => u.content.text);
  assert.deepEqual(observe('a'), ['a']);
  extras.observe({type: 'user', sessionId: 's', uuid: 'meta', isMeta: true, message: {content: 'metadata'}});
  assert.deepEqual(observe('ab'), ['b']);
  extras.observe({type: 'user', sessionId: 's', uuid: 'result', message: {content: [{type: 'tool_result'}, {type: 'text', text: 'reminder'}]}});
  assert.deepEqual(observe('abc'), ['c']);
});
test('host-truncated detail matches only the retained prefix and reported omitted size', () => {
  const content = 'w'.repeat(70 * 1024), prefix = content.slice(0, 60 * 1024);
  const update = {toolCallId: 'write', name: 'Write', status: 'completed', rawInput: {file_path: 'x', content}};
  const check = stored => missingReplay([update], [{type: 'tool_call', callId: 'write', status: 'completed',
    detail: {type: 'write', filePath: 'x', content: stored}}]).length;
  assert.equal(check(prefix + '…[truncated 10.0 KB]'), 0);
  assert.equal(check('x' + prefix.slice(1) + '…[truncated 10.0 KB]'), 1);
  assert.equal(check(prefix + '…[truncated 12.0 KB]'), 1);
  update.rawInput.content = 'data:' + content.slice(5);
  assert.equal(check('…[truncated 70.0 KB]'), 0);
});
test('title-only plan tool repairs stale plan text once', () => {
  const update = {toolCallId: 'plan', title: 'ExitPlanMode', status: 'pending', rawInput: {plan: 'new'}};
  const known = {type: 'tool_call', status: 'running', callId: 'plan', detail: {type: 'plan', text: 'old'}};
  assert.equal(missingReplay([update], [known]).length, 1);
  known.detail.text = 'new';
  assert.deepEqual(missingReplay([update], [known]), []);
});
test('serialized undefined keys and unavailable raw output evidence do not trigger repairs', () => {
  const update = {toolCallId: 't', status: 'completed', rawOutput: {ok: true, absent: undefined}};
  const known = {type: 'tool_call', status: 'completed', callId: 't', detail: {type: 'unknown', output: {ok: true}}};
  assert.deepEqual(missingReplay([update], [known]), []);
  known.detail = {type: 'shell', command: 'pwd', exitCode: 0};
  assert.deepEqual(missingReplay([{...update, rawOutput: {exitCode: 0}}], [known]), []);
});

function barrier(t, timeline, timeoutMs = 1000) {
  const out = [], b = new ReadinessBarrier({agentId: 'a', url: 'ws://localhost', timeoutMs,
    emit: u => out.push(u), log() {}, observe: () => ({timeline, ready: Promise.resolve(), close() {}})});
  t.after(() => b.close());
  return {b, out};
}
test('a fresh tail tool with stale detail receives one repair including earlier input', async t => {
  const call = {sessionUpdate: 'tool_call', toolCallId: 'a', status: 'in_progress',
    rawInput: {_terminalChatTool: 'Bash', command: 'command'}};
  const update = {sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed', rawOutput: {exitCode: 0, stdout: 'ok'}};
  const detail = {type: 'shell', command: 'command', exitCode: 0, output: 'ok'};
  const known = {type: 'tool_call', callId: 'a', status: 'completed', detail: {...detail, output: 'stale'}};
  const {b, out} = barrier(t, async () => [known]);
  await b.prepare();
  b.push(call); b.push(update); b.arm();
  await b.open(true); await b.open(true);
  assert.deepEqual(out, [call, update, {...call, ...update}]);
  assert.deepEqual(missingReplay([call, update], [{...known, detail}]), []);
  assert.equal(missingReplay([update], [{...known, rawOutput: {exitCode: 1}}]).length, 1);
});
test('a timed out read emits one incomplete notice and ignores the late timeline', async t => {
  const {promise, resolve} = Promise.withResolvers();
  const {b, out} = barrier(t, () => promise, 25);
  await b.prepare();
  b.push({sessionUpdate: 'agent_message_chunk', messageId: 'm', content: {type: 'text', text: 'answer'}});
  b.arm(); await b.open(true);
  resolve([]); await new Promise(setImmediate);
  assert.equal(out.length, 2);
  assert.equal(out.at(-1).params.message, incompleteNotice);
});
test('host receipts add only a known decision and preserve legacy fields', () => {
  const q = {version: '0.18.2', checkedAt: 123};
  const expected = {hostRejection: '', version: q.version, qualifiedAt: q.checkedAt};
  assert.deepEqual(hostReplyPacket('', {...q, decision: 'AVAILABLE'}), {...expected, decision: 'AVAILABLE'});
  assert.deepEqual(hostReplyPacket('', {...q, decision: 'future'}), expected);
  assert.deepEqual(hostReplyPacket('', q), expected);
  assert.deepEqual(hostReplyPacket('offline'), {hostRejection: 'offline', version: null, qualifiedAt: null});
});
test('prepare sends the qualification from the observed host over bridge IPC', async () => {
  const moduleUrl = new URL('../../stage/terminal-chat/readiness.mjs', import.meta.url).href;
  const source = `
    import {ReadinessBarrier} from ${JSON.stringify(moduleUrl)};
    const client = {
      getLastServerInfoMessage: () => ({version:'0.18.2',serverId:'fixture',permissions:['daemon.read'],protocolVersion:1}),
      getDaemonStatus: async () => ({serverId:'fixture'})
    };
    const b = new ReadinessBarrier({agentId:'a',url:'ws://localhost',emit(){},log(){},
      observe: (_id,_url,_onState,onVersion) => ({ready:onVersion(client),close(){}})});
    await b.prepare();
    await b.close();
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'], windowsHide: true,
    env: {...process.env, TERMINAL_CHAT_HOST_REPLY: '1'}
  });
  const packets = [], errors = [];
  child.on('message', m => packets.push(m));
  child.stderr.on('data', chunk => errors.push(chunk));
  const code = await new Promise((resolve, reject) => child.once('error', reject).once('close', resolve));
  assert.equal(code, 0, Buffer.concat(errors).toString());
  assert.equal(packets.length, 1);
  const [packet] = packets;
  assert.ok(Number.isSafeInteger(packet.qualifiedAt));
  assert.deepEqual(packet, {hostRejection: '', qualifiedAt: packet.qualifiedAt, version: '0.18.2', decision: 'AVAILABLE'});
});

test('failed tail tool with stale v1.0.4 empty error still confirms freshness and emits one repair', async () => {
  const {ReadinessBarrier} = await import('../../stage/terminal-chat/readiness.mjs');
  const now = Date.now();
  const staleKnown = [{
    type: 'tool_call', callId: 'bash-err-tail', status: 'failed',
    error: {message: ''}, detail: {type: 'shell', command: 'git push', output: ''},
  }];
  const alignedKnown = [{
    type: 'tool_call', callId: 'bash-err-tail', status: 'failed',
    error: {message: 'fatal: not a git repository'},
    detail: {type: 'shell', command: 'git push', output: 'fatal: not a git repository'},
  }];
  const runCase = async entries => {
    const emitted = [], logs = [];
    const barrier = new ReadinessBarrier({
      agentId: 'a', url: 'ws://127.0.0.1:6960/ws',
      emit: u => emitted.push(u), log: (...x) => logs.push(x),
      timeoutMs: 800, reconcileAttempts: 4, reconcileDelayMs: 10,
      observe: () => ({ready: Promise.resolve(), timeline: async () => entries, close() {}}),
    });
    await barrier.prepare();
    const call = {
      sessionUpdate: 'tool_call_update', toolCallId: 'bash-err-tail', name: 'Bash', title: 'Bash',
      status: 'failed', rawInput: {_terminalChatTool: 'Bash', command: 'git push'},
      rawOutput: {message: 'fatal: not a git repository'},
      content: [{type: 'content', content: {type: 'text', text: 'fatal: not a git repository'}}],
    };
    barrier.push(call);
    barrier.arm();
    await barrier.open(true);
    await barrier.close();
    return {repairs: emitted.slice(1), logs, now};
  };
  const stale = await runCase(staleKnown);
  assert.equal(stale.repairs.length, 1);
  assert.equal(stale.repairs[0].toolCallId, 'bash-err-tail');
  assert.equal(stale.repairs[0].rawOutput.message, 'fatal: not a git repository');
  assert.ok(stale.logs.some(([ev]) => ev === 'ready-confirmed'));
  assert.ok(!stale.logs.some(([ev]) => ev === 'ready-timeout'));
  const aligned = await runCase(alignedKnown);
  assert.equal(aligned.repairs.length, 0);
  assert.ok(aligned.logs.some(([ev]) => ev === 'ready-confirmed'));
});
