import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {migrationApply, migrationPreview, migrationReviewHash, migrationVerify} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory, runMigrationPhase} from '../../deploy/plugin-migration-wiring.mjs';
import {configRollbackActionFactory} from '../../deploy/plugin-migration-rollback-config.mjs';
import {pluginRollbackActionFactory} from '../../deploy/plugin-migration-rollback-plugin.mjs';
import {projectionsRecordFile} from '../../deploy/plugin-migration-activation-contract.mjs';
import {tree} from '../../deploy/engine.mjs';
import {
  ROLLBACK_ACTIONS, forwardTransactionFile, rollbackJournalFile, rollbackPreviewFile
} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, seedCoordinator} from './plugin-p1-mg4-world.mjs';

const api = () => import('../../deploy/plugin-migration-rollback.mjs');
const success = {ok:true, code:null};
const error = code => ({code});
const undo = 'undo-commit-activation';
const undoDaemon = 'undo-stop-management-daemon';
const state = (spec, id) => JSON.parse(fs.readFileSync(rollbackJournalFile(spec))).actions.find(row => row.id === id);

let sharedBase;
const cleanup = [];
test.after(async () => {
  for (const dispose of cleanup.reverse()) await dispose();
});

async function isolatedEvidence() {
  sharedBase ??= buildR7bWorld({after: dispose => cleanup.push(dispose)});
  const base = await sharedBase;
  const evidence = fs.mkdtempSync(path.join(base.rehearsalRoot, 'e-'));
  return {...base, evidence, backup:evidence + '-objects'};
}

async function world(t, useShared = false) {
  const spec = await (useShared ? isolatedEvidence() : buildR7bWorld(t));
  const paseo = createFakePaseo(spec, {row:directoryRow(spec.liveDirectoryPlugin, true)});
  const {deps, world} = createFakeDeps(spec, paseo);
  return {spec, deps, paseo, processes:world};
}

async function forward(w, stepFactory) {
  const review = await migrationPreview(w.spec, w.deps);
  return migrationApply(w.spec, w.deps, {reviewHash:review.reviewHash, stepFactory});
}

function realEngineFactory(mod) {
  return mod.createRollbackActionFactory([
    mod.engineRollbackActionFactory,
    id => ROLLBACK_ACTIONS[id].owner === 'config' ? {id} : null,
    id => ROLLBACK_ACTIONS[id].owner === 'plugin' ? {id} : null
  ]);
}
async function exercise(t, {real = false, running = false} = {}) {
  const mod = await api();
  const w = await world(t, !real);
  const {spec, deps, paseo} = w;
  const stepFactory = real ? migrationStepFactory : name => ({
    name, plan:() => ({summary:{name}}), apply:() => ({journal:null}), verify:() => success
  });
  const tx = await forward(w, stepFactory);
  if (!real) paseo.state.running = running;
  if (real && running) await deps.pluginCli.daemonStart();
  const calls = [];
  const injected = {run:null};
  const actionFactory = mod.createRollbackActionFactory([id => {
    const meta = ROLLBACK_ACTIONS[id];
    const fakeAction = {
      plan:() => ({summary:{id}}),
      apply:() => {
        if (meta.sets) paseo.state.running = meta.sets === 'running';
        return {ok:true, result:{id}};
      },
      verify:() => success
    };
    return Object.fromEntries([
      ['id', id],
      ...['plan', 'apply', 'verify'].map(method => [method, async (...args) => {
        calls.push([id, method]);
        const replacement = await injected.run?.(id, method);
        if (replacement !== undefined) return replacement;
        return fakeAction[method](...args);
      }])
    ]);
  }]);
  const preview = () => mod.migrationRollbackPreview(spec, deps, {actionFactory});
  const report = await preview();
  const options = {stepFactory, actionFactory, reviewHash:report.reviewHash};
  const apply = (updates = {}) => mod.migrationRollbackApply(spec, deps, {...options, ...updates});
  return {...w, report, preview, apply, options, calls, injected, tx, actualFactory:realEngineFactory(mod)};
}

