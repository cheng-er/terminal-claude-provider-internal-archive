// Copied reviewer repro. Adaptations: JSON store/async CAS, valid UUID, explicit visible registration, receipt lookup without fake dedup; R-B uses current binding, R-F follows rework adjudication.
// Reviewer repro tests for M5-3d. Imports the reviewer's byte-identical copy (./orig) or a mutant via TAKEOVER_DIR.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const dir = path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const { Takeover, StaleEpochError, blocksHiddenOwner, blocksDelivery } = await import(pathToFileURL(path.join(dir, 'takeover.mjs')).href);
const { JsonTakeoverStore } = await import(pathToFileURL(path.join(dir, 'takeover-json-store.mjs')).href);

const source = {
  acpSessionId: 'terminal-acp', agentId: 'agent-1', sessionId: '11111111-1111-4111-8111-111111111111',
  terminalId: 'hidden-1', runId: 'old-run', workspaceId: 'project-workspace',
  terminalWorkspaceId: 'background-workspace', cwd: 'D:\\project',
  program: 'C:\\bin\\claude.exe', effectiveArgs: ['--model', 'opus'],
  effectiveOptions: { model: 'opus' },
};

// Same shape as the implementer's fixture, plus raw call counters that see calls the fake dedupes.
function fixture(t, { busy = false, cards = [], fault, swallowExit = () => false } = {}) {
  const storeDir=fs.mkdtempSync(path.join(import.meta.dirname,'.test-'));
  const store=new JsonTakeoverStore(storeDir);
  t.after(()=>{assert.equal(path.dirname(storeDir),import.meta.dirname);fs.rmSync(storeDir,{recursive:true,force:true});});
  let now = 1000, count = 0;
  const world = {
    events: [], raw: [], receipts: new Map(), cards: [...cards], paused: false, suppressed: false,
    old: { terminalId: source.terminalId, runId: source.runId, sessionId: source.sessionId,
      present: true, ended: false, processExited: false, busy, ready: !busy, promptEmpty:true, menu:false },
    target: null, binding: { ...source }, registration: null,
    queue: { entries: [{ id: 'q1', state: 'queued' }], recordMap: { uuid1: 'd1' } },
  };
  const deps = { store, id: () => `new-${++count}`, clock: { now: () => now, sleep: async ms => { now += ms; } },
    queue: {}, cards: {}, terminal: {}, bindings: {}, owner: {} };
  const effect = (name, work) => async (ctx, value) => {
    world.raw.push({ name, operationId: ctx.operationId, epoch: ctx.epoch });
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
    if (value.cancelQueued) for (const e of world.queue.entries) if (e.state === 'queued') e.state = 'cancelled';
    world.paused = false;
  });
  deps.owner.setSuppressed = effect('suppress', ({ suppressed }) => { world.suppressed = suppressed; });
  deps.cards.read = async () => world.cards;
  deps.cards.invalidate = effect('invalidate', () => { world.cards = []; });
  deps.cards.reopenRun = effect('reopenRun', () => {});
  deps.terminal.inspect = async () => structuredClone(world.old);
  deps.terminal.write = effect('write', ({ input }) => {
    if (input.kind === 'escape') { world.old.busy = false; world.old.ready = true; }
    if (input.kind === 'enter' && !swallowExit()) world.old.ended = true;
  });
  deps.terminal.close = effect('close', () => { world.old.present = false; });
  deps.terminal.launch = effect('launch', spec => {
    world.target = { terminalId: 'visible-1', runId: spec.runId, workspaceId: spec.workspaceId, cwd: spec.cwd, visible: true };
    world.registration = { v: 1, ...world.target, sessionId: source.sessionId, startId: 'start-1',
      managedAgentId: source.agentId, managedSessionId: source.acpSessionId, ended: false, terminalVisible:true };
    return world.target;
  });
  deps.terminal.closeRun = effect('closeRun', () => { world.target = null; world.registration = null; });
  deps.registration = { read: async () => structuredClone(world.registration) };
  deps.bindings.read = async () => structuredClone(world.binding);
  deps.receipts={read:async ctx=>world.receipts.has(ctx.operationId)?{status:'applied',value:structuredClone(world.receipts.get(ctx.operationId))}:{status:'absent'}};
  deps.bindings.switch = effect('switch', ({ next }) => { world.binding = structuredClone(next); });
  return { store, deps, world, machine: new Takeover(deps), input: structuredClone(source) };
}

// R-A: the user is told to retry /take-over, but after a stop timeout /exit is never re-sent.
test('R-A stop timeout: Claude later responsive, retry /take-over still cannot finish', async t => {
  let swallow = true;
  const f = fixture(t, { swallowExit: () => swallow });
  const failed = await f.machine.takeOver(f.input, { stopTimeoutMs: 200 });
  assert.equal(failed.state, 'failed');
  assert.equal(failed.resumeState, 'stopping');
  swallow = false;                         // Claude would now honour /exit + Enter
  const writesBefore = f.world.events.filter(e => e.name === 'write').length;
  const retry = await f.machine.takeOver(f.input);
  const writesAfter = f.world.events.filter(e => e.name === 'write').length;
  console.log(JSON.stringify({ retryState: retry.state, resumeState: retry.resumeState, detail: retry.failure?.detail, writesBefore, writesAfter }));
  assert.equal(retry.state, 'done', 'retry promised by the failure notice should be able to complete');
});

