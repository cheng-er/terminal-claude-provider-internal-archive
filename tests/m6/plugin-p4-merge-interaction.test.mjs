import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue, terminalState} from '../../stage/terminal-chat/delivery.mjs';

const RULE = '─'.repeat(80);
const STATUS_IDLE = '  ⏵⏵ bypass permissions on (shift+tab to cycle)';
const STATUS_BUSY = '  ⏵⏵ bypass permissions on · esc to interrupt';
const frameBusy = () => ['✻ Thinking…', RULE, '❯', RULE, STATUS_BUSY];
const frameDraft = text => [RULE, '❯ ' + text, RULE, STATUS_IDLE];
const frameEmpty = () => [RULE, '❯', RULE, STATUS_IDLE];

function makeHarness(t, {initialLines = frameBusy(), onWrite = null} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-merge-'));
  const transcriptPath = path.join(directory, 'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  let time = 0;
  let lines = initialLines;
  const writes = [];
  const results = [];
  const emitted = [];
  const pause = async ms => { time += ms; await new Promise(r => setImmediate(r)); };
  const queue = new DeliveryQueue({
    directory,
    terminalId: 't-merge',
    runId: 'r-merge',
    now: () => time,
    pause,
    inputInvalidated: () => false,
    inspect: async () => ({...terminalState({lines, present: true}), lines, sessionId: 's-1', transcriptPath}),
    echo: () => ({lines}),
    write: async (_id, data) => {
      writes.push({data, time});
      if (onWrite) {
        const next = await onWrite(data, {time, setLines: l => { lines = l; }});
        if (Array.isArray(next)) lines = next;
      }
    },
    emit: () => {},
    log: () => {},
  });
  queue.kick = () => {};
  const activity = new Activity({
    queue,
    formal: true,
    now: () => time,
    pause,
    pollMs: 60000,
    stopTimeoutMs: 2500,
    result: (id, stopReason) => results.push({id, stopReason}),
    fail: () => {},
    emit: u => emitted.push(u),
    lifecycle: () => {},
    log: () => {},
  });
  t.after(async () => {
    await activity.close();
    await queue.close();
    fs.rmSync(directory, {recursive: true, force: true});
  });
  function addEntry(id, body, state = 'delivered') {
    const entry = {
      id,
      human: true,
      kind: 'human',
      source: 'human',
      body,
      display: body,
      textVersion: 2,
      sessionId: 's-1',
      transcriptPath,
      createdAt: time,
      state,
      reason: '',
      finishedAt: state === 'delivered' ? time : undefined,
      recordId: state === 'delivered' ? 'rec-' + id : undefined,
      cardClosed: false,
    };
    queue.state.entries.push(entry);
    queue.save();
    return entry;
  }
  return {queue, activity, writes, results, emitted, addEntry, setLines: l => { lines = l; }};
}

test('P4 merge: canSteer is false while S2 clearDraft is running for withdrawn turn', async t => {
  let sawClearingDuringOpen = null;
  let releaseClear;
  const clearHeld = new Promise(resolve => { releaseClear = resolve; });
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: async (data, {setLines}) => {
      if (data === '\x1b') {
        setLines(frameDraft('原始消息'));
      } else if (data === '\x15') {
        const nextEntry = h.addEntry('e-new', '新轮消息', 'queued');
        h.activity.open('rpc-2', [nextEntry], 'turn-2');
        sawClearingDuringOpen = h.activity.canSteer('turn-2');
        await clearHeld;
        setLines(frameEmpty());
      }
    },
  });
  const e1 = h.addEntry('e-1', '原始消息', 'delivered');
  h.activity.open('rpc-1', [e1], 'turn-1');
  assert.equal(h.activity.canSteer('turn-1'), true);
  const cancelOp = h.activity.cancel();
  while (sawClearingDuringOpen === null) await new Promise(r => setImmediate(r));
  assert.equal(sawClearingDuringOpen, false, 'canSteer must be false while S2 clearDraft is active');
  releaseClear();
  await cancelOp;
  assert.equal(h.activity.canSteer('turn-2'), true, 'canSteer resumes once clearDraft finishes');
});

