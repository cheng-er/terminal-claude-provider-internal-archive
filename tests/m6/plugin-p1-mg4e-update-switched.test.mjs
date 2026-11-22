import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {syncBuiltinESMExports} from 'node:module';
import test from 'node:test';
import {encode, registryGate} from '../../deploy/engine.mjs';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {PLUGIN_ID} from '../../deploy/paseo-plugin-cli.mjs';
import {sha} from '../../deploy/platform.mjs';
import {activationPermitFile, maintenanceInProgress} from '../../deploy/plugin-migration-activation-contract.mjs';
import {maintenanceMarkerFile, readOrdinary} from '../../deploy/plugin-migration-data.mjs';
import {
  forwardTransactionFile, rollbackJournalFile, rollbackPreviewFile
} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {migrationRollbackApply, migrationRollbackPreview} from '../../deploy/plugin-migration-rollback.mjs';
import {migrationApply, migrationPreview, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow} from './plugin-p1-mg4-world.mjs';

const mutatingCommands = new Set(['remove', 'install', 'installDirectory', 'enable', 'disable', 'daemonStart', 'daemonStop', 'update']);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const hostSettings = spec => path.join(spec.home, 'plugin-settings', PLUGIN_ID);

const execFileSync = childProcess.execFileSync;
test.before(() => {
  const self = JSON.stringify({pid: process.pid});
  const query = "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$v.pid);";
  let cached;
  childProcess.execFileSync = (file, args, options) => {
    const sameProcess = file === 'powershell.exe' && options?.input === self && args[2] === '-EncodedCommand';
    const script = sameProcess ? Buffer.from(args[3], 'base64').toString('utf16le') : '';
    if (!script.includes(query)) return execFileSync(file, args, options);
    if (cached === undefined) {
      const output = execFileSync(file, args, options);
      assert.equal(JSON.parse(output).pid, process.pid);
      cached = output;
    }
    return cached;
  };
  syncBuiltinESMExports();
});

test.after(() => {
  childProcess.execFileSync = execFileSync;
  syncBuiltinESMExports();
});

function diskTree(root) {
  const entries = {};
  function visit(file, relative) {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return;
    assert.equal(stat.isSymbolicLink(), false, file);
    entries[relative] = stat.isDirectory() ? null : sha(fs.readFileSync(file));
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name), path.posix.join(relative, name));
    }
  }
  visit(root, '.');
  return entries;
}

function captureS0({spec, paseo}) {
  const registry = name => readOrdinary(path.join(spec.registry, name));
  return {
    config: readJson(spec.config),
    runtime: registry('terminal-chat-runtime.json'),
    bindings: registry('bindings.json'),
    protectedRoots: registry('terminal-chat-protected-roots.json'),
    projections: readOrdinary(path.join(spec.evidence, 'migration-projections.json')),
    permit: readOrdinary(activationPermitFile(spec)),
    marker: readOrdinary(maintenanceMarkerFile(spec)),
    install: diskTree(spec.install),
    hostSettings: diskTree(hostSettings(spec)),
    plugin: structuredClone(paseo.state.row),
    daemon: paseo.state.running ? 'running' : 'stopped'
  };
}

function assertS0(w, daemon = w.before.daemon) {
  const actual = captureS0(w);
  const expected = {...w.before, daemon};
  for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], 'S0 ' + key);
}

async function setup(t) {
  const spec = validateMigrationSpec(await buildR7bWorld(t));
  const root = fs.realpathSync(spec.rehearsalRoot);
  for (const name of ['sdk', 'vendor']) {
    const directory = path.join(spec.install, name);
    fs.renameSync(directory, path.join(root, 'unused-r7b-' + name));
  }
  const paseo = createFakePaseo(spec, {row: directoryRow(spec.liveDirectoryPlugin, true), running: false});
  const {deps, world} = createFakeDeps(spec, paseo);
  deps.registryGate = async input => {
    const {gate, active} = await registryGate(input, spec.source);
    return {safe: gate.safe === true, active};
  };
  deps.classify = ({registry, agentsRoot}) => classifyMaintenance({registry, agentsRoot: agentsRoot ?? path.join(spec.home, 'agents')});
  const w = {spec, paseo, deps, world};
  w.before = captureS0(w);
  await paseo.cli.daemonStart();
  return w;
}

async function runForward(spec, deps, cut) {
  const {reviewHash} = await migrationPreview(spec, deps);
  const stepFactory = cut ? cutFactory(migrationStepFactory, cut) : migrationStepFactory;
  const tx = await migrationApply(spec, deps, {reviewHash, stepFactory});
  assert.equal(tx.status, 'applied');
  return tx;
}

async function setupMigratedAndUpdated(t) {
  const w = await setup(t);
  await runForward(w.spec, w.deps);
  await w.paseo.cli.daemonStart();
  const {liveDirectoryPlugin, legacyHistory, ...previous} = w.spec;
  const updateSpec = validateMigrationSpec({
    ...previous,
    operation: 'update-plugin',
    commit: 'b'.repeat(40),
    evidence: path.join(previous.rehearsalRoot, 'update')
  });
  fs.mkdirSync(updateSpec.evidence, {recursive: true});
  await runForward(updateSpec, w.deps);
  return {...w, updateSpec};
}