// R-B: after a completed hidden restart, any later hidden restart (new run) blocks /take-over permanently.
test('R-B second hidden run after hiddenRestartCompleted: /take-over permanently rejected', async t => {
  const f = fixture(t, { fault: name => name === 'launch' });
  const failed = await f.machine.takeOver(f.input);
  const prepared = await f.machine.prepareHiddenRestart(failed.key, failed.epoch);
  const restored = { ...f.input, terminalId: 'hidden-2', runId: 'restored-run' };
  f.world.binding = structuredClone(restored);
  f.world.registration = { v: 1, ...restored, workspaceId: restored.terminalWorkspaceId, startId: 's2',
    managedAgentId: restored.agentId, managedSessionId: restored.acpSessionId };
  const completed = await f.machine.completeHiddenRestart(prepared.key, prepared.epoch, restored);
  assert.equal(blocksHiddenOwner(completed), false);  // owner may now start hidden copies again
  const later = { ...restored, terminalId: 'hidden-3', runId: 'later-run' }; // e.g. a later /restart-terminal
  f.world.binding=structuredClone(later);
  f.world.old={...f.world.old,terminalId:later.terminalId,runId:later.runId,present:true,ended:false};
  f.world.registration={v:1,...later,workspaceId:later.terminalWorkspaceId,startId:'s3',managedAgentId:later.agentId,managedSessionId:later.acpSessionId};
  let error;
  try { await f.machine.takeOver(later); } catch (e) { error = e; }
  console.log(JSON.stringify({ error: error?.message }));
  await assert.rejects(() => f.machine.prepareHiddenRestart(completed.key, completed.epoch)); // no reset path either
  assert.equal(error, undefined, 'a later legitimate hidden run should be able to /take-over');
});

// R-C: concurrent retries of a failed takeover: the loser gets a StaleEpochError, not the in-progress record.
test('R-C two concurrent retries of a failed record', async t => {
  let fail = true;
  const f = fixture(t, { fault: name => name === 'launch' && fail });
  await f.machine.takeOver(f.input);
  fail = false;
  const results = await Promise.allSettled([f.machine.takeOver(f.input), new Takeover(f.deps).takeOver(f.input)]);
  console.log(JSON.stringify(results.map(r => r.status === 'fulfilled' ? r.value.state : r.reason?.name)));
  assert.ok(results.every(r => r.status === 'fulfilled'), 'contract: concurrent same request returns current record');
});

// R-D: gate function opens the owner as soon as hiddenRestartReady, restartOnly not encoded.
test('R-D blocksHiddenOwner is false before the explicit /restart-terminal happened', async t => {
  const f = fixture(t, { fault: name => name === 'launch' });
  const failed = await f.machine.takeOver(f.input);
  const prepared = await f.machine.prepareHiddenRestart(failed.key, failed.epoch);
  console.log(JSON.stringify({ blocksHiddenOwner: blocksHiddenOwner(prepared), recovery: prepared.recovery }));
  assert.equal(blocksHiddenOwner(prepared), true, 'auto-start should stay blocked; only explicit restart allowed');
});

// R-E: raw adapter call count during recovery (shows what the done-receipt cache protects).
test('R-E raw adapter calls after crash at switched checkpoint', async t => {
  const f = fixture(t, { busy: true });
  let cut = false;
  const real = f.store;
  f.deps.store = { read: k => { if (cut) throw Error('loss'); return real.read(k); },
    compareAndSwap: async (k, a, b) => { if (cut) throw Error('loss'); const ok = await real.compareAndSwap(k, a, b); if (ok && b.state === 'switched') { cut = true; throw Error('loss'); } return ok; } };
  f.machine = new Takeover(f.deps);
  await assert.rejects(() => f.machine.takeOver(f.input));
  f.deps.store = real;
  const before = f.world.raw.length;
  const done = await new Takeover(f.deps).recover(source.acpSessionId);
  const after = f.world.raw.slice(before).map(r => r.name + ':' + r.operationId.split(':').pop());
  console.log(JSON.stringify({ state: done.state, rawCallsDuringRecovery: after }));
  assert.equal(done.state, 'done');
  assert.ok(!after.some(n => /write|launch|switch|close:/.test(n)), 'done receipts must not reach adapters again');
});

// R-F: failure before the hidden terminal is closed: the live hidden run cannot be released in place.
test('R-F adjudication: card timeout restores original live hidden run in place', async t => {
  const f = fixture(t, { cards: [{ id: 'stuck' }] });
  const failed = await f.machine.takeOver(f.input, { cardPolicy: 'wait', cardTimeoutMs: 200 });
  assert.equal(failed.resumeState, 'requested');
  assert.equal(f.world.old.present, true);
  assert.equal(blocksDelivery(await f.machine.read(failed.key)),false);
  assert.equal(f.world.paused,false);
  assert.equal(failed.failure.notice,'接管没有完成，已恢复原对话，可以再输入 /take-over 重试');
});

// R-E2: Esc takes a few polls to take effect; the done receipt is what prevents repeated Esc (double-Esc opens Claude's rewind menu).
test('R-E2 busy for several polls after Esc: adapter sees exactly one escape write', async t => {
  const f = fixture(t, { busy: true });
  let polls = 0;
  const inspect = f.deps.terminal.inspect;
  f.deps.terminal.inspect = async ctx => {
    const frame = await inspect(ctx);
    if (frame.ready && polls++ < 3) { frame.busy = true; frame.ready = false; } // still settling
    return frame;
  };
  const done = await f.machine.takeOver(f.input);
  const escRaw = f.world.raw.filter(r => r.operationId?.endsWith(':escape')).length;
  console.log(JSON.stringify({ state: done.state, escapeAdapterCalls: escRaw }));
  assert.equal(done.state, 'done');
  assert.equal(escRaw, 1);
});