test('C1 exactly one factory must return the requested action id', async () => {
  const {createRollbackActionFactory} = await api();
  const action = {id:undo};
  let called = 0;
  const noMatch = () => { called++; return null; };
  const match = () => { called++; return action; };
  assert.equal(createRollbackActionFactory([noMatch, match, noMatch])(undo, {}), action);
  assert.equal(called, 3);
  assert.throws(() => createRollbackActionFactory([noMatch])(undo, {}), error('ROLLBACK_ACTION_NOT_WIRED'));
  assert.throws(() => createRollbackActionFactory([match, match])(undo, {}), error('ROLLBACK_ACTION_AMBIGUOUS'));
  assert.throws(() => createRollbackActionFactory([() => ({id:'other'})])(undo, {}), error('ROLLBACK_ACTION_NOT_WIRED'));
  assert.throws(() => createRollbackActionFactory([match])('toString', {}), error('ROLLBACK_ACTION_UNKNOWN'));
  assert.equal(called, 6);
});

test('C2 default factory recognizes all actions and preserves ownership order', async t => {
  const {ROLLBACK_ACTION_FACTORIES, rollbackActionFactory, engineRollbackActionFactory} = await api();
  const {spec, deps, tx} = await exercise(t);
  assert.deepEqual(ROLLBACK_ACTION_FACTORIES, [configRollbackActionFactory, pluginRollbackActionFactory, engineRollbackActionFactory]);
  assert.equal(Object.isFrozen(ROLLBACK_ACTION_FACTORIES), true);
  const context = {spec, deps, tx, stepFactory:null};
  const ids = Object.keys(ROLLBACK_ACTIONS);
  assert.equal(ids.length, 21);
  assert.equal(ids.filter(id => engineRollbackActionFactory(id, context) !== null).length, 14);
  for (const id of ids) assert.equal(rollbackActionFactory(id, context).id, id);
});

test('C8 executes actions in order and completed apply and preview do not write', async t => {
  const w = await exercise(t);
  const journal = await w.apply();
  assert.equal(journal.status, 'rolled-back');
  assert.deepEqual(w.calls, w.report.actions.flatMap(id => ['plan', 'apply', 'verify'].map(method => [id, method])));
  const journalFile = rollbackJournalFile(w.spec), previewFile = rollbackPreviewFile(w.spec);
  const bytes = fs.readFileSync(journalFile), previewBytes = fs.readFileSync(previewFile);
  w.calls.length = 0;
  assert.deepEqual(await w.apply(), journal);
  assert.deepEqual(fs.readFileSync(journalFile), bytes);
  const preview = await w.preview();
  assert.equal(preview.alreadyRolledBack, true);
  assert.equal(preview.resume, false);
  assert.deepEqual(w.calls, []);
  assert.deepEqual(fs.readFileSync(previewFile), previewBytes);
});

test('C9 plan code leaves a pending row and resume skips done actions', async t => {
  const w = await exercise(t);
  w.injected.run = (id, method) => id === undoDaemon && method === 'plan' ? {ok:false, code:'PLAN_STOP'} : undefined;
  await assert.rejects(w.apply(), error('PLAN_STOP'));
  assert.deepEqual(state(w.spec, undoDaemon), {id:undoDaemon, state:'pending', plan:null, result:null, code:'PLAN_STOP'});
  assert.equal(JSON.parse(fs.readFileSync(rollbackJournalFile(w.spec))).status, 'interrupted');
  w.injected.run = null;
  w.calls.length = 0;
  assert.equal((await w.apply()).status, 'rolled-back');
  assert.deepEqual(w.calls[0], [undoDaemon, 'plan']);
  assert.equal(w.calls.some(([id]) => id === undo), false);
  assert.equal(state(w.spec, undoDaemon).code, null);
});