function mutatingCalls(paseo, from = 0) {
  return paseo.state.calls.slice(from).filter(name => mutatingCommands.has(name));
}

function replacePermitBytes(spec, deps) {
  const permitPath = activationPermitFile(spec);
  const current = readJson(permitPath);
  const next = {
    ...current,
    commit: 'b'.repeat(40),
    committedAt: deps.now() + 1
  };
  const bytes = encode(next);
  fs.writeFileSync(permitPath, bytes);
  return bytes;
}

function pauseClassification(deps) {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  return {
    entered,
    resume,
    deps: {
      ...deps,
      async classify(input) {
        entered.resolve();
        await resume.promise;
        return deps.classify(input);
      }
    }
  };
}

test('E1 migrate rollback preview blocks after update switches version and apply rejects without writes', async t => {
  const w = await setupMigratedAndUpdated(t);
  await w.paseo.cli.daemonStart();
  w.paseo.state.calls.length = 0;

  const preview = await migrationRollbackPreview(w.spec, w.deps);
  assert.equal(preview.ok, false);
  assert.deepEqual(preview.blockers, [{code: 'ACTIVATION_PERMIT_DRIFT', detail: null}]);
  assert.deepEqual(mutatingCalls(w.paseo), []);

  const treeBeforeApply = diskTree(w.spec.rehearsalRoot);
  await assert.rejects(
    migrationRollbackApply(w.spec, w.deps, {reviewHash: preview.reviewHash, stepFactory: migrationStepFactory}),
    error => error?.code === 'ROLLBACK_PREVIEW_BLOCKED' && error.detail?.includes('ACTIVATION_PERMIT_DRIFT')
  );
  assert.deepEqual(diskTree(w.spec.rehearsalRoot), treeBeforeApply);
  assert.equal(fs.existsSync(path.join(w.spec.evidence, 'migration.lock')), false);
  assert.equal(fs.existsSync(rollbackJournalFile(w.spec)), false);
  assert.deepEqual(mutatingCalls(w.paseo), []);
});

test('E2 permit replaced after clean preview rejects in apply before first action without writes and releases lock', async t => {
  const w = await setup(t);
  await runForward(w.spec, w.deps);
  await w.paseo.cli.daemonStart();

  const preview = await migrationRollbackPreview(w.spec, w.deps);
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.deepEqual(preview.blockers, []);
  assert.deepEqual(preview.actions.slice(0, 3), ['quiesce-disable-plugin', 'quiesce-stop-daemon', 'quiesce-writers']);

  const paused = pauseClassification(w.deps);
  w.paseo.state.calls.length = 0;
  const pending = migrationRollbackApply(w.spec, paused.deps, {
    reviewHash: preview.reviewHash,
    stepFactory: migrationStepFactory
  });
  pending.catch(paused.entered.reject);
  let treeBeforeReplace;
  try {
    await paused.entered.promise;
    replacePermitBytes(w.spec, w.deps);
    treeBeforeReplace = diskTree(w.spec.rehearsalRoot);
    paused.resume.resolve();
    await assert.rejects(pending, {code: 'ACTIVATION_PERMIT_DRIFT'});
  } finally {
    paused.resume.resolve();
    await pending.catch(() => {});
  }
  assert.deepEqual(diskTree(w.spec.rehearsalRoot), treeBeforeReplace);
  assert.equal(fs.existsSync(rollbackJournalFile(w.spec)), false);
  assert.equal(fs.existsSync(path.join(w.spec.evidence, 'migration.lock')), false);
  assert.deepEqual(mutatingCalls(w.paseo), []);

  const w2 = await setup(t);
  await runForward(w2.spec, w2.deps);
  await w2.paseo.cli.daemonStart();
  const preview2 = await migrationRollbackPreview(w2.spec, w2.deps);
  assert.equal(preview2.ok, true, JSON.stringify(preview2.blockers));
  const cut = new Error('interrupt before disable');
  w2.paseo.state.before = name => {
    if (name === 'disable') throw cut;
  };
  await assert.rejects(
    migrationRollbackApply(w2.spec, w2.deps, {reviewHash: preview2.reviewHash, stepFactory: migrationStepFactory}),
    error => error === cut
  );
  w2.paseo.state.before = null;
  const journalFile = rollbackJournalFile(w2.spec);
  const journalBytesBefore = fs.readFileSync(journalFile);
  replacePermitBytes(w2.spec, w2.deps);
  w2.paseo.state.calls.length = 0;
  await assert.rejects(
    migrationRollbackApply(w2.spec, w2.deps, {reviewHash: preview2.reviewHash, stepFactory: migrationStepFactory}),
    {code: 'ACTIVATION_PERMIT_DRIFT'}
  );
  assert.deepEqual(fs.readFileSync(journalFile), journalBytesBefore);
  assert.equal(fs.existsSync(path.join(w2.spec.evidence, 'migration.lock')), false);
  assert.deepEqual(mutatingCalls(w2.paseo), []);
});

