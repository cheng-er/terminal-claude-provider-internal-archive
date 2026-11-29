import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue, terminalState} from '../../stage/terminal-chat/delivery.mjs';
import {withTerminalLease} from '../../stage/terminal-chat/terminal-lease.mjs';

const RULE = '─'.repeat(80);
const STATUS_IDLE = '  ⏵⏵ bypass permissions on (shift+tab to cycle)';
const STATUS_IDLE_DELETED = '  ⏵⏵ bypass permissions on (shift+tab to cycle)      ctrl+y to paste deleted text';
const STATUS_IDLE_NOTEPAD = '  ⏵⏵ bypass permissions on (shift+tab to cycle)      ctrl+g to edit in Notepad';
const STATUS_BUSY = '  ⏵⏵ bypass permissions on · esc to interrupt';

const P1_NOTICE = '已停止：Claude 还没开始回答，这条消息已撤回。';
const P2_EMPTY_NOTICE = '已停止：终端里的 Claude 当前没有在工作，本轮已结束。';
const P2_OTHER_NOTICE = '已停止：终端里的 Claude 当前没有在工作，本轮已结束。输入框里有别的内容，没有清除。';
const P3_LIMIT_NOTICE = '输入框里还留着这条消息，下一条消息发送前会被拦住，请在终端里手动清掉。';

const paste = body => '\x1b[200~' + body + '\x1b[201~';

function frameSingleLine(text = '请先仔细思考，然后用三句话解释为什么天空是蓝色的') {
  return [RULE, '❯ ' + text, RULE, STATUS_IDLE];
}

function framePlaceholder(num = 2) {
  return [RULE, `❯ [Pasted text #${num}]`, RULE, STATUS_IDLE];
}

function frameThreeLines(lines = ['第一行内容比较短', '第二行：天空为什么是蓝色', '第三行：请简短回答']) {
  return [
    RULE,
    '❯ ' + lines[0],
    ...lines.slice(1).map(l => '  ' + l),
    RULE,
    lines.length >= 3 ? STATUS_IDLE_NOTEPAD : STATUS_IDLE,
  ];
}

function frameEmpty(deletedHint = false) {
  return [RULE, '❯', RULE, deletedHint ? STATUS_IDLE_DELETED : STATUS_IDLE];
}

function frameBusy(text = '') {
  return ['✻ Thinking… (12s · ↓ 1.2k tokens)', RULE, text ? '❯ ' + text : '❯', RULE, STATUS_BUSY];
}

function frameMenu() {
  return [RULE, '❯ 1. Yes', '  2. No', RULE, '  Enter to select · Esc to cancel'];
}

function makeHarness(t, {
  formal = true,
  stopTimeoutMs = 2500,
  windowMs = 60,
  initialLines = frameBusy(),
  onWrite = null,
  inspectOverride = null,
  echoOverride = null,
  inputInvalidated = () => false,
  pauseYield = 'immediate',
} = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 's2-withdraw-'));
  const transcriptPath = path.join(directory, 'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  let time = 0;
  let currentLines = initialLines;
  const writes = [];
  const emitted = [];
  const results = [];
  const failures = [];
  const lifecycleEvents = [];
  const logs = [];
  let closeCardsCalls = 0;
  let pausedDuringClear = null;

  const pause = async ms => {
    time += ms;
    if (pauseYield === 'timer') await new Promise(r => setTimeout(r, 1));
    else await new Promise(r => setImmediate(r));
  };

  const getInspectFrame = () => {
    if (inspectOverride) return inspectOverride({time, writes, lines: currentLines});
    const state = terminalState({lines: currentLines, present: true});
    return {...state, lines: currentLines, sessionId: 'session-1', transcriptPath};
  };

  const getEchoFrame = () => {
    if (echoOverride) return echoOverride({time, writes, lines: currentLines});
    return {lines: currentLines};
  };

  const queue = new DeliveryQueue({
    directory,
    terminalId: 'terminal-s2',
    runId: 'run-s2',
    now: () => time,
    pause,
    inputInvalidated,
    inspect: async () => getInspectFrame(),
    echo: () => getEchoFrame(),
    write: async (_id, data) => {
      if (data === '\x15' || data === '\x7f') {
        pausedDuringClear = queue.paused;
      }
      writes.push({data, time});
      if (onWrite) {
        const next = await onWrite(data, {time, writes, lines: currentLines, setLines: l => { currentLines = l; }});
        if (Array.isArray(next)) currentLines = next;
      }
    },
    emit: () => {},
    log: (event, details) => logs.push({event, details, time}),
  });
  queue.kick = () => {};

  const origCloseCards = queue.closeCards.bind(queue);
  queue.closeCards = ids => {
    closeCardsCalls += 1;
    return origCloseCards(ids);
  };

  const activity = new Activity({
    queue,
    formal,
    now: () => time,
    pause,
    windowMs,
    pollMs: 60000,
    stopTimeoutMs,
    result: (id, stopReason) => results.push({id, stopReason, time}),
    fail: (id, err) => failures.push({id, err, time}),
    emit: u => emitted.push({u, time}),
    lifecycle: ev => lifecycleEvents.push({ev, time}),
    log: (event, details) => logs.push({event, details, time}),
  });

  t.after(async () => {
    await activity.close();
    await queue.close();
    fs.rmSync(directory, {recursive: true, force: true});
  });

  function seedDeliveredTurn(turnId, body, entryId = 'entry-1') {
    const entry = {
      id: entryId,
      human: true,
      kind: 'human',
      source: 'human',
      body,
      display: body,
      textVersion: 2,
      sessionId: 'session-1',
      transcriptPath,
      createdAt: time,
      state: 'delivered',
      reason: '',
      finishedAt: time,
      recordId: 'rec-' + entryId,
      cardClosed: false,
    };
    queue.state.entries.push(entry);
    queue.save();
    activity.open(turnId, [entry]);
    return entry;
  }

  function notices() {
    return emitted
      .filter(x => x.u.method === '_terminal_chat/notice' && typeof x.u.params?.message === 'string')
      .map(x => x.u.params.message);
  }

  return {
    directory,
    transcriptPath,
    queue,
    activity,
    writes,
    emitted,
    results,
    failures,
    lifecycleEvents,
    logs,
    notices,
    now: () => time,
    advance: ms => { time += ms; },
    setLines: l => { currentLines = l; },
    getLines: () => currentLines,
    getCloseCardsCalls: () => closeCardsCalls,
    getPausedDuringClear: () => pausedDuringClear,
    seedDeliveredTurn,
  };
}