for (const method of ['apply', 'verify']) {
  test('C10 ' + method + ' code clears plan and result and resume replans', async t => {
    const w = await exercise(t);
    w.injected.run = (id, phase) => id === undo && phase === method ? {ok:false, code:'ACTION_STOP'} : undefined;
    await assert.rejects(w.apply(), error('ACTION_STOP'));
    assert.deepEqual(state(w.spec, undo), {id:undo, state:'pending', plan:null, result:null, code:'ACTION_STOP'});
    w.injected.run = null;
    w.calls.length = 0;
    assert.equal((await w.apply()).status, 'rolled-back');
    assert.deepEqual(w.calls[0], [undo, 'plan']);
  });
}

test('C11 uncoded error preserves applying and resume reuses the stored plan', async t => {
  const w = await exercise(t);
  const cut = new Error('interrupted');
  w.injected.run = (id, method) => { if (id === undo && method === 'apply') throw cut; };
  await assert.rejects(w.apply(), error => error === cut);
  assert.deepEqual(state(w.spec, undo), {id:undo, state:'applying', plan:{summary:{id:undo}}, result:null, code:null});
  assert.equal(JSON.parse(fs.readFileSync(rollbackJournalFile(w.spec))).status, 'interrupted');
  w.injected.run = null;
  w.calls.length = 0;
  assert.equal((await w.apply()).status, 'rolled-back');
  assert.deepEqual(w.calls.slice(0, 2), [[undo, 'apply'], [undo, 'verify']]);
});

test('C12 daemon pause is translated by the CLI and leaves the next action pending', async t => {
  const w = await exercise(t, {running:true});
  w.injected.run = (id, method) => id === 'quiesce-stop-daemon' && method === 'apply' ? success : undefined;
  await assert.rejects(runMigrationPhase('rollback', w.spec, {apply:true, reviewHash:w.report.reviewHash}, {
    createDeps:() => w.deps, ...w.options
  }), error('MIGRATION_DAEMON_RUNNING'));
  assert.equal(state(w.spec, 'quiesce-writers').state, 'pending');
  assert.equal(w.calls.some(([id]) => id === 'quiesce-writers'), false);
  assert.equal(JSON.parse(fs.readFileSync(rollbackJournalFile(w.spec))).status, 'interrupted');
});

test('C13 resume rejects a different hash or changed forward transaction', async t => {
  const w = await exercise(t);
  w.injected.run = () => ({ok:false, code:'CUT'});
  await assert.rejects(w.apply(), error('CUT'));
  w.calls.length = 0;
  await assert.rejects(w.apply({reviewHash:'0'.repeat(64)}), error('MIGRATION_ROLLBACK_REVIEW_MISMATCH'));
  fs.appendFileSync(forwardTransactionFile(w.spec), ' ');
  await assert.rejects(w.apply(), error('ROLLBACK_TRANSACTION_CHANGED'));
  assert.deepEqual(w.calls, []);
});

test('C14 active locks are respected and stale lock owners are recorded', async t => {
  const w = await exercise(t);
  const {owner} = await import('../../deploy/plugin-migration.mjs');
  const lock = path.join(w.spec.evidence, 'migration.lock');
  fs.writeFileSync(lock, JSON.stringify(owner()));
  await assert.rejects(w.preview(), error('MIGRATION_LOCKED'));
  await assert.rejects(w.apply(), error('MIGRATION_LOCKED'));
  const dead = {pid:2147483647, createdAt:'2024-01-01T00:00:00.000Z'};
  fs.writeFileSync(lock, JSON.stringify(dead));
  await w.preview();
  assert.deepEqual(JSON.parse(fs.readFileSync(lock)), dead);
  assert.deepEqual((await w.apply()).recoveredLocks, [dead]);
  assert.equal(fs.existsSync(lock), false);
});

test('C15 rollback journal blocks both forward apply and verify', async t => {
  const w = await exercise(t);
  await w.apply();
  await assert.rejects(migrationApply(w.spec, w.deps, {
    reviewHash:w.tx.reviewHash, stepFactory:w.options.stepFactory
  }), error('MIGRATION_ROLLBACK_STARTED'));
  await assert.rejects(migrationVerify(w.spec, w.deps), error('MIGRATION_ROLLBACK_STARTED'));
});

