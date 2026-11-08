import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Takeover, STATES, FAILURE_NOTICE, StaleEpochError, blocksHiddenOwner,
  blocksDelivery, allowsHiddenStart, RESTORED_NOTICE, validateTerminalInput } from '../../stage/terminal-chat/takeover.mjs';
import { JsonTakeoverStore, withTakeoverLease } from '../../stage/terminal-chat/takeover-json-store.mjs';

test('M5-3f R2-M2 takeOver resumes done/pendingVisibleExit after process loss with delivery closed',async t=>{
 const f=fixture(t);const restore=cutStore(f,r=>r.state==='switched');
 await assert.rejects(()=>f.machine.takeOver(f.input),/process\/storage loss/);restore();f.world.registration.ended=true;f.world.registration.processExited=true;
 const restoreExit=cutStore(f,r=>r.state==='done'&&r.pendingVisibleExit===true);
 await assert.rejects(()=>new Takeover(f.deps).recover(source.acpSessionId),/process\/storage loss/);restoreExit();
 const checkpoint=f.store.read(source.acpSessionId);assert.equal(checkpoint.state,'done');assert.equal(checkpoint.pendingVisibleExit,true);assert.equal(blocksDelivery(checkpoint),true);
 const result=await new Takeover(f.deps).takeOver(f.input);assert.equal(result.visibleExited,true);assert.equal(result.pendingVisibleExit,false);assert.equal(blocksDelivery(result),true);
});

const source = {
  acpSessionId: 'terminal-acp', agentId: 'agent-1', sessionId: '11111111-1111-4111-8111-111111111111',
  terminalId: 'hidden-1', runId: 'old-run', workspaceId: 'project-workspace',
  terminalWorkspaceId: 'background-workspace', cwd: 'D:\\project',
  program: 'C:\\bin\\claude.exe', effectiveArgs: ['--model', 'opus', '--effort', 'high'],
  effectiveOptions: { model: 'opus', effort: 'high', mode: 'default' },
};

function fixture(t, { file = ':memory:', busy = false, cards = [], fault, timeout = false } = {}) {
  const directory = file === ':memory:' ? fs.mkdtempSync(path.join(import.meta.dirname, '.test-')) : file;
  const store = new JsonTakeoverStore(directory);
  if (file === ':memory:') t.after(() => { assert.equal(path.dirname(directory), import.meta.dirname); fs.rmSync(directory, {recursive:true,force:true}); });
  let now = 1000, count = 0;
  const world = {
    events: [], raw: [], receipts: new Map(), cards: [...cards], paused: false, suppressed: false,
    old: { terminalId: source.terminalId, runId: source.runId, sessionId: source.sessionId,
      present: true, ended: false, processExited: false, busy, ready: !busy, promptEmpty: true, menu: false },
    target: null, binding: { ...source }, registration: null,
    queue: { entries: [{ id: 'q1', state: 'queued' }, { id: 'd1', state: 'delivered' }], recordMap: { uuid1: 'd1' } },
  };
  const deps = {
    store, id: () => `new-${++count}`,
    clock: { now: () => now, sleep: async ms => { now += ms; } },
    queue: {}, cards: {}, terminal: {}, bindings: {}, owner: {},
  };
  const effect = (name, work) => async (ctx, value) => {
    world.raw.push({name, value: structuredClone(value), operationId:ctx.operationId});
    await ctx.assertCurrent();
    world.events.push({ name, value: structuredClone(value), epoch: ctx.epoch, operationId: ctx.operationId });
    if (fault?.(name, 'before')) throw new Error(`fault:${name}:before`);
    const result = await work(value);
    world.receipts.set(ctx.operationId, result ?? null);
    if (fault?.(name, 'after')) throw new Error(`fault:${name}:after`);
    return result ?? null;
  };
  deps.queue.pause = effect('pause', () => { world.paused = true; });
  deps.queue.release = effect('release', value => {
    assert.ok(world.binding.terminalVisible || ['hidden-restart','restore-in-place'].includes(value.mode));
    assert.equal(value.preserveMessageIds, true);
    assert.equal(value.preserveRecordMap, true);
    assert.equal(value.resendWritten, false);
    if (value.cancelQueued) for (const e of world.queue.entries) if (e.state === 'queued') e.state = 'cancelled';
    world.paused = false;
  });
  deps.owner.setSuppressed = effect('suppress', ({ suppressed }) => { world.suppressed = suppressed; });
  deps.cards.read = async () => world.cards;
  deps.cards.invalidate = effect('invalidate', () => { world.cards = []; });
  deps.cards.reopenRun = effect('reopenRun', () => {});
  deps.terminal.inspect = async (ctx,{source:s}) => s.runId===world.old.runId ? structuredClone(world.old) : {terminalId:s.terminalId,runId:s.runId,sessionId:s.sessionId,present:true,ended:world.registration?.ended===true,processExited:world.registration?.processExited===true};
  deps.terminal.write = effect('write', ({ input }) => {
    assert.ok(world.paused && world.suppressed);
    if (input.kind === 'escape') { world.old.busy = false; world.old.ready = true; }
    if (input.kind === 'enter' && !timeout) world.old.ended = true;
  });
  deps.terminal.close = effect('close', () => { assert.ok(world.old.ended || world.old.processExited || !world.old.present); world.old.present = false; });
  deps.terminal.launch = effect('launch', spec => {
    assert.ok(world.paused && world.suppressed && !world.old.present);
    world.target = { terminalId: 'visible-1', runId: spec.runId, workspaceId: spec.workspaceId, cwd: spec.cwd, visible: true };
    world.registration = { v: 1, ...world.target, sessionId: source.sessionId, startId: 'start-1',
      managedAgentId: source.agentId, managedSessionId: source.acpSessionId, ended: false, terminalVisible: true };
    return world.target;
  });
  deps.terminal.closeRun = effect('closeRun', () => { world.target = null; world.registration = null; });
  deps.registration = { read: async (ctx, {target}) => target.runId === world.old.runId ? {v:1,...world.binding, workspaceId:world.binding.terminalWorkspaceId, startId:'hidden-start', managedAgentId:source.agentId, managedSessionId:source.acpSessionId} : structuredClone(world.registration) };
  deps.receipts = {read: async ctx => world.receipts.has(ctx.operationId) ? {status:'applied',value:structuredClone(world.receipts.get(ctx.operationId))} : {status:'absent'}};
  deps.bindings.read = async () => structuredClone(world.binding);
  deps.bindings.switch = effect('switch', ({ expected, next, registration }) => {
    assert.ok(world.target && registration.startId);
    assert.equal(world.binding.runId, expected.runId);
    assert.ok(world.suppressed);
    world.binding = structuredClone(next);
  });
  return { store, deps, world, machine: new Takeover(deps), input: structuredClone(source) };
}