test('P4 merge: S2 stop recognizes and clears a withdrawn S1 steered entry', async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameDraft('插入的跟进内容'));
      if (data === '\x15') setLines(frameEmpty());
    },
  });
  const e1 = h.addEntry('e-1', '首发消息', 'delivered');
  h.activity.open('rpc-1', [e1], 'turn-1');
  const e2 = h.addEntry('e-2', '插入的跟进内容', 'delivered');
  h.activity.append([e2]);
  await h.activity.cancel();
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results, [{id: 'rpc-1', stopReason: 'cancelled'}]);
  assert.ok(h.emitted.some(u => u.method === '_terminal_chat/notice' && u.params.level === 'info' &&
    u.params.message === '已停止：Claude 还没开始回答，这条消息已撤回。'));
});

test('P4 merge: S2 stop cancels a still-queued S1 steered entry without leaking it', async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: data => {
      if (data === '\x1b') {
        h.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}});
      }
    },
  });
  const e1 = h.addEntry('e-1', '首发消息', 'delivered');
  h.activity.open('rpc-1', [e1], 'turn-1');
  const e2 = h.addEntry('e-2', '还在排队的跟进', 'queued');
  h.activity.append([e2]);
  await h.activity.cancel();
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.equal(h.queue.findEntry('e-2').state, 'cancelled');
  assert.deepEqual(h.results, [{id: 'rpc-1', stopReason: 'cancelled'}]);
});

for (const receiptConfirmed of [true, false]) {
  test('P4 merge: explicit stop with verifying S1 follow-up accepts matching Stop hook, receiptConfirmed=' + receiptConfirmed, {timeout: 10000}, async t => {
    const paste = body => '\x1b[200~' + body + '\x1b[201~';
    const body = '跟进消息，已回车';
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-merge-stop-'));
    const transcriptPath = path.join(directory, 'transcript.jsonl');
    fs.writeFileSync(transcriptPath, '');
    let lines = frameBusy();
    let afterEscape = false;
    const escaped = Promise.withResolvers();
    const writes = [];
    const results = [];
    const queue = new DeliveryQueue({
      directory,
      terminalId: 't-merge-stop',
      runId: 'r-merge-stop',
      now: () => performance.now(),
      pause: ms => new Promise(done => setTimeout(done, ms)),
      inputInvalidated: () => false,
      inspect: async () => {
        if (afterEscape) return new Promise(() => {});
        return {...terminalState({lines, present: true}), lines, sessionId: 's-1', transcriptPath};
      },
      echo: () => ({lines}),
      write: async (_id, data) => {
        writes.push(data);
        if (data === paste(body)) lines = frameDraft(body);
        if (data === '\r') lines = frameBusy();
        if (data === '\x1b') {
          afterEscape = true;
          escaped.resolve();
        }
      },
      emit: () => {},
      log: () => {},
    });
    queue.kick = () => {};
    const activity = new Activity({
      queue,
      formal: true,
      now: () => performance.now(),
      pause: ms => new Promise(done => setTimeout(done, ms)),
      pollMs: 60000,
      stopTimeoutMs: 3500,
      result: (id, stopReason) => results.push({id, stopReason}),
      fail: () => {},
      emit: () => {},
      lifecycle: () => {},
      log: () => {},
    });
    t.after(async () => {
      await activity.close();
      await queue.close();
      fs.rmSync(directory, {recursive: true, force: true});
    });
    const first = {
      id: 'e-1',
      human: true,
      kind: 'human',
      source: 'human',
      body: '首发消息',
      display: '首发消息',
      textVersion: 2,
      sessionId: 's-1',
      transcriptPath,
      createdAt: performance.now(),
      state: 'delivered',
      reason: '',
      finishedAt: performance.now(),
      recordId: 'rec-e-1',
      cardClosed: false,
    };
    queue.state.entries.push(first);
    queue.save();
    activity.open('rpc-1', [first], 'turn-1');
    const [followup] = queue.enqueue({prompt: [{type: 'text', text: body}], messageId: 'steer-1'}, 'rpc-1');
    activity.append([followup]);
    await queue.step();
    assert.equal(followup.state, 'verifying');
    activity.hook({hook_event_name: 'UserPromptSubmit', turn_id: 'sub-follow-up'});
    if (receiptConfirmed) queue.settle(followup, 'delivered');
    const stopping = activity.cancel().then(() => 'confirmed', err => err.code);
    await escaped.promise;
    await new Promise(done => setTimeout(done, 1650));
    activity.hook({hook_event_name: 'Stop', turn_id: 'sub-follow-up'});
    const outcome = await stopping;
    assert.equal(outcome, 'confirmed');
    assert.deepEqual(results, [{id: 'rpc-1', stopReason: 'end_turn'}]);
    assert.deepEqual(writes, [paste(body), '\r', '\x1b']);
  });
}