test('A1 single-line withdraw replay recognizes within 2s, clears box, and delivers next message', async t => {
  let escAt = null;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    inspectOverride: ({time, lines}) => {
      const effective = escAt !== null && time - escAt >= 200 ? lines : frameBusy();
      return {...terminalState({lines: effective, present: true}), lines: effective, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {time, setLines}) => {
      if (data === '\x1b') {
        escAt = time;
        setLines(frameSingleLine('都同意'));
      } else if (data === '\x15') {
        setLines(frameEmpty(true));
      }
    },
  });

  h.seedDeliveredTurn('turn-a1', '都同意');
  const startedAt = h.now();
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a1', 'cancelled']]);
  assert.equal(h.results[0].time - startedAt <= 2000, true, 'result should arrive within 2000 ms');
  assert.equal(h.results[0].time <= h.writes[1].time, true, 'result must be emitted before clearing');
  assert.equal(h.getPausedDuringClear(), true, 'queue must stay paused during clearing');
  assert.equal(h.queue.paused, false, 'queue must resume after clearing');
  assert.deepEqual(h.notices(), [P1_NOTICE]);
  assert.equal(terminalState({lines: h.getLines()}).reason, 'ready');

  const [nextEntry] = h.queue.enqueue({prompt: [{type: 'text', text: '下一条消息'}]});
  h.setLines(frameEmpty(true));
  const echoDuringPaste = frameSingleLine('下一条消息');
  h.queue.echo = () => ({lines: echoDuringPaste});
  await h.queue.step();
  assert.deepEqual(h.writes.slice(2).map(w => w.data), [paste('下一条消息'), '\r']);
  assert.equal(nextEntry.state, 'verifying');
});

test('A2 placeholder withdraw (>800 chars) recognizes [Pasted text #2] and clears with Ctrl+U', async t => {
  const longBody = '请分析这段长文本内容：' + '测试数据'.repeat(250);
  let escAt = null;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    inspectOverride: ({time, lines}) => {
      const effective = escAt !== null && time - escAt >= 200 ? lines : frameBusy();
      return {...terminalState({lines: effective, present: true}), lines: effective, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {time, setLines}) => {
      if (data === '\x1b') {
        escAt = time;
        setLines(framePlaceholder(2));
      } else if (data === '\x15') {
        setLines(frameEmpty(true));
      }
    },
  });

  h.seedDeliveredTurn('turn-a2', longBody);
  const startedAt = h.now();
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a2', 'cancelled']]);
  assert.equal(h.results[0].time - startedAt <= 2000, true);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
  assert.equal(terminalState({lines: h.getLines()}).reason, 'ready');

  const [nextEntry] = h.queue.enqueue({prompt: [{type: 'text', text: '继续'}]});
  h.queue.echo = () => ({lines: frameSingleLine('继续')});
  await h.queue.step();
  assert.deepEqual(h.writes.slice(2).map(w => w.data), [paste('继续'), '\r']);
  assert.equal(nextEntry.state, 'verifying');
});

test('A3 three-line withdraw clears via Ctrl+U and Backspace sequence within step limit', async t => {
  const body = '第一行内容比较短\n第二行：天空为什么是蓝色\n第三行：请简短回答';
  let stage = 'busy';
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        stage = 'l3';
        setLines(frameThreeLines());
        return;
      }
      if (data === '\x15') {
        if (stage === 'l3') {
          stage = 'l2-stuck';
          setLines(frameThreeLines(['第一行内容比较短', '第二行：天空为什么是蓝色']));
        } else if (stage === 'l2-stuck') {
          stage = 'l2-stuck';
        } else if (stage === 'l2-bs') {
          stage = 'l1-stuck';
          setLines(frameSingleLine('第一行内容比较短'));
        } else if (stage === 'l1-stuck') {
          stage = 'l1-stuck';
        } else if (stage === 'l1-bs') {
          stage = 'empty';
          setLines(frameEmpty(true));
        }
      } else if (data === '\x7f') {
        if (stage === 'l2-stuck') {
          stage = 'l2-bs';
          setLines(frameThreeLines(['第一行内容比较短', '第二行：天空为什么是蓝']));
        } else if (stage === 'l1-stuck') {
          stage = 'l1-bs';
        }
      }
    },
  });

  h.seedDeliveredTurn('turn-a3', body);
  await h.activity.cancel();

  const keys = h.writes.map(w => w.data);
  assert.equal(keys[0], '\x1b');
  const clearKeys = keys.slice(1);
  assert.ok(clearKeys.length > 0);
  assert.ok(clearKeys.every(k => k === '\x15' || k === '\x7f'));
  assert.ok(clearKeys.filter(k => k === '\x15').length <= 2 * 3 + 2);
  assert.equal(terminalState({lines: h.getLines()}).reason, 'ready');
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a3', 'cancelled']]);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

test('A4 unclearable box stops exactly at step limit and emits manual-clear notice', {timeout: 3000}, async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    pauseYield: 'timer',
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        setLines(frameSingleLine('都同意'));
      }
    },
  });

  h.seedDeliveredTurn('turn-a4', '都同意');
  await h.activity.cancel();

  const keys = h.writes.map(w => w.data);
  const maxSteps = 2 * 1 + 2;
  assert.equal(keys[0], '\x1b');
  assert.equal(keys.filter(k => k === '\x1b').length, 1);
  assert.equal(keys.includes('\r'), false);
  assert.equal(keys.includes('\x03'), false);
  const clearKeys = keys.slice(1);
  assert.equal(clearKeys.length, maxSteps * 2);
  assert.deepEqual(clearKeys, Array.from({length: maxSteps}, () => ['\x15', '\x7f']).flat());
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a4', 'cancelled']]);
  assert.deepEqual(h.notices(), [P1_NOTICE, P3_LIMIT_NOTICE]);
});

test('A5 box text growing mid-clear immediately stops with zero subsequent writes', async t => {
  const body = '第一行内容比较短\n第二行：天空为什么是蓝色\n第三行：请简短回答';
  let clearWrites = 0;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        setLines(frameThreeLines());
        return;
      }
      clearWrites += 1;
      if (clearWrites === 1 && data === '\x15') {
        setLines(frameThreeLines(['第一行内容比较短', '第二行：天空为什么是蓝色用户输入的新文字']));
      }
    },
  });

  h.seedDeliveredTurn('turn-a5', body);
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a5', 'cancelled']]);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