test('normal: resume original session in visible project; commit only after registration; retain queue dedup', async t => {
  const f = fixture(t);
  const result = await f.machine.takeOver(f.input);
  assert.equal(result.state, 'done');
  assert.equal(f.world.binding.sessionId, source.sessionId);
  assert.equal(f.world.binding.terminalVisible, true);
  assert.equal(f.world.suppressed, true);
  assert.equal(f.world.paused, false);
  assert.deepEqual(f.world.queue.recordMap, { uuid1: 'd1' });
  const launch = f.world.events.find(e => e.name === 'launch').value;
  assert.deepEqual(launch.args, [...source.effectiveArgs, '--resume', source.sessionId]);
  assert.equal(launch.workspaceId, source.workspaceId);
  assert.equal(launch.visible, true);
  assert.deepEqual(f.world.events.filter(e => e.name === 'write').map(e => e.value.input),
    [{ kind: 'text', text: '/exit' }, { kind: 'enter' }]);
});

test('persist all required states in order; requested gates queue and owner before effects', async t => {
  const f = fixture(t), seen = [];
  const cas = f.store.compareAndSwap.bind(f.store);
  f.store.compareAndSwap = async (key, expected, next) => {
    const ok = await cas(key, expected, next);
    if (ok && seen.at(-1) !== next.state) seen.push(next.state);
    if (ok && next.state === 'requested') assert.ok(blocksDelivery(next) && blocksHiddenOwner(next));
    return ok;
  };
  const done = await f.machine.takeOver(f.input);
  assert.deepEqual(seen, STATES.filter(s => s !== 'failed'));
  assert.ok(blocksHiddenOwner(done));
  assert.equal(blocksDelivery(done), false);
});

test('busy terminal: Esc precedes /exit body and Enter, never writes to new terminal', async t => {
  const f = fixture(t, { busy: true });
  assert.equal((await f.machine.takeOver(f.input)).state, 'done');
  const writes = f.world.events.filter(e => e.name === 'write');
  assert.deepEqual(writes.map(e => e.value.input.kind), ['escape', 'text', 'enter']);
  assert.ok(writes.every(e => e.value.terminalId === source.terminalId && e.value.runId === source.runId));
});

test('pending cards invalidated before Esc/exit; late answers cannot reopen run', async t => {
  const f = fixture(t, { cards: [{ id: 'permission', state: 'pending' }] });
  assert.equal((await f.machine.takeOver(f.input)).state, 'done');
  const names = f.world.events.map(e => e.name);
  assert.ok(names.indexOf('invalidate') < names.indexOf('write'));
  assert.equal(f.world.events.find(e => e.name === 'invalidate').value.invalidateRun, true);
});

test('wait policy lets card settle without invalidation', async t => {
  const f = fixture(t, { cards: [{ id: 'question' }] });
  const sleep = f.deps.clock.sleep;
  f.deps.clock.sleep = async ms => { f.world.cards = []; await sleep(ms); };
  assert.equal((await f.machine.takeOver(f.input, { cardPolicy: 'wait' })).state, 'done');
  assert.equal(f.world.events.some(e => e.name === 'invalidate'), false);
});

test('card timeout fails closed, keeps original binding and exact retry notice', async t => {
  const f = fixture(t, { cards: [{ id: 'stuck' }] });
  const result = await f.machine.takeOver(f.input, { cardPolicy: 'wait', cardTimeoutMs: 200 });
  assert.equal(result.state, 'failed');
  assert.equal(result.resumeState, 'requested');
  assert.equal(result.failure.notice, RESTORED_NOTICE);
  assert.equal(f.world.binding.runId, source.runId);
  assert.equal(f.world.paused, false);
  assert.equal(f.world.suppressed, false);
  assert.equal(f.world.events.some(e => e.name === 'write'), false);
});

test('SessionEnd timeout never force-closes hidden terminal or switches binding', async t => {
  const f = fixture(t, { timeout: true });
  const result = await f.machine.takeOver(f.input, { stopTimeoutMs: 200 });
  assert.equal(result.state, 'failed');
  assert.match(result.failure.detail, /timed out/);
  assert.ok(f.world.old.present && f.world.paused);
  assert.equal(f.world.events.some(e => ['close', 'launch', 'switch'].includes(e.name)), false);
});

for (const receipt of ['ended', 'processExited', 'present']) {
  test(`stop accepts identity-checked ${receipt} receipt without /exit`, async t => {
    const f = fixture(t);
    f.world.old[receipt] = receipt !== 'present';
    assert.equal((await f.machine.takeOver(f.input)).state, 'done');
    assert.equal(f.world.events.some(e => e.name === 'write'), false);
  });
}

test('stop rejects another run/session receipt before writing or closing', async t => {
  const f = fixture(t);
  f.world.old.runId = 'foreign';
  const result = await f.machine.takeOver(f.input);
  assert.equal(result.state, 'failed');
  assert.equal(f.world.events.some(e => e.name === 'write' || e.name === 'close'), false);
});

