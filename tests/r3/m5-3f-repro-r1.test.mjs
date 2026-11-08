// Reviewer copy: module path and temp root adapted; new cards.reopenRun injected; realistic draft exposes exact promptText. Assertions retained.
// Reviewer re-check for M5-3d rework 1. Targets ./new (or TAKEOVER_DIR). Writes only under ./tmp.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = path.resolve(import.meta.dirname,'../../stage/terminal-chat');
const M = await import(pathToFileURL(path.join(dir, 'takeover.mjs')).href);
const S = await import(pathToFileURL(path.join(dir, 'takeover-json-store.mjs')).href);
const { Takeover, blocksHiddenOwner, blocksDelivery, allowsHiddenStart } = M;
const tmpRoot = import.meta.dirname;
fs.mkdirSync(tmpRoot, { recursive: true });

const source = {
  acpSessionId: 'terminal-acp', agentId: 'agent-1', sessionId: '11111111-1111-4111-8111-111111111111',
  terminalId: 'hidden-1', runId: 'old-run', workspaceId: 'project-workspace',
  terminalWorkspaceId: 'background-workspace', cwd: 'D:\\project',
  program: 'C:\\bin\\claude.exe', effectiveArgs: ['--model', 'opus'], effectiveOptions: { model: 'opus' },
};