test('A5b box text replaced with unrelated shorter text mid-clear immediately stops with zero subsequent writes', async t => {
  let clearWrites = 0;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        setLines(frameThreeLines());
        return;
      }
      clearWrites += 1;
      if (clearWrites === 1 && data === '\x15') {
        setLines(frameSingleLine('xyz'));
      }
    },
  });

  h.seedDeliveredTurn('turn-a5b', '第一行内容比较短\n第二行：天空为什么是蓝色\n第三行：请简短回答');
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a5b', 'cancelled']]);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

test('A5c single idle flicker frame after Esc does not trigger withdraw', async t => {
  let postEscInspects = 0;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    stopTimeoutMs: 1800,
    inspectOverride: ({writes}) => {
      if (writes.length > 0) {
        postEscInspects += 1;
        if (postEscInspects === 1) {
          const fl = frameSingleLine('都同意');
          return {...terminalState({lines: fl, present: true}), lines: fl, sessionId: 'session-1', transcriptPath: h.transcriptPath};
        }
      }
      const busy = frameBusy();
      return {...terminalState({lines: busy, present: true}), lines: busy, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
  });

  h.seedDeliveredTurn('turn-a5c', '都同意');
  await assert.rejects(h.activity.cancel(), err => err.code === 'STOP_UNCONFIRMED');
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.equal(h.results.length, 0);
});

test('A6 normal interrupt stays busy past 1500ms then confirms via transcript interruption with zero Ctrl+U', async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    stopTimeoutMs: 5000,
  });

  h.seedDeliveredTurn('turn-a6', '都同意');
  const cancelling = h.activity.cancel();
  const deadline = performance.now() + 2000;
  while (h.now() < 1500 && performance.now() < deadline) {
    await new Promise(r => setTimeout(r, 5));
  }
  assert.equal(h.results.length, 0);
  assert.ok(h.now() >= 1500, 'should have observed full 1500ms busy window before late confirmation');
  h.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}});
  await cancelling;

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a6', 'cancelled']]);
  assert.deepEqual(h.notices(), ['终端本轮已中断']);
});

test('A7 idle empty box after Esc settles via P2 empty path with zero Ctrl+U', async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameEmpty());
    },
  });

  h.seedDeliveredTurn('turn-a7', '都同意');
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a7', 'cancelled']]);
  assert.deepEqual(h.notices(), [P2_EMPTY_NOTICE]);
});

test('A8 idle box with unrelated text after Esc settles without clearing', async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameSingleLine('hello world'));
    },
  });

  h.seedDeliveredTurn('turn-a8', '都同意');
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-a8', 'cancelled']]);
  assert.deepEqual(h.notices(), [P2_OTHER_NOTICE]);
});

test('B1 already idle with current turn message clears without Esc within 2000ms', async t => {
  const h = makeHarness(t, {
    initialLines: frameSingleLine('都同意'),
    onWrite: (data, {setLines}) => {
      if (data === '\x15') setLines(frameEmpty(true));
    },
  });

  h.seedDeliveredTurn('turn-b1', '都同意');
  const startedAt = h.now();
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-b1', 'cancelled']]);
  assert.equal(h.results[0].time - startedAt <= 2000, true);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

test('B2 already idle with empty box settles with zero writes', async t => {
  const h = makeHarness(t, {
    initialLines: frameEmpty(),
  });

  h.seedDeliveredTurn('turn-b2', '都同意');
  await h.activity.cancel();

  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-b2', 'cancelled']]);
  assert.deepEqual(h.notices(), [P2_EMPTY_NOTICE]);
});

test('B3 external turn already idle ends with zero writes and single canceled lifecycle event', async t => {
  const h = makeHarness(t, {
    initialLines: frameEmpty(),
  });

  h.activity.hook({hook_event_name: 'UserPromptSubmit', turn_id: 'ext-1'});
  await h.activity.cancel();

  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.lifecycleEvents.map(x => x.ev.state), ['started', 'canceled']);
  assert.equal(h.activity.external, null);
  assert.deepEqual(h.notices(), [P2_EMPTY_NOTICE]);
});

test('B3b external turn already idle with draft in box does not clear and ends canceled once', async t => {
  const h = makeHarness(t, {
    initialLines: frameSingleLine('用户在终端手打的草稿'),
  });

  h.activity.hook({hook_event_name: 'UserPromptSubmit', turn_id: 'ext-2'});
  await h.activity.cancel();

  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.lifecycleEvents.map(x => x.ev.state), ['started', 'canceled']);
  assert.equal(h.activity.external, null);
  assert.deepEqual(h.notices(), [P2_OTHER_NOTICE]);
});

test('B4 menu frame at stop keeps c85e558 rejection behavior', async t => {
  const h = makeHarness(t, {
    initialLines: frameMenu(),
  });

  h.seedDeliveredTurn('turn-b4', '都同意');
  await assert.rejects(h.activity.cancel(), err => err.code === 'STOP_UNCONFIRMED');
  assert.deepEqual(h.writes, []);
  assert.equal(h.results.length, 0);
  assert.equal(h.activity.active?.id, 'turn-b4');
});

test('B5 stays busy after Esc with neither confirmation nor withdraw throws STOP_UNCONFIRMED', async t => {
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    stopTimeoutMs: 1800,
  });

  h.seedDeliveredTurn('turn-b5', '都同意');
  await assert.rejects(h.activity.cancel(), err => err.code === 'STOP_UNCONFIRMED');
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.equal(h.results.length, 0);
  assert.equal(h.activity.active?.id, 'turn-b5');
});

for (const reason of ['writing', 'no-capture', 'transcript-view']) {
  test(`B6 inspect reason ${reason} is not idle and keeps c85e558 STOP_UNCONFIRMED behavior`, async t => {
    const h = makeHarness(t, {
      inspectOverride: () => ({ready: false, reason}),
      stopTimeoutMs: 500,
    });

    h.seedDeliveredTurn('turn-b6-' + reason, '都同意');
    await assert.rejects(h.activity.cancel(), err => err.code === 'STOP_UNCONFIRMED');
    assert.deepEqual(h.writes, []);
    assert.equal(h.results.length, 0);
    assert.equal(h.activity.active?.id, 'turn-b6-' + reason);
  });
}