test('registration timeout preserves old session and allows explicit hidden-restart handoff', async t => {
  const f = fixture(t);
  f.deps.registration.read = async () => null;
  const result = await f.machine.takeOver(f.input, { registerTimeoutMs: 200 });
  assert.equal(result.state, 'failed');
  assert.equal(result.resumeState, 'launching');
  assert.equal(f.world.old.present, false);
  assert.equal(f.world.binding.sessionId, source.sessionId);
  assert.equal(f.world.binding.runId, source.runId);
  const handoff = await f.machine.prepareHiddenRestart(result.key, result.epoch);
  assert.ok(handoff.recovery.hiddenRestartReady);
  assert.equal(blocksHiddenOwner(handoff), true);
  assert.equal(allowsHiddenStart(handoff, {explicitRestart:true}), true);
  assert.equal(blocksDelivery(handoff), true);
  assert.equal(f.world.target, null);
  assert.equal(f.world.suppressed, false);
  assert.equal(f.world.paused, true);
  const names = f.world.events.map(e => e.name);
  assert.ok(names.indexOf('closeRun') < names.lastIndexOf('suppress'));
  await assert.rejects(() => f.machine.recover(result.key), /handoff/);
});

for (const field of ['terminalId', 'runId', 'sessionId', 'workspaceId', 'cwd', 'startId', 'managedAgentId', 'managedSessionId', 'v', 'ended']) {
  test(`registration mismatch ${field} cannot change binding`, async t => {
    const f = fixture(t), read = f.deps.registration.read;
    f.deps.registration.read = async (ctx, arg) => {
      const reg = await read(ctx, arg);
      reg[field] = field === 'v' ? 2 : field === 'ended' ? true : field === 'startId' ? '' : 'foreign';
      return reg;
    };
    const result = await f.machine.takeOver(f.input);
    assert.equal(result.state, 'failed');
    assert.equal(f.world.binding.runId, source.runId);
    assert.equal(f.world.events.some(e => e.name === 'switch'), false);
  });
}

test('revalidates SessionStart immediately before binding switch', async t => {
  const f = fixture(t), read = f.deps.registration.read;
  let n = 0;
  f.deps.registration.read = async (ctx, arg) => {
    const reg = await read(ctx, arg);
    if (++n > 1) reg.startId = 'changed-start';
    return reg;
  };
  const result = await f.machine.takeOver(f.input);
  assert.equal(result.resumeState, 'registered');
  assert.equal(f.world.events.some(e => e.name === 'switch'), false);
});

for (const name of ['pause', 'suppress', 'invalidate', 'write', 'close', 'launch', 'switch', 'release']) {
  for (const when of ['before', 'after']) {
    test(`${name} ${when}-effect failure: retry resumes without duplicate writes/launch/commit`, async t => {
      let fired = false;
      const f = fixture(t, { cards: [{ id: 'p' }], fault: (n, w) => {
        if (!fired && n === name && w === when) { fired = true; return true; }
      } });
      const failed = await f.machine.takeOver(f.input);
      assert.ok(fired);
      assert.equal(failed.state, 'failed');
      assert.equal(failed.source.sessionId, source.sessionId);
      assert.equal(blocksDelivery(failed), !failed.recovery?.inPlaceRestored);
      assert.equal(blocksHiddenOwner(failed), !failed.recovery?.inPlaceRestored);
      const done = await new Takeover(f.deps).takeOver(f.input);
      assert.equal(done.state, 'done');
      assert.ok(done.epoch > failed.epoch);
      // "before" attempts may repeat, but the external side effect is applied once.
      assert.equal([...f.world.receipts.keys()].filter(k => k.endsWith(':launch')).length, 1);
      assert.equal([...f.world.receipts.keys()].filter(k => k.endsWith(':switch')).length, 1);
      assert.equal([...f.world.receipts.keys()].filter(k => k.endsWith(':exit-enter')).length, 1);
      assert.equal(f.world.binding.terminalVisible, true);
    });
  }
}

function cutStore(f, predicate) {
  let disconnected = false, cut = false;
  f.deps.store = {
    read: key => { if (disconnected) throw new Error('simulated process/storage loss'); return f.store.read(key); },
    compareAndSwap: async (key, old, row) => {
      if (disconnected) throw new Error('simulated process/storage loss');
      const ok = await f.store.compareAndSwap(key, old, row);
      if (ok && !cut && predicate(row)) {
        disconnected = cut = true;
        throw new Error('simulated process/storage loss');
      }
      return ok;
    },
  };
  return () => { assert.ok(cut, 'requested crash checkpoint was reached'); f.deps.store = f.store; };
}