test('E2b permit replaced before calling apply rejects with ROLLBACK_PREVIEW_BLOCKED without writes', async t => {
  const w = await setup(t);
  await runForward(w.spec, w.deps);
  await w.paseo.cli.daemonStart();

  const preview = await migrationRollbackPreview(w.spec, w.deps);
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.deepEqual(preview.blockers, []);

  replacePermitBytes(w.spec, w.deps);
  const treeBeforeApply = diskTree(w.spec.rehearsalRoot);
  w.paseo.state.calls.length = 0;

  await assert.rejects(
    migrationRollbackApply(w.spec, w.deps, {reviewHash: preview.reviewHash, stepFactory: migrationStepFactory}),
    error => error?.code === 'ROLLBACK_PREVIEW_BLOCKED' && error.detail?.includes('ACTIVATION_PERMIT_DRIFT')
  );
  assert.deepEqual(diskTree(w.spec.rehearsalRoot), treeBeforeApply);
  assert.equal(fs.existsSync(path.join(w.spec.evidence, 'migration.lock')), false);
  assert.equal(fs.existsSync(rollbackJournalFile(w.spec)), false);
  assert.deepEqual(mutatingCalls(w.paseo), []);
});

test('E3 update spec rollback still rejects with ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED and zero writes', async t => {
  const w = await setupMigratedAndUpdated(t);
  await w.paseo.cli.daemonStart();
  const treeBefore = diskTree(w.spec.rehearsalRoot);
  w.paseo.state.calls.length = 0;

  await assert.rejects(migrationRollbackPreview(w.updateSpec, w.deps), {code: 'ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED'});
  await assert.rejects(
    migrationRollbackApply(w.updateSpec, w.deps, {reviewHash: '0'.repeat(64), stepFactory: migrationStepFactory}),
    {code: 'ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED'}
  );
  assert.deepEqual(diskTree(w.spec.rehearsalRoot), treeBefore);
  assert.equal(fs.existsSync(rollbackPreviewFile(w.updateSpec)), false);
  assert.equal(fs.existsSync(rollbackJournalFile(w.updateSpec)), false);
  assert.equal(fs.existsSync(path.join(w.updateSpec.evidence, 'migration.lock')), false);
  assert.deepEqual(mutatingCalls(w.paseo), []);
});

test('E4 normal applied migrate without update previews cleanly and rolls back to S0', async t => {
  const w = await setup(t);
  await runForward(w.spec, w.deps);

  const preview = await migrationRollbackPreview(w.spec, w.deps);
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.deepEqual(preview.blockers, []);
  const journal = await migrationRollbackApply(w.spec, w.deps, {
    reviewHash: preview.reviewHash,
    stepFactory: migrationStepFactory
  });
  assert.equal(journal.status, 'rolled-back');
  assert.equal(maintenanceInProgress(w.spec), false);
  assertS0(w);
});

test('E5 migration interrupted before commit-activation skips permit check and rolls back to S0', async t => {
  const w = await setup(t);
  const {reviewHash} = await migrationPreview(w.spec, w.deps);
  const interrupted = new Error('stop before commit-activation');
  const stepFactory = cutFactory(migrationStepFactory, (step, method, side) => {
    if (step === 'stop-management-daemon' && method === 'verify' && side === 'before') throw interrupted;
  });
  await assert.rejects(migrationApply(w.spec, w.deps, {reviewHash, stepFactory}), error => error === interrupted);

  const tx = readJson(forwardTransactionFile(w.spec));
  assert.equal(tx.status, 'interrupted');
  assert.equal(tx.steps.find(row => row.name === 'commit-activation').plan, null);

  const preview = await migrationRollbackPreview(w.spec, w.deps);
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.deepEqual(preview.blockers, []);
  const journal = await migrationRollbackApply(w.spec, w.deps, {
    reviewHash: preview.reviewHash,
    stepFactory: migrationStepFactory
  });
  assert.equal(journal.status, 'rolled-back');
  assertS0(w, 'stopped');
});

test('E6 independent probes throwing the same error code preserve both blockers in preview', async t => {
  const w = await setup(t);
  await runForward(w.spec, w.deps);
  await w.paseo.cli.daemonStart();

  const probeError = () => Object.assign(new Error('NON_REGULAR_FILE'), {code: 'NON_REGULAR_FILE'});
  const failingDeps = {
    ...w.deps,
    pluginRevision: () => { throw probeError(); },
    classify: async () => { throw probeError(); }
  };

  const preview = await migrationRollbackPreview(w.spec, failingDeps);
  assert.equal(preview.ok, false);
  assert.deepEqual(preview.blockers, [
    {code: 'NON_REGULAR_FILE', detail: null},
    {code: 'NON_REGULAR_FILE', detail: null}
  ]);
});