test('B7 recent Esc within 2s still settles via P2 when screen is already idle', async t => {
  const h = makeHarness(t, {
    initialLines: frameSingleLine('都同意'),
    onWrite: (data, {setLines}) => {
      if (data === '\x15') setLines(frameEmpty(true));
    },
  });

  h.advance(1000);
  h.queue.state.lastEscAt = h.now() - 500;
  h.queue.save();
  h.seedDeliveredTurn('turn-b7', '都同意');
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-b7', 'cancelled']]);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

for (const idleDuringCooldown of [false, true]) {
  test('explicit Stop rechecks the terminal after Escape cooldown (' + (idleDuringCooldown ? 'now idle' : 'still busy') + ')', async t => {
    const inspections = [];
    const h = makeHarness(t, {
      inspectOverride: ({time, writes}) => {
        inspections.push(time);
        const lines = (idleDuringCooldown && time >= 1500) || writes.length ? frameEmpty() : frameBusy();
        return {...terminalState({lines}), lines};
      },
    });
    h.queue.state.lastEscAt = -500;
    h.seedDeliveredTurn('cooldown', 'body');
    await h.activity.cancel();
    assert.equal(inspections[0], 0);
    assert(inspections.includes(1500), 'a fresh frame is required after the cooldown');
    assert.deepEqual(h.writes, idleDuringCooldown ? [] : [{data: '\x1b', time: 1500}]);
    assert.deepEqual(h.results.map(r => r.stopReason), ['cancelled']);
  });
}

test('direct menu closure can retry after the Escape cooldown', async t => {
  const h = makeHarness(t, {
    initialLines: frameMenu(),
    onWrite: data => { if (data === '\x1b') return frameEmpty(); },
  });
  h.queue.managed = true;
  h.queue.state.lastEscAt = -500;
  const entry = h.seedDeliveredTurn('menu', '/model');
  assert.equal(await h.queue.closeDirectMenu(entry), false);
  assert(!entry.menuChecked);
  assert.deepEqual(h.writes, []);
  h.advance(1500);
  assert.equal(await h.queue.closeDirectMenu(entry), true);
  assert.deepEqual(h.writes, [{data: '\x1b', time: 1500}]);
});

test('a new turn takes over while explicit Stop is waiting for Escape cooldown', {timeout: 3000}, async t => {
  const h = makeHarness(t, {stopTimeoutMs: 2500});
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  h.activity.pause = ms => { waiting.resolve(ms); return release.promise; };
  h.queue.state.lastEscAt = -500;
  h.seedDeliveredTurn('old-turn', 'old', 'old');
  const stopping = h.activity.cancel();
  await Promise.race([waiting.promise, stopping]);
  assert.equal(await waiting.promise, 1500);
  h.seedDeliveredTurn('new-turn', 'new', 'new');
  await stopping;
  release.resolve();
  assert.deepEqual(h.writes, []);
  assert.equal(h.activity.active.id, 'new-turn');
});

test('clearDraft waits for a slow Ctrl+U echo before falling back to Backspace', async t => {
  const h = makeHarness(t, {
    initialLines: frameSingleLine('draft'),
    echoOverride: ({time, writes, lines}) => ({lines: writes.length && time >= 150 ? frameEmpty() : lines}),
  });
  assert.equal((await h.queue.clearDraft({lines: h.getLines()})).cleared, true);
  assert.deepEqual(h.writes, [{data: '\x15', time: 0}]);
});

test('C1 lease held during clear and stop aborted produces zero clear writes and single result', async t => {
  let releaseLease, leaseEntered;
  const leaseLocked = new Promise(resolve => { leaseEntered = resolve; });
  const leaseGate = new Promise(resolve => { releaseLease = resolve; });
  let holder = null;

  const h = makeHarness(t, {
    initialLines: frameSingleLine('都同意'),
    onWrite: (data, {setLines}) => {
      if (data === '\x15') setLines(frameEmpty(true));
    },
  });

  h.seedDeliveredTurn('turn-c1', '都同意');
  holder = withTerminalLease(h.directory, 'terminal-s2', async () => {
    leaseEntered();
    await leaseGate;
  });
  await leaseLocked;

  const cancelling = h.activity.cancel();
  void cancelling.catch(() => {});
  try {
    await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-c1', 'cancelled']]);
    await h.activity.close();
  } finally {
    releaseLease();
    await holder;
  }
  await cancelling;

  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-c1', 'cancelled']]);
});

test('C2 inputInvalidated true before clear produces zero clear writes', async t => {
  let invalidated = false;
  let inspectCalls = 0;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    inputInvalidated: () => invalidated,
    inspectOverride: ({lines}) => {
      inspectCalls += 1;
      if (inspectCalls >= 3) invalidated = true;
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameSingleLine('都同意'));
      else if (data === '\x15') setLines(frameEmpty(true));
    },
  });

  h.seedDeliveredTurn('turn-c2', '都同意');
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-c2', 'cancelled']]);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

test('C3 non-formal cancel on idle draft frame keeps exact c85e558 write sequence and notice', async t => {
  const h = makeHarness(t, {
    formal: false,
    windowMs: 30,
    initialLines: frameSingleLine('都同意'),
  });

  h.seedDeliveredTurn('turn-c3', '都同意');
  await h.activity.cancel();
  await new Promise(r => setTimeout(r, 80));

  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-c3', 'cancelled']]);
  assert.deepEqual(h.notices(), ['当前无法确认可以安全停止。请检查终端或稍后再试。']);
});

test('D late Stop hook and interruption record after withdraw recognition produce single result and single closeCards', async t => {
  let lateFired = false;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    echoOverride: ({lines}) => {
      if (!lateFired) {
        lateFired = true;
        h.activity.hook({hook_event_name: 'Stop'});
        h.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}});
      }
      return {lines};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameSingleLine('都同意'));
      else if (data === '\x15') setLines(frameEmpty(true));
    },
  });

  h.seedDeliveredTurn('turn-d1', '都同意');
  await h.activity.cancel();

  assert.equal(lateFired, true);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-d1', 'cancelled']]);
  assert.equal(h.getCloseCardsCalls(), 1);
  assert.deepEqual(h.notices(), [P1_NOTICE]);
});