for (const state of STATES.filter(s => !['failed', 'done'].includes(s))) {
  test(`restart from durable ${state} checkpoint with JSON reopen`, async t => {
    const dir = fs.mkdtempSync(path.join(import.meta.dirname, '.test-'));
    let f, reopened;
    t.after(() => {
      assert.ok(path.dirname(dir) === import.meta.dirname && path.basename(dir).startsWith('.test-'));
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const file = path.join(dir, 'state');
    f = fixture(t, { file });
    const restore = cutStore(f, row => row.state === state);
    f.machine = new Takeover(f.deps);
    await assert.rejects(() => f.machine.takeOver(f.input), /process\/storage loss/);
    restore();
    assert.equal(f.store.read(source.acpSessionId).state, state);
    reopened = new JsonTakeoverStore(file);
    f.deps.store = reopened;
    const done = await new Takeover(f.deps).recover(source.acpSessionId);
    assert.equal(done.state, 'done');
    assert.equal(done.epoch, 2);
    assert.equal(f.world.events.filter(e => e.name === 'launch').length, 1);
    assert.equal(f.world.events.filter(e => e.name === 'switch').length, 1);
  });
}

for (const name of ['pause', 'suppress', 'invalidate', 'escape', 'exit-text', 'exit-enter', 'close', 'launch', 'switch', 'release']) {
  for (const status of ['pending', 'done']) {
    test(`process loss after journal ${name}:${status}; idempotent adapter reconciliation`, async t => {
      const f = fixture(t, { busy: true, cards: [{ id: 'p' }] });
      const restore = cutStore(f, row => row.effects[['escape','exit-text','exit-enter'].includes(name) ? `1:${name}` : name]?.status === status);
      f.machine = new Takeover(f.deps);
      await assert.rejects(() => f.machine.takeOver(f.input), /process\/storage loss/);
      restore();
      const done = await new Takeover(f.deps).recover(source.acpSessionId);
      assert.equal(done.state, 'done');
      for (const suffix of ['escape', 'exit-text', 'exit-enter', 'launch', 'switch']) {
        assert.equal(f.world.events.filter(e => e.operationId.endsWith(`:${suffix}`)).length, 1);
      }
    });
  }
}

test('two concurrent /take-over requests from separate machines launch once', async t => {
  const f = fixture(t);
  const [a, b] = await Promise.all([f.machine.takeOver(f.input), new Takeover(f.deps).takeOver(f.input)]);
  assert.ok([a, b].some(r => r.state === 'done'));
  assert.equal(f.world.events.filter(e => e.name === 'launch').length, 1);
  assert.equal(f.world.events.filter(e => e.name === 'switch').length, 1);
  assert.equal((await f.machine.takeOver(f.input)).state, 'done');
  assert.equal(f.world.events.filter(e => e.name === 'launch').length, 1);
});

test('epoch replacement rejects delayed old-generation adapter write and store update', async t => {
  const f = fixture(t), pause = f.deps.queue.pause;
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  let first = true, oldContext;
  f.deps.queue.pause = async (ctx, value) => {
    if (first) {
      first = false; oldContext = ctx; entered(); await held;
      // This is the adapter's actual commit boundary, not only its entry check.
      await ctx.assertCurrent();
    }
    return pause(ctx, value);
  };
  const oldPromise = f.machine.takeOver(f.input);
  await started;
  const old = f.store.read(source.acpSessionId);
  const done = await new Takeover(f.deps).recover(source.acpSessionId, old.epoch);
  release();
  await assert.rejects(oldPromise, StaleEpochError);
  await assert.rejects(oldContext.assertCurrent, StaleEpochError);
  assert.equal(done.epoch, 2);
  assert.equal(await f.store.compareAndSwap(old.key, old, { ...old, revision: old.revision + 1, state: 'failed' }), false);
  assert.equal(f.store.read(old.key).state, 'done');
});

test('owner stays suppressed after successful takeover, including after another request/recovery', async t => {
  const f = fixture(t);
  const done = await f.machine.takeOver(f.input);
  await new Takeover(f.deps).recover(done.key);
  assert.ok(f.world.suppressed && blocksHiddenOwner(f.store.read(done.key)));
  assert.equal(f.world.events.some(e => e.name === 'suppress' && !e.value.suppressed), false);
});

for (const input of [
  { kind: 'key', key: 'Ctrl+C' }, { kind: 'text', text: '\x1b[A' }, { kind: 'text', text: '/exit\r' },
  { kind: 'enter', text: 'oops' }, { kind: 'escape', data: '\x03' }, { kind: 'text', text: '' },
]) {
  test(`terminal input rejects ${JSON.stringify(input)}`, () => assert.throws(() => validateTerminalInput(input)));
}

test('terminal input allows only clean body, Enter, Esc', () => {
  for (const input of [{ kind: 'text', text: '/exit' }, { kind: 'enter' }, { kind: 'escape' }]) {
    assert.deepEqual(validateTerminalInput(input), input);
  }
});

test('source conflict freezes without writing and options never use pending values', async t => {
  const f = fixture(t);
  f.input.pendingOptions = { effort: 'low' };
  f.world.binding.runId = 'foreign-run';
  const result = await f.machine.takeOver(f.input);
  assert.equal(result.state, 'failed');
  assert.equal(f.world.events.some(e => e.name === 'write'), false);
});

test('launch uses current effective args/options even if pending options changed', async t => {
  const f = fixture(t);
  f.input.pendingOptions = { effort: 'low', model: 'other' };
  const done = await f.machine.takeOver(f.input);
  assert.equal(done.state, 'done');
  assert.deepEqual(done.launch.effectiveOptions, source.effectiveOptions);
  assert.deepEqual(done.launch.args, [...source.effectiveArgs, '--resume', source.sessionId]);
});

for (const key of ['terminalId', 'runId', 'workspaceId', 'cwd', 'visible']) {
  test(`launch rejects mismatched ${key} before reading registration/commit`, async t => {
    const f = fixture(t), launch = f.deps.terminal.launch;
    f.deps.terminal.launch = async (ctx, value) => {
      const target = await launch(ctx, value);
      return { ...target, [key]: key === 'visible' ? false : key === 'terminalId' ? source.terminalId : 'foreign' };
    };
    const result = await f.machine.takeOver(f.input);
    assert.equal(result.state, 'failed');
    assert.equal(f.world.binding.runId, source.runId);
  });
}

for (const args of [['--resume=x'], ['--continue'], ['--session-id', 'x'], ['-r'], ['-c'], ['x\n/exit']]) {
  test(`invalid effective argv rejected before persistence: ${JSON.stringify(args)}`, async t => {
    const f = fixture(t);
    await assert.rejects(() => f.machine.takeOver({ ...f.input, effectiveArgs: args }), /effectiveArgs/);
    assert.equal(f.store.read(source.acpSessionId), null);
  });
}

test('failed visible launch -> hidden restart -> verified completion -> fresh /take-over', async t => {
  let fail = true;
  const f = fixture(t, { fault: name => name === 'launch' && fail });
  const failed = await f.machine.takeOver(f.input);
  const prepared = await f.machine.prepareHiddenRestart(failed.key, failed.epoch);
  const restored = { ...f.input, terminalId: 'hidden-2', runId: 'restored-run', terminalVisible: false };
  f.world.binding = structuredClone(restored);
  f.world.old = { terminalId: restored.terminalId, runId: restored.runId, sessionId: source.sessionId,
    present: true, ended: false, ready: true, busy: false, promptEmpty:true, menu:false };
  f.world.registration = { v: 1, ...restored, workspaceId: restored.terminalWorkspaceId,
    startId: 'restored-start', managedAgentId: restored.agentId, managedSessionId: restored.acpSessionId };
  const completed = await f.machine.completeHiddenRestart(prepared.key, prepared.epoch, restored);
  assert.ok(completed.recovery.hiddenRestartCompleted);
  assert.equal(blocksDelivery(completed), false);
  assert.equal(blocksHiddenOwner(completed), false);
  assert.equal(f.world.queue.entries[0].state, 'cancelled');
  assert.deepEqual(f.world.queue.recordMap, { uuid1: 'd1' });
  fail = false;
  const later = { ...restored, terminalId: 'hidden-3', runId: 'later-run' };
  f.world.binding = structuredClone(later);
  Object.assign(f.world.old, { terminalId: later.terminalId, runId: later.runId });
  const done = await f.machine.takeOver(later);
  assert.equal(done.state, 'done');
  assert.notEqual(done.operation, failed.operation);
  assert.ok(done.epoch > completed.epoch);
});

test('hidden restart completion rejects foreign registration without releasing queue', async t => {
  const f = fixture(t, { fault: name => name === 'launch' });
  const failed = await f.machine.takeOver(f.input);
  const prepared = await f.machine.prepareHiddenRestart(failed.key, failed.epoch);
  const restored = { ...f.input, runId: 'restored-run', terminalId: 'restored-terminal' };
  f.world.binding = structuredClone(restored);
  f.world.registration = { v: 1, ...restored, workspaceId: restored.terminalWorkspaceId,
    startId: 'restored-start', managedAgentId: 'foreign', managedSessionId: restored.acpSessionId };
  await assert.rejects(() => f.machine.completeHiddenRestart(prepared.key, prepared.epoch, restored), /registration mismatch/);
  assert.equal(f.world.paused, true);
});

test('rollback cleanup failure keeps durable owner gate; rerun handoff safely', async t => {
  let broken = true;
  const f = fixture(t, { fault: name => (name === 'launch' || name === 'closeRun') && broken });
  const failed = await f.machine.takeOver(f.input);
  await assert.rejects(() => f.machine.prepareHiddenRestart(failed.key, failed.epoch), /closeRun/);
  const interrupted = await f.machine.read(failed.key);
  assert.equal(interrupted.recovery.mode, 'preparing-hidden-restart');
  assert.ok(blocksHiddenOwner(interrupted));
  assert.equal(f.world.suppressed, true);
  await assert.rejects(() => f.machine.recover(failed.key), /handoff/);
  broken = false;
  const prepared = await f.machine.prepareHiddenRestart(failed.key, interrupted.epoch);
  assert.ok(prepared.recovery.hiddenRestartReady);
});

test('postcommit failure never advertises unsafe hidden restart or unsent guarantee', async t => {
  const f = fixture(t, { fault: name => name === 'release' });
  const result = await f.machine.takeOver(f.input);
  assert.equal(result.resumeState, 'switched');
  assert.equal(result.failure.mayRestartHidden, false);
  assert.notEqual(result.failure.notice, FAILURE_NOTICE);
  await assert.rejects(() => f.machine.prepareHiddenRestart(result.key, result.epoch), /committed/);
});

test('switched checkpoint recovery revalidates live run before releasing queue', async t => {
  const f = fixture(t);
  const restore = cutStore(f, row => row.state === 'switched');
  f.machine = new Takeover(f.deps);
  await assert.rejects(() => f.machine.takeOver(f.input), /process\/storage loss/);
  restore();
  f.world.registration.ended = true; f.world.registration.processExited = true;
  const result = await new Takeover(f.deps).recover(source.acpSessionId);
  assert.equal(result.state, 'done');
  assert.equal(result.visibleExited, true);
  assert.equal(f.world.paused, true);
  assert.equal(f.world.events.some(e => e.name === 'release'), false);
});

test('uncertain switch committed externally: hidden restart refused, recovery reconciles commit', async t => {
  let fired = false;
  const f = fixture(t, { fault: (name, when) => {
    if (!fired && name === 'switch' && when === 'after') { fired = true; return true; }
  } });
  const result = await f.machine.takeOver(f.input);
  assert.equal(result.resumeState, 'registered');
  assert.equal(f.world.binding.terminalVisible, true);
  await assert.rejects(() => f.machine.prepareHiddenRestart(result.key, result.epoch), /already changed/);
  // Rejected rollback must not prevent recovering the successful commit.
  const done = await new Takeover(f.deps).recover(result.key);
  assert.equal(done.state, 'done');
});

test('JSON CAS is fenced across instances and survives child exit, with no open handles', async t => {
  const dir=fs.mkdtempSync(path.join(import.meta.dirname,'.test-'));
  t.after(()=>{assert.equal(path.dirname(dir),import.meta.dirname);fs.rmSync(dir,{recursive:true,force:true});});
  const moduleURL=new URL('../../stage/terminal-chat/takeover-json-store.mjs',import.meta.url).href;
  const script=`import {JsonTakeoverStore} from ${JSON.stringify(moduleURL)};
    const s=new JsonTakeoverStore(${JSON.stringify(dir)});
    await s.compareAndSwap('terminal-k',null,{key:'terminal-k',epoch:1,revision:1,state:'requested'});
    process.exit(23);`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',script],{windowsHide:true,encoding:'utf8'});
  assert.equal(child.status,23,child.stderr);
  const a=new JsonTakeoverStore(dir),b=new JsonTakeoverStore(dir),old=a.read('terminal-k');
  const next={...old,epoch:2,revision:2,state:'frozen'};
  assert.equal(await a.compareAndSwap('terminal-k',old,next),true);
  assert.equal(await b.compareAndSwap('terminal-k',old,{...old,revision:2,state:'failed'}),false);
  assert.equal(b.read('terminal-k').state,'frozen');
  await assert.rejects(()=>b.compareAndSwap('terminal-k',next,{...next,epoch:1,revision:3}),/Invalid/);
});

test('I-1 timeout retries text/Enter under a new attempt, once per attempt', async t => {
  const f=fixture(t,{timeout:true});
  const failed=await f.machine.takeOver(f.input,{stopTimeoutMs:200});
  assert.equal(failed.resumeState,'stopping');
  const write=f.deps.terminal.write;
  f.deps.terminal.write=async(ctx,value)=>{const result=await write(ctx,value);if(value.input.kind==='enter')f.world.old.ended=true;return result;};
  const done=await f.machine.takeOver(f.input);
  assert.equal(done.state,'done');
  const enters=f.world.raw.filter(e=>e.name==='write'&&e.value.input.kind==='enter');
  assert.equal(enters.length,2);
  assert.notEqual(enters[0].operationId,enters[1].operationId);
});

test('I-1 swallowed Esc can be sent again on a new takeover attempt', async t => {
  const f=fixture(t,{busy:true}),write=f.deps.terminal.write;
  let swallow=true;
  f.deps.terminal.write=async(ctx,value)=>{
    const result=await write(ctx,value);
    if(swallow&&value.input.kind==='escape'){f.world.old.busy=true;f.world.old.ready=false;}
    return result;
  };
  const failed=await f.machine.takeOver(f.input,{stopTimeoutMs:100});
  assert.ok(failed.recovery.inPlaceRestored);
  swallow=false;
  assert.equal((await f.machine.takeOver(f.input)).state,'done');
  const calls=f.world.raw.filter(e=>e.name==='write'&&e.value.input.kind==='escape');
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].operationId,calls[1].operationId);
});