test('C16 a nonserializable plan does not rewrite the journal', async t => {
  const w = await exercise(t);
  const journalFile = rollbackJournalFile(w.spec);
  let before;
  w.injected.run = () => {
    before = fs.readFileSync(journalFile);
    return {unserializable:() => 1};
  };
  await assert.rejects(w.apply(), error('MIGRATION_PLAN_NOT_SERIALIZABLE'));
  assert.deepEqual(fs.readFileSync(journalFile), before);
});

test('C19 interrupted preview returns original hash and first unfinished row without writing', async t => {
  const w = await exercise(t);
  w.injected.run = () => ({ok:false, code:'CUT'});
  await assert.rejects(w.apply(), error('CUT'));
  const file = rollbackPreviewFile(w.spec);
  const bytes = fs.readFileSync(file);
  const host = await w.deps.resolveReviewedHost({paseoInstallRoot:w.spec.paseoInstallRoot, rehearsalRoot:w.spec.rehearsalRoot});
  assert.deepEqual(await w.preview(), {
    version:1, phase:'migration-rollback-preview', dryRun:true, ok:true, blockers:[],
    operation:w.spec.operation, actions:w.report.actions, reviewHash:w.report.reviewHash,
    reviewedHost:{
      version:host.version,
      paseoExeSha256:host.entry.installIdentity.paseoExe.sha256,
      appAsarSha256:host.entry.installIdentity.appAsar.sha256
    },
    alreadyRolledBack:false, resume:true, stoppedAt:{id:undo, state:'pending', code:'CUT'}
  });
  assert.deepEqual(fs.readFileSync(file), bytes);
});

async function cutForward(t, at, {coordinator = false} = {}) {
  const mod = await api();
  const w = await world(t);
  if (coordinator) seedCoordinator(w.spec, w.processes);
  const cut = new Error('after forward effect');
  await assert.rejects(forward(w, cutFactory(migrationStepFactory, (name, method, when) => {
    if (name === at && method === 'apply' && when === 'after') throw cut;
  })), error => error === cut);
  const tx = JSON.parse(fs.readFileSync(forwardTransactionFile(w.spec)));
  assert.equal(tx.steps.find(row => row.name === at).journal, null);
  return {...w, tx, action:id => realEngineFactory(mod)(id, {...w, tx, stepFactory:migrationStepFactory})};
}

test('C20 undo stop-daemon restarts exactly once even with a null forward journal', async t => {
  const w = await cutForward(t, 'stop-daemon');
  const action = w.action('undo-stop-daemon');
  const plan = await action.plan();
  for (let i = 0; i < 2; i++) {
    assert.equal((await action.apply(plan)).ok, true);
    assert.equal((await action.verify(plan)).ok, true);
  }
  assert.equal(w.paseo.state.calls.filter(call => call === 'daemonStart').length, 1);
});

test('C21 undo publish restores runtime, projection record and locator bytes without changing plugin state', async t => {
  const w = await cutForward(t, 'publish-projections');
  const action = w.action('undo-publish-projections');
  const row = w.tx.steps.find(step => step.name === 'publish-projections');
  const {sha} = await import('../../deploy/platform.mjs');
  const runtime = path.join(w.spec.registry, 'terminal-chat-runtime.json');
  const enabled = w.paseo.state.row.enabled;
  const plan = await action.plan();
  for (let i = 0; i < 2; i++) {
    assert.equal((await action.apply(plan)).ok, true);
    assert.equal((await action.verify(plan)).ok, true);
    assert.equal(fs.existsSync(projectionsRecordFile(w.spec)), false);
    assert.equal(sha(fs.readFileSync(runtime)), row.plan.restore.runtime.beforeSha256);
    assert.equal(w.paseo.state.row.enabled, enabled);
    for (const [key, entry] of Object.entries(row.plan.restore.locator.restore.files)) {
      const loc = row.plan.restore.locator.summary.files[key].path;
      assert.deepEqual(fs.existsSync(loc) ? fs.readFileSync(loc) : null, entry.existed ? Buffer.from(entry.beforeBase64, 'base64') : null);
    }
  }
});