test('D2 late interruption record arriving during second withdraw inspect suppresses duplicate result and clear', async t => {
  let inspectCount = 0;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    inspectOverride: ({lines}) => {
      inspectCount += 1;
      if (inspectCount === 3) {
        h.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}});
      }
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameSingleLine('都同意'));
      else if (data === '\x15') setLines(frameEmpty(true));
    },
  });

  h.seedDeliveredTurn('turn-d2', '都同意');
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-d2', 'cancelled']]);
  assert.equal(h.getCloseCardsCalls(), 1);
  assert.deepEqual(h.notices(), ['终端本轮已中断']);
});

test('R1 changed draft to shorter substring before first clear produces zero clear writes', async t => {
  const original = '请保留草稿';
  const replacement = '草稿';
  const h = makeHarness(t, {
    initialLines: frameSingleLine(original),
    echoOverride: ({lines, writes}) => ({lines: writes.length ? lines : frameSingleLine(replacement)}),
    onWrite: (data, {setLines}) => { if (data === '\x15') setLines(frameEmpty(true)); },
  });

  h.seedDeliveredTurn('turn-r1', original);
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), []);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-r1', 'cancelled']]);
});

test('R1b draft shortened to substring between steps without any key write stops with zero further writes', async t => {
  const body = '第一行内容比较短\n第二行：天空为什么是蓝色\n第三行：请简短回答';
  let echoCalls = 0;
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    echoOverride: ({lines}) => {
      echoCalls += 1;
      if (echoCalls === 3) {
        return {lines: frameThreeLines(['第一行内容比较短', '蓝色'])};
      }
      return {lines};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') setLines(frameThreeLines());
      else if (data === '\x15') setLines(frameThreeLines(['第一行内容比较短', '第二行：天空为什么是蓝色']));
    },
  });

  h.seedDeliveredTurn('turn-r1b', body);
  await h.activity.cancel();

  assert.deepEqual(h.writes.map(w => w.data), ['\x1b', '\x15']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-r1b', 'cancelled']]);
});

test('R2a new turn enqueue and open while clear awaits first echo keeps queue paused and finishes clearing', async t => {
  let enter, unblock;
  const entered = new Promise(r => { enter = r; });
  const blocked = new Promise(r => { unblock = r; });
  let firstEcho = true;
  const h = makeHarness(t, {
    initialLines: frameSingleLine('原消息'),
    echoOverride: async ({lines}) => {
      if (firstEcho) {
        firstEcho = false;
        enter();
        await blocked;
      }
      return {lines};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x15') setLines(frameEmpty(true));
      else if (data.startsWith('\x1b[200~')) setLines(frameSingleLine('马上发送下一条'));
    },
  });

  h.seedDeliveredTurn('old', '原消息');
  const cancel = h.activity.cancel();
  await entered;
  const duplicate = h.activity.cancel();
  const entries = h.queue.enqueue({prompt: [{type: 'text', text: '马上发送下一条'}], messageId: 'rw1-new'}, 'new');
  h.activity.open('new', entries);
  const pausedDuringOpen = h.queue.paused;
  unblock();
  await Promise.all([cancel, duplicate]);

  assert.equal(pausedDuringOpen, true);
  assert.equal(h.queue.paused, false);
  assert.deepEqual(h.writes.map(w => w.data), ['\x15']);
  assert.equal(terminalState({lines: h.getLines()}).reason, 'ready');
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['old', 'cancelled']]);
  assert.equal(h.getCloseCardsCalls(), 1);
  assert.equal(h.activity.active?.id, 'new');

  await h.queue.step();
  assert.deepEqual(h.writes.map(w => w.data), ['\x15', paste('马上发送下一条'), '\r']);
  assert.equal(entries[0].state, 'verifying');
});

test('R2b new turn open mid-clear during three-line draft keeps queue paused until box is empty', async t => {
  const body = '第一行内容比较短\n第二行：天空为什么是蓝色\n第三行：请简短回答';
  let stage = 'l3';
  let openedMidClear = false;
  let pausedAtMidOpen = null;
  let nextEntries = null;
  const h = makeHarness(t, {
    initialLines: frameThreeLines(),
    echoOverride: ({lines}) => {
      if (!openedMidClear && stage === 'l2-stuck') {
        openedMidClear = true;
        nextEntries = h.queue.enqueue({prompt: [{type: 'text', text: '中途新消息'}], messageId: 'rw1-mid'}, 'new-mid');
        h.activity.open('new-mid', nextEntries);
        pausedAtMidOpen = h.queue.paused;
      }
      return {lines};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x15') {
        if (stage === 'l3') { stage = 'l2-stuck'; setLines(frameThreeLines(['第一行内容比较短', '第二行：天空为什么是蓝色'])); }
        else if (stage === 'l2-bs') { stage = 'l1-bs'; setLines(frameSingleLine('第一行内容比较短')); }
        else if (stage === 'l1-bs') { stage = 'empty'; setLines(frameEmpty(true)); }
      } else if (data === '\x7f') {
        if (stage === 'l2-stuck') { stage = 'l2-bs'; setLines(frameThreeLines(['第一行内容比较短', '第二行：天空为什么是蓝'])); }
      } else if (data.startsWith('\x1b[200~')) {
        setLines(frameSingleLine('中途新消息'));
      }
    },
  });

  h.seedDeliveredTurn('old-3l', body);
  await h.activity.cancel();

  assert.equal(openedMidClear, true);
  assert.equal(pausedAtMidOpen, true);
  assert.equal(h.queue.paused, false);
  assert.equal(terminalState({lines: h.getLines()}).reason, 'ready');
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['old-3l', 'cancelled']]);
  assert.equal(h.activity.active?.id, 'new-mid');

  await h.queue.step();
  assert.deepEqual(h.writes.slice(-2).map(w => w.data), [paste('中途新消息'), '\r']);
  assert.equal(nextEntries[0].state, 'verifying');
});