test('I-3 M4: busy for multiple polls invokes raw Esc adapter only once', async t => {
  const f=fixture(t,{busy:true}),inspect=f.deps.terminal.inspect;
  let polls=0;
  f.deps.terminal.inspect=async(...args)=>{const frame=await inspect(...args);if(frame.ready&&polls++<3){frame.busy=true;frame.ready=false;}return frame;};
  assert.equal((await f.machine.takeOver(f.input)).state,'done');
  assert.equal(f.world.raw.filter(e=>e.name==='write'&&e.value.input.kind==='escape').length,1);
  for(const name of ['launch','switch','close'])assert.equal(f.world.raw.filter(e=>e.name===name).length,1);
});

test('I-2 current hidden binding may change run after completed rollback', async t => {
  const f=fixture(t,{cards:[{id:'p'}]});
  const failed=await f.machine.takeOver(f.input,{cardPolicy:'wait',cardTimeoutMs:100});
  assert.ok(failed.recovery.inPlaceRestored);
  const later={...f.input,terminalId:'hidden-later',runId:'later-run'};
  f.world.binding=structuredClone(later);
  f.world.old={...f.world.old,terminalId:later.terminalId,runId:later.runId};
  f.world.cards=[];
  assert.equal((await f.machine.takeOver(later)).state,'done');
});