test('C22 undo import restores absent host runtime and verifies it', async t => {
  const w = await cutForward(t, 'import-settings');
  const file = path.join(w.spec.home, 'plugin-settings', 'terminal-claude-provider', 'runtime.json');
  assert.equal(fs.existsSync(file), true);
  const action = w.action('undo-import-settings');
  const plan = await action.plan();
  assert.equal((await action.apply(plan)).ok, true);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await action.verify(plan)).ok, true);
});

test('C23 undo writers restores stop-request and refuses drift', async t => {
  const w = await cutForward(t, 'verify-writers-exited', {coordinator:true});
  const file = path.join(w.spec.registry, 'stop-request.json');
  const previous = fs.readFileSync(file);
  const action = w.action('undo-verify-writers-exited');
  const plan = await action.plan();
  fs.writeFileSync(file, '{}');
  assert.equal((await action.apply(plan)).code, 'COORDINATOR_STOP_REQUEST_DRIFT');
  assert.equal(fs.readFileSync(file, 'utf8'), '{}');
  fs.writeFileSync(file, previous);
  assert.equal((await action.apply(plan)).ok, true);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await action.verify(plan)).ok, true);
});

test('C24 keep actions return their reason without calling the forward factory', async () => {
  const w = await completedReplayWorld();
  const actualFactory = realEngineFactory(await api());
  for (const [id, code] of [
    ['keep-settings-export', 'SETTINGS_EXPORT_KEPT'], ['keep-maintenance-snapshot', 'MAINTENANCE_SNAPSHOT_KEPT'],
    ['keep-verify-revision', 'REVISION_CHECK_ONLY']
  ]) {
    const action = actualFactory(id, {...w, stepFactory:() => assert.fail('keep called the forward factory')});
    const plan = await action.plan();
    assert.deepEqual(plan.summary, {step:ROLLBACK_ACTIONS[id].step, kept:code});
    assert.equal(plan.digest, migrationReviewHash(plan.summary));
    assert.deepEqual(await action.apply(plan), {ok:true, result:{code}});
    assert.deepEqual(await action.verify(plan), success);
  }
});

test('C25 quiesce disables, stops daemon and clears its temporary writer request', async t => {
  const w = await exercise(t, {real:true, running:true});
  await w.deps.pluginCli.enable();
  seedCoordinator(w.spec, w.processes);
  w.paseo.state.calls.length = 0;
  for (const id of ['quiesce-disable-plugin', 'quiesce-stop-daemon', 'quiesce-writers']) {
    const action = w.actualFactory(id, {...w, stepFactory:migrationStepFactory});
    const plan = await action.plan();
    const applied = await action.apply(plan);
    assert.notEqual(applied?.ok, false);
    assert.equal((await action.verify(plan)).ok, true);
  }
  assert.deepEqual(w.paseo.state.calls.filter(call => ['disable', 'daemonStop'].includes(call)), ['disable', 'daemonStop']);
  assert.equal(fs.existsSync(path.join(w.spec.registry, 'coordinator.lock')), false);
  assert.equal(fs.existsSync(path.join(w.spec.registry, 'stop-request.json')), false);
});

test('C26 synthetic daemon start and stop are both idempotent', async t => {
  const w = await exercise(t);
  for (const id of ['start-daemon-for-rollback', 'stop-daemon-after-rollback']) {
    const action = w.actualFactory(id, w);
    const plan = await action.plan();
    for (let i = 0; i < 2; i++) {
      assert.notEqual((await action.apply(plan))?.ok, false);
      assert.equal((await action.verify(plan)).ok, true);
    }
  }
  assert.deepEqual(w.paseo.state.calls.filter(call => ['daemonStart', 'daemonStop'].includes(call)), ['daemonStart', 'daemonStop']);
});