test('R3 slow fake-clock post-Esc inspect crossing 1500ms discards stale frame and follows fixed cadence', async t => {
  const starts = [];
  let esc = false;
  const h = makeHarness(t, {
    inspectOverride: ({time}) => {
      if (!esc) {
        const busy = frameBusy();
        return {...terminalState({lines: busy, present: true}), lines: busy, sessionId: 'session-1', transcriptPath: h.transcriptPath};
      }
      starts.push(time);
      h.advance(800);
      const draft = frameSingleLine('原消息');
      return {...terminalState({lines: draft, present: true}), lines: draft, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: data => { if (data === '\x1b') esc = true; },
    stopTimeoutMs: 350,
  });

  h.seedDeliveredTurn('turn-r3', '原消息');
  const code = await h.activity.cancel().catch(e => e.code);

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(starts, [100, 900]);
});

test('R3b real delayed inspect calls cannot accept withdrawal past 1500ms or after 2s', async t => {
  const starts = [];
  let escAt;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    inspectOverride: async ({lines}) => {
      const wasBusy = escAt === undefined;
      if (!wasBusy) starts.push(Math.round(performance.now() - escAt));
      await sleep(wasBusy ? 350 : 800);
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        escAt = performance.now();
        setLines(frameSingleLine('原消息'));
      } else if (data === '\x15') {
        setLines(frameEmpty(true));
      }
    },
    stopTimeoutMs: 2400,
  });
  h.activity.now = () => performance.now();
  h.activity.pause = sleep;

  h.seedDeliveredTurn('turn-r3b', '原消息');
  const code = await h.activity.cancel().catch(e => e.code);

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.ok(starts.length >= 2 && starts[1] - starts[0] < 900, 'second sample must not add extra 100ms sleep after 800ms inspect: ' + JSON.stringify(starts));
});

test('R3c hung post-Esc inspect exits at 1500ms cutoff and lets late Stop hook confirm with zero Ctrl+U', async t => {
  let esc = false;
  let postCalls = 0;
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const h = makeHarness(t, {
    initialLines: frameBusy(),
    inspectOverride: async () => {
      if (!esc) {
        const busy = frameBusy();
        return {...terminalState({lines: busy, present: true}), lines: busy, sessionId: 'session-1', transcriptPath: h.transcriptPath};
      }
      postCalls += 1;
      await new Promise(() => {});
    },
    onWrite: data => { if (data === '\x1b') esc = true; },
    stopTimeoutMs: 4000,
  });
  h.activity.now = () => performance.now();
  h.activity.pause = sleep;

  h.seedDeliveredTurn('turn-r3c', '原消息');
  const started = performance.now();
  const cancelling = h.activity.cancel();
  setTimeout(() => h.activity.hook({hook_event_name: 'Stop'}), 1650);
  await cancelling;
  const elapsed = performance.now() - started;

  assert.equal(postCalls, 1);
  assert.ok(elapsed >= 1500 && elapsed < 2500, 'should confirm promptly via late Stop hook after 1500ms cutoff: ' + elapsed);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['turn-r3c', 'end_turn']]);
});

function makeHandoffHarness(t) {
  let enter, release;
  const entered = new Promise(r => { enter = r; });
  const gate = new Promise(r => { release = r; });
  const h = makeHarness(t, {
    initialLines: frameSingleLine('上一轮'),
    echoOverride: async ({lines}) => {
      enter();
      await gate;
      return {lines};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x15') setLines(frameEmpty(true));
      else if (data === paste('下一轮尚未提交')) setLines(frameSingleLine('下一轮尚未提交'));
    },
  });
  h.seedDeliveredTurn('old', '上一轮');
  const oldStop = h.activity.cancel();
  const openNew = (turnId = 'new', text = '下一轮尚未提交') => {
    const entries = h.queue.enqueue({prompt: [{type: 'text', text}], messageId: turnId}, turnId);
    h.activity.open(turnId, entries);
    return entries[0];
  };
  return {h, oldStop, openNew, entered, release};
}

test('N1 cancel after new turn opens during old clear stops new turn before paste and CR', async t => {
  const {h, oldStop, openNew, entered, release} = makeHandoffHarness(t);
  await entered;
  const entry = openNew();
  const newStop = h.activity.cancel();
  const pausedDuringOldClear = h.queue.paused;
  release();
  await Promise.all([oldStop, newStop]);
  await h.queue.step();

  assert.equal(pausedDuringOldClear, true);
  assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['old', 'cancelled'], ['new', 'cancelled']]);
  assert.equal(entry.state, 'cancelled');
  assert.deepEqual(h.writes.map(w => w.data), ['\x15']);
  assert.equal(h.activity.active, null);
  assert.equal(h.queue.paused, false);
});

test('N2 late interruption record during old clear does not cancel newly opened unwritten turn', async t => {
  const {h, oldStop, openNew, entered, release} = makeHandoffHarness(t);
  await entered;
  const entry = openNew();
  h.activity.record({type: 'user', message: {content: '[Request interrupted by user]'}});
  const during = {
    results: h.results.map(r => [r.id, r.stopReason]),
    active: h.activity.active?.id,
    paused: h.queue.paused,
    closes: h.getCloseCardsCalls(),
    entryState: entry.state,
  };
  release();
  await oldStop;
  await h.queue.step();

  assert.deepEqual(during, {
    results: [['old', 'cancelled']],
    active: 'new',
    paused: true,
    closes: 1,
    entryState: 'queued',
  });
  assert.deepEqual(h.writes.map(w => w.data), ['\x15', paste('下一轮尚未提交'), '\r']);
  assert.equal(entry.state, 'verifying');
  assert.equal(h.activity.active?.id, 'new');
});

test('N2b late Stop and StopFailure hooks during old clear do not poison newly opened unwritten turn', async t => {
  {
    const {h, oldStop, openNew, entered, release} = makeHandoffHarness(t);
    await entered;
    const entry = openNew('new-stop', '下一轮尚未提交');
    h.activity.hook({hook_event_name: 'Stop'});
    assert.equal(h.activity.active?.pendingTerminalHook, undefined);
    release();
    await oldStop;
    await h.queue.step();
    entry.state = 'delivered';
    h.activity.checkDelivery();

    assert.equal(h.activity.active?.id, 'new-stop');
    assert.deepEqual(h.results.map(r => [r.id, r.stopReason]), [['old', 'cancelled']]);
    assert.equal(h.failures.length, 0);
  }
  {
    const {h, oldStop, openNew, entered, release} = makeHandoffHarness(t);
    await entered;
    const entry = openNew('new-fail', '下一轮尚未提交');
    h.activity.hook({hook_event_name: 'StopFailure', error: 'stale failure'});
    assert.equal(h.activity.active?.pendingTerminalHook, undefined);
    release();
    await oldStop;
    await h.queue.step();
    entry.state = 'delivered';
    h.activity.checkDelivery();

    assert.equal(h.activity.active?.id, 'new-fail');
    assert.equal(h.failures.length, 0);
    h.activity.hook({hook_event_name: 'StopFailure', error: 'real failure'});
    assert.equal(h.failures.length, 1);
    assert.equal(h.failures[0].id, 'new-fail');
    assert.equal(h.failures[0].err.type, 'StopFailure');
  }
});