test('M-1 concurrent retries return current records, never stale-epoch errors', async t => {
  let fail=true;
  const f=fixture(t,{fault:name=>name==='launch'&&fail});
  await f.machine.takeOver(f.input);fail=false;
  const records=await Promise.all([f.machine.takeOver(f.input),new Takeover(f.deps).takeOver(f.input)]);
  assert.ok(records.some(row=>row.state==='done'));
  assert.equal(f.world.raw.filter(e=>e.name==='switch').length,1);
});

test('I-5 registration terminalVisible is mandatory before committing visible binding', async t => {
  const f=fixture(t),read=f.deps.registration.read;
  f.deps.registration.read=async(...args)=>{const reg=await read(...args);delete reg.terminalVisible;return reg;};
  assert.equal((await f.machine.takeOver(f.input)).state,'failed');
  assert.equal(f.world.raw.some(e=>e.name==='switch'),false);
});

test('M-3 pre-exit failure restores in place and bumps epoch before unfreezing', async t => {
  const f=fixture(t,{cards:[{id:'pending'}]});
  const row=await f.machine.takeOver(f.input,{cardPolicy:'wait',cardTimeoutMs:100});
  assert.ok(row.recovery.inPlaceRestored);
  assert.equal(row.failure.notice,RESTORED_NOTICE);
  assert.equal(blocksDelivery(row),false);
  assert.equal(blocksHiddenOwner(row),false);
  assert.equal(f.world.raw.some(e=>e.name==='write'),false);
  assert.ok(f.world.events.find(e=>e.operationId.endsWith(':restore-owner')).epoch>1);
});

test('new attempt never submits /exit into a menu or a nonempty prompt', async t => {
  const f=fixture(t);f.world.old.promptEmpty=false;
  const row=await f.machine.takeOver(f.input,{stopTimeoutMs:100});
  assert.ok(row.recovery.inPlaceRestored);
  assert.equal(f.world.raw.some(e=>e.name==='write'),false);
});

test('unknown pending write receipt stays frozen and never invokes raw write again', async t => {
  const f=fixture(t,{fault:name=>name==='write'});
  const failed=await f.machine.takeOver(f.input);
  const before=f.world.raw.filter(e=>e.name==='write').length;
  f.deps.receipts.read=async()=>({status:'unknown'});
  const row=await f.machine.takeOver(f.input);
  assert.equal(row.state,'failed');
  assert.equal(row.failure.notice,'接管中断，无法确认终端状态。请输入 /restart-terminal 恢复对话（会保留上下文）。');
  assert.equal(blocksDelivery(row),true);
  assert.equal(f.world.raw.filter(e=>e.name==='write').length,before);
});