// No dedupe in the fake; raw counts every adapter call. Optional realistic draft modelling.
function fixture(t, { busy = false, cards = [], fault, swallowEnter = () => false, swallowText = () => false, realisticDraft = false } = {}) {
  const directory = fs.mkdtempSync(path.join(tmpRoot, '.test-repro-s-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const store = new S.JsonTakeoverStore(directory);
  let now = 1000, count = 0;
  const world = {
    raw: [], receipts: new Map(), cards: [...cards], paused: false, suppressed: false, invalidatedRuns: new Set(),
    old: { terminalId: source.terminalId, runId: source.runId, sessionId: source.sessionId,
      present: true, ended: false, processExited: false, busy, ready: !busy, promptEmpty: true, menu: false },
    target: null, binding: { ...source }, registration: null, hiddenReg: null,
  };
  const deps = { store, id: () => `new-${++count}`, clock: { now: () => now, sleep: async ms => { now += ms; } },
    queue: {}, cards: {}, terminal: {}, bindings: {}, owner: {} };
  const effect = (name, work) => async (ctx, value) => {
    world.raw.push({ name, value: structuredClone(value), operationId: ctx.operationId, epoch: ctx.epoch });
    await ctx.assertCurrent();
    if (fault?.(name, 'before', value)) throw new Error(`fault:${name}:before`);
    const result = await work(value);
    world.receipts.set(ctx.operationId, result ?? null);
    if (fault?.(name, 'after', value)) throw new Error(`fault:${name}:after`);
    return result ?? null;
  };
  deps.queue.pause = effect('pause', () => { world.paused = true; });
  deps.queue.release = effect('release', () => { world.paused = false; });
  deps.owner.setSuppressed = effect('suppress', ({ suppressed }) => { world.suppressed = suppressed; });
  deps.cards.read = async () => world.cards;
  deps.cards.invalidate = effect('invalidate', ({ source: s }) => { world.cards = []; world.invalidatedRuns.add(s.runId); });
  deps.cards.reopenRun = effect('reopenRun', ({source:s}) => {world.invalidatedRuns.delete(s.runId);});
  deps.terminal.inspect = async (ctx, { source: s }) => s.runId === world.old.runId ? structuredClone(world.old)
    : { terminalId: s.terminalId, runId: s.runId, sessionId: source.sessionId, present: world.visibleAlive !== false, ended: world.visibleAlive === false, processExited: world.visibleAlive === false };
  deps.terminal.write = effect('write', ({ input }) => {
    if (input.kind === 'escape') { world.old.busy = false; world.old.ready = true; }
    if (input.kind === 'text') { if (!swallowText() && realisticDraft) { world.old.promptEmpty = false; world.old.ready = false; world.old.promptText='/exit'; } }
    if (input.kind === 'enter' && !swallowEnter()) { if (!realisticDraft || !world.old.promptEmpty) world.old.ended = true; }
  });
  deps.terminal.close = effect('close', () => { world.old.present = false; });
  deps.terminal.launch = effect('launch', spec => {
    world.target = { terminalId: 'visible-1', runId: spec.runId, workspaceId: spec.workspaceId, cwd: spec.cwd, visible: true };
    world.registration = { v: 1, ...world.target, sessionId: source.sessionId, startId: 'start-1',
      managedAgentId: source.agentId, managedSessionId: source.acpSessionId, ended: false, terminalVisible: true };
    return world.target;
  });
  deps.terminal.closeRun = effect('closeRun', () => { world.target = null; world.registration = null; });
  deps.registration = { read: async (ctx, { target }) => {
    if (target.runId === world.binding.runId && world.binding.terminalVisible !== true) return { v: 1, ...world.binding,
      workspaceId: world.binding.terminalWorkspaceId, startId: 'hidden-start', managedAgentId: source.agentId, managedSessionId: source.acpSessionId };
    return structuredClone(world.registration);
  } };
  deps.receipts = { read: async ctx => world.receipts.has(ctx.operationId) ? { status: 'applied', value: world.receipts.get(ctx.operationId) } : { status: 'absent' } };
  deps.bindings.read = async () => structuredClone(world.binding);
  deps.bindings.switch = effect('switch', ({ next }) => { world.binding = structuredClone(next); });
  return { store, deps, world, machine: new Takeover(deps), input: structuredClone(source) };
}
const writes = f => f.world.raw.filter(r => r.name === 'write').map(r => r.value.input.kind);

test('R-A stop timeout (Enter swallowed, prompt stays empty): retry completes and re-sends', async t => {
  let swallow = true;
  const f = fixture(t, { swallowEnter: () => swallow });
  const failed = await f.machine.takeOver(f.input, { stopTimeoutMs: 200 });
  assert.equal(failed.resumeState, 'stopping');
  swallow = false;
  const retry = await f.machine.takeOver(f.input);
  console.log('R-A', JSON.stringify({ retry: retry.state, writes: writes(f) }));
  assert.equal(retry.state, 'done');
  assert.deepEqual(writes(f), ['text', 'enter', 'text', 'enter']);
});

test('R-A2 realistic: text landed, Enter lost -> "/exit" draft stays in prompt; retry', async t => {
  let swallow = true;
  const f = fixture(t, { swallowEnter: () => swallow, realisticDraft: true });
  const failed = await f.machine.takeOver(f.input, { stopTimeoutMs: 200 });
  swallow = false;
  const retry = await f.machine.takeOver(f.input, { stopTimeoutMs: 200 });
  const third = await f.machine.takeOver(f.input, { stopTimeoutMs: 200 });
  console.log('R-A2', JSON.stringify({ first: failed.state, retry: retry.state, third: third.state, detail: third.failure?.detail, writes: writes(f), blocksDelivery: blocksDelivery(third) }));
  assert.equal(third.state, 'done', 'retry cannot clear its own "/exit" draft (sends nothing while promptEmpty=false)');
});

test('R-B hidden run changes again after completed hidden restart: /take-over still works', async t => {
  const f = fixture(t, { fault: n => n === 'launch' });
  const failed = await f.machine.takeOver(f.input);
  const prepared = await f.machine.prepareHiddenRestart(failed.key, failed.epoch);
  const restored = { ...f.input, terminalId: 'hidden-2', runId: 'restored-run' };
  f.world.binding = structuredClone(restored); f.world.old = { ...f.world.old, terminalId: 'hidden-2', runId: 'restored-run', present: true, ended: false };
  const completed = await f.machine.completeHiddenRestart(prepared.key, prepared.epoch, restored);
  const later = { ...restored, terminalId: 'hidden-3', runId: 'later-run' };
  f.world.binding = structuredClone(later); f.world.old = { ...f.world.old, terminalId: 'hidden-3', runId: 'later-run' };
  f.deps.terminal.launch = (orig => async (ctx, s) => orig(ctx, s))(f.deps.terminal.launch);
  const fault = () => false; void fault;
  // remove launch fault: rebuild machine with a non-faulting launch
  f.deps.terminal.launch = async (ctx, spec) => { f.world.raw.push({ name: 'launch', operationId: ctx.operationId, value: spec }); await ctx.assertCurrent();
    f.world.target = { terminalId: 'visible-1', runId: spec.runId, workspaceId: spec.workspaceId, cwd: spec.cwd, visible: true };
    f.world.registration = { v: 1, ...f.world.target, sessionId: source.sessionId, startId: 's', managedAgentId: source.agentId, managedSessionId: source.acpSessionId, terminalVisible: true };
    f.world.receipts.set(ctx.operationId, f.world.target); return f.world.target; };
  const done = await new Takeover(f.deps).takeOver(later);
  console.log('R-B', JSON.stringify({ state: done.state, epoch: done.epoch, completedEpoch: completed.epoch }));
  assert.equal(done.state, 'done');
  assert.ok(done.epoch > completed.epoch);
});

test('R-C concurrent retries of a failed record both return a record', async t => {
  let fail = true;
  const f = fixture(t, { fault: n => n === 'launch' && fail });
  await f.machine.takeOver(f.input);
  fail = false;
  const r = await Promise.allSettled([f.machine.takeOver(f.input), new Takeover(f.deps).takeOver(f.input)]);
  console.log('R-C', JSON.stringify(r.map(x => x.status === 'fulfilled' ? x.value.state : x.reason?.name)));
  assert.ok(r.every(x => x.status === 'fulfilled'));
  assert.equal(f.world.raw.filter(x => x.name === 'switch').length, 1);
});

test('R-D hiddenRestartReady keeps automatic owner blocked; explicit restart allowed', async t => {
  const f = fixture(t, { fault: n => n === 'launch' });
  const failed = await f.machine.takeOver(f.input);
  const p = await f.machine.prepareHiddenRestart(failed.key, failed.epoch);
  console.log('R-D', JSON.stringify({ blocks: blocksHiddenOwner(p), explicit: allowsHiddenStart(p, { explicitRestart: true }) }));
  assert.equal(blocksHiddenOwner(p), true);
  assert.equal(allowsHiddenStart(p, { explicitRestart: true }), true);
});

test('R-E2 Esc settling over several polls: exactly one raw escape', async t => {
  const f = fixture(t, { busy: true });
  let polls = 0;
  const inspect = f.deps.terminal.inspect;
  f.deps.terminal.inspect = async (ctx, a) => { const fr = await inspect(ctx, a); if (fr.runId === source.runId && fr.ready && polls++ < 3) { fr.busy = true; fr.ready = false; } return fr; };
  const done = await f.machine.takeOver(f.input);
  const esc = writes(f).filter(k => k === 'escape').length;
  console.log('R-E2', JSON.stringify({ state: done.state, escapes: esc }));
  assert.equal(esc, 1);
});

test('R-F failure before /exit (card wait timeout): auto in-place restore', async t => {
  const f = fixture(t, { cards: [{ id: 'stuck' }] });
  const r = await f.machine.takeOver(f.input, { cardPolicy: 'wait', cardTimeoutMs: 200 });
  console.log('R-F', JSON.stringify({ state: r.state, notice: r.failure?.notice, blocksDelivery: blocksDelivery(r), blocksOwner: blocksHiddenOwner(r), paused: f.world.paused, suppressed: f.world.suppressed }));
  assert.equal(r.failure.notice, M.RESTORED_NOTICE);
  assert.equal(blocksDelivery(r), false);
  assert.equal(f.world.paused, false);
  assert.equal(f.world.suppressed, false);
});

test('N1 invalidate policy + stop timeout without /exit -> in-place restore keeps run tombstone, no lift API', async t => {
  // Claude busy, Esc does nothing (still busy) -> stop timeout before /exit; cards were invalidated with invalidateRun:true.
  const f = fixture(t, { busy: true, cards: [{ id: 'perm' }] });
  const w = f.deps.terminal.write;
  f.deps.terminal.write = async (ctx, v) => { const r = await w(ctx, v); f.world.old.busy = true; f.world.old.ready = false; return r; };
  const r = await f.machine.takeOver(f.input, { stopTimeoutMs: 300 });
  const inv = f.world.raw.find(x => x.name === 'invalidate');
  console.log('N1', JSON.stringify({ state: r.state, recovery: r.recovery, invalidateRun: inv?.value.invalidateRun, tombstonedRuns: [...f.world.invalidatedRuns],
    restoredRunStillLive: f.world.old.runId, depsForLift: Object.keys(f.deps.cards) }));
  assert.ok(r.recovery?.inPlaceRestored);
  assert.ok(!f.world.invalidatedRuns.has(f.world.old.runId), 'restored live run still carries the run-level card tombstone');
});

test('N2 failure at switched + visible Claude exits: any exit path?', async t => {
  const f = fixture(t, { fault: n => n === 'release' });
  const r = await f.machine.takeOver(f.input);
  assert.equal(r.resumeState, 'switched');
  f.world.registration.ended = true; f.world.visibleAlive = false;          // user typed /exit in the visible terminal
  const out = {};
  for (const [name, fn] of Object.entries({
    recover: () => new Takeover(f.deps).recover(r.key),
    prepareHiddenRestart: async () => f.machine.prepareHiddenRestart(r.key, (await f.machine.read(r.key)).epoch),
    observeVisibleExit: async () => f.machine.observeVisibleExit(r.key, (await f.machine.read(r.key)).epoch),
  })) { try { const x = await fn(); out[name] = x.state + (x.failure ? ':' + x.failure.detail : ''); } catch (e) { out[name] = 'throws:' + e.message; } }
  const row = await f.machine.read(r.key);
  console.log('N2', JSON.stringify({ ...out, blocksDelivery: blocksDelivery(row), blocksOwner: blocksHiddenOwner(row) }));
  assert.ok(!blocksDelivery(row) || Object.values(out).some(v => !v.startsWith('throws') && !v.startsWith('failed')), 'no path out once visible Claude exits after switch');
});

test('N3 zero-byte lock left by a crash between open(wx) and write: CAS blocked indefinitely', async t => {
  const d = fs.mkdtempSync(path.join(tmpRoot, '.test-repro-l-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  fs.writeFileSync(path.join(d, 'terminal-acp.lock'), '');
  const old = Date.now() - 3600_000; fs.utimesSync(path.join(d, 'terminal-acp.lock'), old / 1000, old / 1000);
  const store = new S.JsonTakeoverStore(d, { lease: (dir, key, work) => S.withTakeoverLease(dir, key, work, { waitMs: 300 }) });
  let err; try { await store.compareAndSwap('terminal-acp', null, { key: 'terminal-acp', epoch: 1, revision: 1 }); } catch (e) { err = e.message; }
  console.log('N3', JSON.stringify({ error: err, lockAgeMs: 3600_000 }));
  assert.equal(err, undefined, 'terminal-lease.mjs reclaims an ownerless lock older than 15 s; the takeover lease never does');
});