test('T1 fake-clock slow pre-Esc and post-Esc captures honor 2s cancel-to-result deadline', async t => {
  const starts = [];
  let escAt;
  const h = makeHarness(t, {
    inspectOverride: ({time, lines}) => {
      if (escAt === undefined) {
        h.advance(720);
        const busy = frameBusy();
        return {...terminalState({lines: busy, present: true}), lines: busy, sessionId: 'session-1', transcriptPath: h.transcriptPath};
      }
      starts.push(time - escAt);
      h.advance(650);
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {time, setLines}) => {
      if (data === '\x1b') {
        escAt = time;
        setLines(frameSingleLine('原消息'));
      } else if (data === '\x15') {
        setLines(frameEmpty(true));
      }
    },
    stopTimeoutMs: 400,
  });

  h.seedDeliveredTurn('turn-t1', '原消息');
  const started = h.now();
  const code = await h.activity.cancel().catch(e => e.code);
  const afterCancel = h.results[0]?.time - started;

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.ok(!h.results.length || afterCancel <= 2000, 'accepted withdrawal after ' + afterCancel + ' ms');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
});

test('T1-real real-timer slow captures cannot accept withdrawal past 2s from cancel', async t => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  let escAt, resultAt;
  const h = makeHarness(t, {
    inspectOverride: async ({lines}) => {
      const afterEsc = escAt !== undefined;
      await sleep(afterEsc ? 625 : 825);
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        escAt = performance.now();
        setLines(frameSingleLine('原消息'));
      } else if (data === '\x15') {
        setLines(frameEmpty(true));
      }
    },
    stopTimeoutMs: 2600,
  });
  h.activity.now = () => performance.now();
  h.activity.pause = sleep;
  const origResult = h.activity.result;
  h.activity.result = (...args) => { resultAt = performance.now(); return origResult(...args); };

  h.seedDeliveredTurn('turn-t1-real', '原消息');
  const start = performance.now();
  const code = await h.activity.cancel().catch(e => e.code);
  const afterCancel = resultAt === undefined ? undefined : Math.round(resultAt - start);

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.ok(!h.results.length || afterCancel <= 2000, 'accepted withdrawal after ' + afterCancel + ' ms');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
});

test('T1c P1 rejects slow post-Esc capture pairs exceeding 100ms even inside 1500ms window', async t => {
  let esc = false;
  const h = makeHarness(t, {
    inspectOverride: ({lines}) => {
      if (!esc) {
        const busy = frameBusy();
        return {...terminalState({lines: busy, present: true}), lines: busy, sessionId: 'session-1', transcriptPath: h.transcriptPath};
      }
      h.advance(150);
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    onWrite: (data, {setLines}) => {
      if (data === '\x1b') {
        esc = true;
        setLines(frameSingleLine('原消息'));
      } else if (data === '\x15') {
        setLines(frameEmpty(true));
      }
    },
    stopTimeoutMs: 400,
  });

  h.seedDeliveredTurn('turn-t1c', '原消息');
  const code = await h.activity.cancel().catch(e => e.code);

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes.map(w => w.data), ['\x1b']);
});

test('T2 fake-clock P2 rejects idle captures spaced more than 100ms apart', async t => {
  const starts = [];
  const h = makeHarness(t, {
    initialLines: frameEmpty(),
    inspectOverride: ({time, lines}) => {
      starts.push(time);
      h.advance(125);
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    stopTimeoutMs: 400,
  });

  h.seedDeliveredTurn('turn-t2', '原消息');
  const code = await h.activity.cancel().catch(e => e.code);

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.ok(!h.results.length || starts.some((time, i) => i > 0 && time - starts[i - 1] <= 100), 'idle success with no qualifying sample interval');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes, []);
});

test('T2-real real-timer P2 rejects 125ms-spaced idle captures', async t => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const starts = [];
  const h = makeHarness(t, {
    initialLines: frameEmpty(),
    inspectOverride: async ({lines}) => {
      starts.push(performance.now());
      await sleep(125);
      return {...terminalState({lines, present: true}), lines, sessionId: 'session-1', transcriptPath: h.transcriptPath};
    },
    stopTimeoutMs: 1200,
  });
  h.activity.now = () => performance.now();
  h.activity.pause = sleep;

  h.seedDeliveredTurn('turn-t2-real', '原消息');
  const code = await h.activity.cancel().catch(e => e.code);

  assert.equal(code, 'STOP_UNCONFIRMED');
  assert.ok(!h.results.length || starts.some((time, i) => i > 0 && time - starts[i - 1] <= 100), 'idle success with no qualifying sample interval');
  assert.deepEqual(h.results, []);
  assert.deepEqual(h.writes, []);
});

const keys=h=>h.writes.map(w=>w.data);
const pairs=h=>h.results.map(({id,stopReason})=>[id,stopReason]);
const frame=lines=>({...terminalState({lines}),lines});

test('Q1 P1 accepts two withdrawn captures whose sample times are 80ms apart',async t=>{
  const intervals=[];
  let escAt;
  const h=makeHarness(t,{
    initialLines:frameBusy(),
    inspectOverride:({time,lines})=>{
      if(escAt===undefined)return frame(lines);
      const snapshot=frame(lines);
      h.advance(30);
      intervals.push([time-escAt,h.now()-escAt]);
      return snapshot;
    },
    onWrite:(data,{time,setLines})=>{
      if(data==='\x1b'){escAt=time;setLines(frameSingleLine('原消息'));}
      if(data==='\x15')setLines(frameEmpty());
    },
    stopTimeoutMs:450,
  });
  h.seedDeliveredTurn('old','原消息');
  const error=await h.activity.cancel().catch(error=>error.code);
  const actual={results:pairs(h),writes:keys(h)};
  console.log('Q1',JSON.stringify({intervals,error,...actual}));
  assert.deepEqual(actual,{results:[['old','cancelled']],writes:['\x1b','\x15']});
});

test('Q2 P2 accepts already idle captures whose sample times are 80ms apart',async t=>{
  const intervals=[];
  const h=makeHarness(t,{
    initialLines:frameEmpty(),
    inspectOverride:({time,lines})=>{
      const snapshot=frame(lines);
      h.advance(30);
      intervals.push([time,h.now()]);
      return snapshot;
    },
    stopTimeoutMs:450,
  });
  h.seedDeliveredTurn('old','原消息');
  const error=await h.activity.cancel().catch(error=>error.code);
  const actual={results:pairs(h),writes:keys(h)};
  console.log('Q2',JSON.stringify({intervals,error,...actual}));
  assert.deepEqual(actual,{results:[['old','cancelled']],writes:[]});
});