test('visible Claude exit follows traditional notice, explicit restart resumes same session hidden', async t => {
  const f=fixture(t),done=await f.machine.takeOver(f.input);
  f.deps.terminal.inspect=async()=>({...f.world.target,sessionId:source.sessionId,present:true,ended:true,processExited:true});
  const exited=await f.machine.observeVisibleExit(done.key,done.epoch);
  assert.equal(exited.notice,'终端里的 Claude 已退出');
  assert.equal(blocksDelivery(exited),true);
  const ready=await f.machine.prepareHiddenRestart(done.key,done.epoch);
  assert.equal(allowsHiddenStart(ready),false);
  assert.equal(allowsHiddenStart(ready,{explicitRestart:true}),true);
  const restored={...f.input,terminalId:'hidden-after-visible',runId:'after-visible-run'};
  f.world.binding=structuredClone(restored);
  f.world.old={...f.world.old,terminalId:restored.terminalId,runId:restored.runId};
  const completed=await f.machine.completeHiddenRestart(ready.key,ready.epoch,restored);
  assert.ok(completed.recovery.hiddenRestartCompleted);
  assert.equal(completed.recovery.restoredSource.sessionId,source.sessionId);
});

for(const text of ['\x9b2J','\x80','\u202e/exit','\u2066/exit'])test(`M-4 rejects ${JSON.stringify(text)}`,()=>assert.throws(()=>validateTerminalInput({kind:'text',text})));
for(const change of [{sessionId:'not-uuid'},{effectiveArgs:['--fork-session']},{effectiveArgs:['--fork-session=true']}])test(`M-5 rejects ${JSON.stringify(change)}`,async t=>{
  const f=fixture(t);await assert.rejects(()=>f.machine.takeOver({...f.input,...change}));assert.equal(f.store.read(source.acpSessionId),null);
});

test('M-6 Windows cwd equality handles case and trailing separators',async t=>{
  const f=fixture(t),read=f.deps.registration.read;
  f.deps.registration.read=async(...args)=>({...await read(...args),cwd:'d:\\PROJECT\\'});
  assert.equal((await f.machine.takeOver(f.input)).state,'done');
});

test('JSON refuses invalid keys/corrupt gates and live leases are not evicted by age',async t=>{
  const f=fixture(t),dir=f.store.directory;
  assert.throws(()=>f.store.read('../escape'),/Invalid/);
  fs.writeFileSync(path.join(dir,'terminal-corrupt.json'),'{broken');
  assert.throws(()=>f.store.read('terminal-corrupt'),SyntaxError);
  const lock=path.join(dir,'terminal-held.lock');
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token:'live'}));
  fs.utimesSync(lock,new Date(0),new Date(0));
  await assert.rejects(()=>withTakeoverLease(dir,'terminal-held',async()=>{}, {waitMs:30}),/busy/);
  assert.equal(JSON.parse(fs.readFileSync(lock,'utf8')).token,'live');
});

test('JSON reclaims a dead child lease and produces one self-contained backup file',async t=>{
  const f=fixture(t),dir=f.store.directory;
  const script=`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(path.join(dir,'terminal-dead.lock'))},JSON.stringify({pid:process.pid,token:'dead-child'}));process.exit(23);`;
  const child=spawnSync(process.execPath,['--input-type=module','-e',script],{windowsHide:true,encoding:'utf8'});
  assert.equal(child.status,23,child.stderr);
  await f.store.compareAndSwap('terminal-dead',null,{key:'terminal-dead',epoch:1,revision:1,state:'requested'});
  assert.deepEqual(fs.readdirSync(dir),['terminal-dead.json']);
  const backup=path.join(dir,'terminal-copy.json');fs.copyFileSync(path.join(dir,'terminal-dead.json'),backup);
  assert.equal(JSON.parse(fs.readFileSync(backup,'utf8')).state,'requested');
});

test('in-place restoration process restart rechecks the original live run',async t=>{
  const f=fixture(t,{cards:[{id:'pending'}]});
  const restore=cutStore(f,row=>row.recovery?.mode==='restoring-in-place');
  f.machine=new Takeover(f.deps);
  await assert.rejects(()=>f.machine.takeOver(f.input,{cardPolicy:'wait',cardTimeoutMs:100}),/process\/storage loss/);
  restore();f.world.old.ended=true;
  await assert.rejects(()=>new Takeover(f.deps).recover(source.acpSessionId),/changed during in-place/);
  assert.equal(blocksDelivery(f.store.read(source.acpSessionId)),true);
  assert.equal(f.world.paused,true);
});

test('R2-I1 reopen run admits new cards but preserves old request tombstones and rejects stale epoch',async t=>{
  const f=fixture(t,{busy:true,cards:[{id:'old-request'}]}),dead=new Set(),runs=new Set();
  f.deps.cards.invalidate=async(ctx,{source:s})=>{await ctx.assertCurrent();for(const card of f.world.cards)dead.add(card.id);f.world.cards=[];runs.add(s.runId);};
  let oldContext;
  f.deps.cards.reopenRun=async(ctx,{source:s,keepRequestTombstones})=>{await ctx.assertCurrent();oldContext=ctx;assert.equal(keepRequestTombstones,true);runs.delete(s.runId);};
  const write=f.deps.terminal.write;
  f.deps.terminal.write=async(...args)=>{await write(...args);f.world.old.busy=true;f.world.old.ready=false;};
  const row=await f.machine.takeOver(f.input,{stopTimeoutMs:100});
  assert.ok(row.recovery.inPlaceRestored);
  const canOpen=id=>!runs.has(source.runId)&&!dead.has(id);
  assert.equal(canOpen('new-request'),true);
  assert.equal(canOpen('old-request'),false);
  assert.match(row.failure.notice,/Claude 当前这一轮已被中断/);
  const next={...row,epoch:row.epoch+1,revision:row.revision+1};
  assert.equal(await f.store.compareAndSwap(row.key,row,next),true);
  await assert.rejects(()=>f.deps.cards.reopenRun(oldContext,{source:f.input,keepRequestTombstones:true}),StaleEpochError);
});

test('R2-M7 N15 rejects stale source before any effect and preserves rollback record',async t=>{
  const f=fixture(t,{cards:[{id:'pending'}]});
  const row=await f.machine.takeOver(f.input,{cardPolicy:'wait',cardTimeoutMs:100});
  const before=f.world.raw.length;
  await assert.rejects(()=>f.machine.takeOver({...f.input,terminalId:'stale-terminal',runId:'stale-run'}),/Current hidden binding/);
  assert.equal(f.world.raw.length,before);
  assert.deepEqual(f.store.read(row.key),row);
});