let completedReplay;
function completedReplayWorld() {
  completedReplay ??= (async () => {
    const w = await world({after: dispose => cleanup.push(dispose)});
    return {...w, tx:await forward(w, migrationStepFactory)};
  })();
  return completedReplay;
}
async function daemonReplay(t, cutAt) {
  const mod = await api();
  const initial = cutAt !== 'start-daemon-for-rollback';
  const w = await (initial ? completedReplayWorld() : world(t));
  const {spec, deps, paseo} = w;
  let tx = w.tx;
  if (!initial) {
    const cut = new Error('stop forward after import');
    await assert.rejects(forward(w, cutFactory(migrationStepFactory, (id, method, when) => {
      if (id === 'import-settings' && method === 'apply' && when === 'after') throw cut;
    })), error => error === cut);
    tx = JSON.parse(fs.readFileSync(forwardTransactionFile(spec)));
  }
  const noop = {plan:() => ({}), apply:() => success, verify:() => success};
  const actionFactory = (id, context) => ({
    id, ...(ROLLBACK_ACTIONS[id].sets ? mod.engineRollbackActionFactory(id, context) : noop)
  });
  function snapshot() {
    return [tree(spec.rehearsalRoot), paseo.state.running];
  }
  async function run(interrupt) {
    paseo.state.running = initial;
    paseo.state.calls.length = 0;
    const {reviewHash, actions} = await mod.migrationRollbackPreview(spec, deps, {actionFactory});
    assert.ok(actions.includes(cutAt));
    const options = {reviewHash, stepFactory:migrationStepFactory, actionFactory};
    if (interrupt) {
      const fault = new Error('after daemon command changed state');
      options.actionFactory = (id, context) => {
        const action = actionFactory(id, context);
        if (id !== cutAt) return action;
        return {...action, async apply(plan) {
          await action.apply(plan);
          throw fault;
        }};
      };
      await assert.rejects(mod.migrationRollbackApply(spec, deps, options), error => error === fault);
      assert.equal(state(spec, cutAt).state, 'applying');
      options.actionFactory = actionFactory;
    }
    const finished = await mod.migrationRollbackApply(spec, deps, options);
    assert.equal(finished.status, 'rolled-back');
    assert.equal(finished.forwardReviewHash, tx.reviewHash);
    return {snapshot:snapshot(), calls:paseo.state.calls.filter(call => ['daemonStart','daemonStop'].includes(call))};
  }
  const journalFile = rollbackJournalFile(spec);
  try {
    const uninterrupted = await run(false);
    fs.unlinkSync(journalFile);
    assert.deepEqual(await run(true), uninterrupted);
  } finally {
    fs.rmSync(journalFile, {force:true});
  }
}

for (const [id, meta] of Object.entries(ROLLBACK_ACTIONS)) {
  if (!meta.sets) continue;
  test('R1 resumes after ' + id + ' takes effect without another daemon command', async t => daemonReplay(t, id));
}

test('R1 applying transition rejects an unexpected daemon state without calling apply', async t => {
  const w = await exercise(t, {running:true});
  const target = 'quiesce-stop-daemon';
  const interruption = new Error('before daemon command');
  w.injected.run = (id, method) => {
    if (id === target && method === 'apply') throw interruption;
  };
  await assert.rejects(w.apply(), error => error === interruption);
  const file = rollbackJournalFile(w.spec);
  const before = fs.readFileSync(file);
  const beforeMtime = fs.statSync(file).mtimeMs;
  const product = tree(w.spec.home);
  w.injected.run = null;
  w.calls.length = 0;
  w.deps.pluginCli.daemonStatus = () => ({localDaemon:'unknown'});
  await assert.rejects(w.apply(), {message:'MIGRATION_DAEMON_STATE', pause:'MIGRATION_DAEMON_NOT_RUNNING'});
  assert.deepEqual(w.calls, []);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.statSync(file).mtimeMs, beforeMtime);
  assert.deepEqual(tree(w.spec.home), product);
});

function pauseClassification(deps) {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  return {
    entered, resume,
    deps:{...deps, async classify(spec) {
      entered.resolve();
      await resume.promise;
      return deps.classify(spec);
    }}
  };
}

function fakeForwardStep(name, onApply = () => {}) {
  return {
    name, plan:() => ({summary:{name}}),
    apply() { onApply(); return {journal:null}; },
    verify:() => success
  };
}