test('Q3 late old interruption while the next message is only pasted must not cancel the next turn',async t=>{
  let injected=false,during;
  const body='新的消息，还没回车';
  const h=makeHarness(t,{
    initialLines:frameSingleLine('原消息'),
    echoOverride:({lines,writes})=>{
      if(!injected&&writes.at(-1)?.data===paste(body)){
        injected=true;
        const before=keys(h);
        const pending=h.activity.active?.id;
        h.activity.record({type:'user',uuid:'late-old-interruption',sessionId:'session-1',message:{content:'[Request interrupted by user]'}});
        during={before,pending,after:h.activity.active?.id,results:pairs(h)};
      }
      return {lines};
    },
    onWrite:(data,{setLines})=>{
      if(data==='\x15')setLines(frameEmpty());
      else if(data===paste(body))setLines(frameSingleLine(body));
    },
  });
  h.seedDeliveredTurn('old','原消息');
  await h.activity.cancel();
  const entries=h.queue.enqueue({prompt:[{type:'text',text:body}],messageId:'new'},'new');
  h.activity.open('new',entries);
  await h.queue.step();
  console.log('Q3',JSON.stringify({injected,during,writes:keys(h),results:pairs(h),state:entries[0].state}));
  assert.equal(injected,true);
  assert.deepEqual(during,{before:['\x15',paste(body)],pending:'new',after:'new',results:[['old','cancelled']]});
});

test('Q4 real-timer P1 accepts moderate RPC latency when the real captured frames are adequately spaced',async t=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const intervals=[];
  let escAt;
  const h=makeHarness(t,{
    initialLines:frameBusy(),
    inspectOverride:async ({lines})=>{
      const snapshot=frame(lines);
      if(escAt===undefined)return snapshot;
      const observedAt=performance.now();
      await sleep(40);
      intervals.push([Math.round(observedAt-escAt),Math.round(performance.now()-escAt)]);
      return snapshot;
    },
    onWrite:(data,{setLines})=>{
      if(data==='\x1b'){escAt=performance.now();setLines(frameSingleLine('原消息'));}
      if(data==='\x15')setLines(frameEmpty());
    },
    stopTimeoutMs:2300,
  });
  h.activity.now=()=>performance.now();
  h.activity.pause=sleep;
  h.seedDeliveredTurn('old','原消息');
  const error=await h.activity.cancel().catch(error=>error.code);
  const actual={results:pairs(h),writes:keys(h)};
  console.log('Q4',JSON.stringify({intervals,error,...actual}));
  assert.ok(intervals.some(([at],i)=>i>0&&at-intervals[i-1][0]<=100),'fixture must contain a valid pair');
  assert.deepEqual(actual,{results:[['old','cancelled']],writes:['\x1b','\x15']});
});

test('Q5 idle snapshots observed only 15ms apart must not settle the running turn',async t=>{
  const observations=[];
  let esc=false;
  const h=makeHarness(t,{
    initialLines:frameBusy(),
    inspectOverride:({time})=>{
      h.advance(observations.length===0?55:10);
      const at=h.now();
      const inIdleFlicker=at>=50&&at<90;
      observations.push({start:time,observed:at,display:inIdleFlicker?'idle':'busy'});
      return frame(inIdleFlicker?frameEmpty():frameBusy());
    },
    onWrite:data=>{
      if(data==='\x1b'){
        esc=true;
        h.activity.record({type:'user',message:{content:'[Request interrupted by user]'}});
      }
    },
    stopTimeoutMs:600,
  });
  h.seedDeliveredTurn('old','原消息');
  await h.activity.cancel();
  console.log('Q5',JSON.stringify({observations,esc,results:pairs(h),writes:keys(h),notices:h.notices()}));
  assert.deepEqual(keys(h),['\x1b'],'two actual idle observations less than 50ms apart must not trigger idle fallback');
  assert.deepEqual(pairs(h),[['old','cancelled']]);
  assert.deepEqual(h.notices(),['终端本轮已中断']);
});

test('Q5-real uneven RPC latency must not compress the observed idle gap below 50ms',async t=>{
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const observations=[];
  let firstIdleAt;
  const epoch=performance.now();
  const h=makeHarness(t,{
    initialLines:frameBusy(),
    inspectOverride:async ()=>{
      const start=performance.now();
      await sleep(observations.length===0?64:1);
      const observed=performance.now();
      firstIdleAt??=observed;
      const idle=observed-firstIdleAt<30;
      observations.push({start:Math.round(start-epoch),observed:Math.round(observed-epoch),display:idle?'idle':'busy'});
      return frame(idle?frameEmpty():frameBusy());
    },
    onWrite:data=>{if(data==='\x1b')h.activity.record({type:'user',message:{content:'[Request interrupted by user]'}});},
    stopTimeoutMs:800,
  });
  h.activity.now=()=>performance.now();
  h.activity.pause=sleep;
  h.seedDeliveredTurn('old','原消息');
  await h.activity.cancel();
  console.log('Q5-real',JSON.stringify({observations,results:pairs(h),writes:keys(h),notices:h.notices()}));
  assert.deepEqual(keys(h),['\x1b']);
  assert.deepEqual(h.notices(),['终端本轮已中断']);
});

test('Q5-pos asymmetric 55ms+10ms+10ms sustained idle rejects the 15ms return gap, re-anchors, then settles with zero Esc',async t=>{
  const observations=[];
  const h=makeHarness(t,{
    initialLines:frameEmpty(),
    inspectOverride:({time,lines})=>{
      h.advance(observations.length===0?55:10);
      observations.push([time,h.now()]);
      return frame(lines);
    },
    stopTimeoutMs:600,
  });
  h.seedDeliveredTurn('old','原消息');
  await h.activity.cancel();
  console.log('Q5-pos',JSON.stringify({observations,results:pairs(h),writes:keys(h),notices:h.notices()}));
  assert.deepEqual(observations,[[0,55],[60,70],[120,130]]);
  assert.deepEqual(keys(h),[]);
  assert.deepEqual(pairs(h),[['old','cancelled']]);
  assert.deepEqual(h.notices(),[P2_EMPTY_NOTICE]);
});