for(const point of ['switch-receipt','switched','release-before','release-after','done-pending','exit-notified']){
  test(`R2-I2 visible exit after commit resumes forward across ${point}`,async t=>{
    let faulted=false;
    const f=fixture(t,{fault:(name,when)=>{
      const hit=!faulted&&((point==='switch-receipt'&&name==='switch'&&when==='after')||
        (point==='release-before'&&name==='release'&&when==='before')||(point==='release-after'&&name==='release'&&when==='after'));
      if(hit)faulted=true;return hit;
    }});
    let restore;
    if(['switched','done-pending','exit-notified'].includes(point)){
      if(point==='switched')restore=cutStore(f,row=>row.state==='switched');
      else{
        // First stop at the committed binding; the later cut targets the forward exit checkpoints.
        restore=cutStore(f,row=>row.state==='switched');
      }
      f.machine=new Takeover(f.deps);
      await assert.rejects(()=>f.machine.takeOver(f.input),/process\/storage loss/);restore();
    }else await f.machine.takeOver(f.input);
    f.world.registration.ended=true;f.world.registration.processExited=true;
    if(['done-pending','exit-notified'].includes(point)){
      restore=cutStore(f,row=>row.state==='done'&&(point==='done-pending'?row.pendingVisibleExit===true:row.visibleExited===true));
      await assert.rejects(()=>new Takeover(f.deps).recover(source.acpSessionId),/process\/storage loss/);restore();
      assert.equal(blocksDelivery(f.store.read(source.acpSessionId)),true);
    }
    const done=await new Takeover(f.deps).recover(source.acpSessionId);
    assert.equal(done.state,'done');assert.equal(done.visibleExited,true);
    assert.equal(done.notice,'终端里的 Claude 已退出');
    assert.equal(f.world.raw.filter(e=>e.name==='switch').length,1);
    const prepared=await f.machine.prepareHiddenRestart(done.key,done.epoch);
    assert.equal(allowsHiddenStart(prepared,{explicitRestart:true}),true);
    const hidden={...f.input,runId:'restored-final',terminalId:'hidden-final'};
    f.world.binding=structuredClone(hidden);Object.assign(f.world.old,{runId:hidden.runId,terminalId:hidden.terminalId});
    const completed=await f.machine.completeHiddenRestart(prepared.key,prepared.epoch,hidden);
    assert.equal(blocksDelivery(completed),false);assert.equal(completed.recovery.restoredSource.sessionId,source.sessionId);
  });
}

test('R2-M1 owned /exit draft receives only Enter, foreign draft never receives it',async t=>{
  const f=fixture(t,{timeout:true}),write=f.deps.terminal.write;
  f.deps.terminal.write=async(ctx,arg)=>{const out=await write(ctx,arg);if(arg.input.kind==='text')Object.assign(f.world.old,{promptEmpty:false,promptText:'/exit',ready:false});return out;};
  await f.machine.takeOver(f.input,{stopTimeoutMs:100});
  f.deps.terminal.write=async(ctx,arg)=>{const out=await write(ctx,arg);if(arg.input.kind==='enter')f.world.old.ended=true;return out;};
  assert.equal((await f.machine.takeOver(f.input)).state,'done');
  assert.deepEqual(f.world.raw.filter(e=>e.name==='write').map(e=>e.value.input.kind),['text','enter','enter']);
  const g=fixture(t);Object.assign(g.world.old,{promptEmpty:false,promptText:'/exit',ready:false});
  await g.machine.takeOver(g.input,{stopTimeoutMs:100});
  assert.equal(g.world.raw.some(e=>e.name==='write'),false);
});

test('R2-M2 recycles old empty lock, keeps fresh empty lock and old live lock',async t=>{
  const f=fixture(t),file=path.join(f.store.directory,'terminal-empty.lock');
  fs.writeFileSync(file,'');fs.utimesSync(file,new Date(0),new Date(0));
  await withTakeoverLease(f.store.directory,'terminal-empty',async()=>{}, {waitMs:30});
  fs.writeFileSync(file,'');
  await assert.rejects(()=>withTakeoverLease(f.store.directory,'terminal-empty',async()=>{}, {waitMs:30}),/busy/);
  assert.equal(fs.existsSync(file),true);
});

test('R2-M3 rename backoff exceeds 40ms and cleans current/stale temps without touching other keys',async t=>{
  const f=fixture(t),dir=f.store.directory,key=source.acpSessionId;
  const stale=path.join(dir,`${key}.json.00000000-0000-4000-8000-000000000000.tmp`);
  const foreign=path.join(dir,'terminal-other.json.00000000-0000-4000-8000-000000000000.tmp');
  fs.writeFileSync(stale,'stale');fs.writeFileSync(foreign,'other');
  const rename=fsp.rename;let calls=0;
  fsp.rename=async(...args)=>{if(calls++<4)throw Object.assign(Error('busy'),{code:'EPERM'});return rename(...args);};
  try{const at=Date.now();await f.store.compareAndSwap(key,null,{key,epoch:1,revision:1});assert.ok(Date.now()-at>=140);}
  finally{fsp.rename=rename;}
  assert.equal(fs.existsSync(stale),false);assert.equal(fs.existsSync(foreign),true);
  fsp.rename=async()=>{throw Object.assign(Error('busy'),{code:'EPERM'});};
  try{await assert.rejects(()=>f.store.compareAndSwap(key,{epoch:1,revision:1},{key,epoch:1,revision:2}),/busy/);}
  finally{fsp.rename=rename;}
  assert.deepEqual(fs.readdirSync(dir).filter(n=>n.startsWith(key+'.json.')&&n.endsWith('.tmp')),[]);
  assert.equal(f.store.read(key).revision,1);
});