async function interruptFirstForward(w, reviewHash) {
  const stepFactory = name => ({name, plan:() => ({ok:false, code:'FORWARD_PLAN_PAUSE'})});
  await assert.rejects(migrationApply(w.spec, w.deps, {reviewHash, stepFactory}), error('FORWARD_PLAN_PAUSE'));
}

test('C27 forward apply waiting on preview refuses a completed rollback without writing', async t => {
  const {migrationRollbackApply, migrationRollbackPreview} = await api();
  const w = await world(t, true);
  const {spec, deps} = w;
  const {reviewHash} = await migrationPreview(spec, deps);
  const paused = pauseClassification(deps);
  let forwardCalls = 0;
  const pending = migrationApply(spec, paused.deps, {
    reviewHash, stepFactory:name => fakeForwardStep(name, () => { forwardCalls++; })
  });
  pending.catch(paused.entered.reject);
  try {
    await paused.entered.promise;
    await interruptFirstForward(w, reviewHash);
    const report = await migrationRollbackPreview(spec, deps);
    assert.deepEqual(report.actions, []);
    const rolledBack = await migrationRollbackApply(spec, deps, {reviewHash:report.reviewHash, stepFactory:name => fakeForwardStep(name)});
    assert.equal(rolledBack.status, 'rolled-back');
    const files = [forwardTransactionFile(spec), rollbackJournalFile(spec)];
    const before = files.map(file => fs.readFileSync(file));
    paused.resume.resolve();
    await assert.rejects(pending, error('MIGRATION_ROLLBACK_STARTED'));
    assert.equal(forwardCalls, 0);
    assert.deepEqual(files.map(file => fs.readFileSync(file)), before);
    assert.equal(fs.existsSync(path.join(spec.evidence, 'migration.lock')), false);
  } finally {
    paused.resume.resolve();
    await pending.catch(() => {});
  }
});

for (const [scenario, phase] of [['C28', 'apply'], ['C29', 'preview']]) {
  const behavior = phase === 'apply' ? 'rejects a forward transaction that completed during review'
    : 'locks out forward apply and rejects external journal drift';
  test(scenario + ' rollback ' + phase + ' ' + behavior, async t => {
    const {migrationRollbackApply, migrationRollbackPreview} = await api();
    const w = await world(t, true);
    const {spec, deps} = w;
    const {reviewHash} = await migrationPreview(spec, deps);
    await interruptFirstForward(w, reviewHash);
    const report = await migrationRollbackPreview(spec, deps);
    assert.deepEqual(report.actions, []);
    const previewBefore = fs.readFileSync(rollbackPreviewFile(spec));
    const paused = pauseClassification(deps);
    const pending = phase === 'apply'
      ? migrationRollbackApply(spec, paused.deps, {reviewHash:report.reviewHash, stepFactory:name => fakeForwardStep(name)})
      : migrationRollbackPreview(spec, paused.deps);
    pending.catch(paused.entered.reject);
    try {
      await paused.entered.promise;
      const applyForward = () => migrationApply(spec, deps, {reviewHash, stepFactory:name => fakeForwardStep(name)});
      const forwardFile = forwardTransactionFile(spec);
      if (phase === 'apply') {
        assert.equal((await applyForward()).status, 'applied');
      } else {
        const lockedBytes = fs.readFileSync(forwardFile);
        await assert.rejects(applyForward(), error('MIGRATION_LOCKED'));
        assert.deepEqual(fs.readFileSync(forwardFile), lockedBytes);
        fs.appendFileSync(forwardFile, ' ');
      }
      const forwardBefore = fs.readFileSync(forwardFile);
      paused.resume.resolve();
      await assert.rejects(pending, error('STALE_ROLLBACK_PREVIEW'));
      assert.deepEqual(fs.readFileSync(forwardTransactionFile(spec)), forwardBefore);
      assert.deepEqual(fs.readFileSync(rollbackPreviewFile(spec)), previewBefore);
      assert.equal(fs.existsSync(rollbackJournalFile(spec)), false);
      assert.equal(fs.existsSync(path.join(spec.evidence, 'migration.lock')), false);
    } finally {
      paused.resume.resolve();
      await pending.catch(() => {});
    }
  });
}
