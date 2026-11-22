import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {migrationApply, migrationPreview, migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory, runMigrationPhase} from '../../deploy/plugin-migration-wiring.mjs';
import {maintenanceMarkerFile} from '../../deploy/plugin-migration-data.mjs';
import {activationPermitFile} from '../../deploy/plugin-migration-activation-contract.mjs';
import {
  FORWARD_STEPS, forwardTransactionFile, migrationAgentsRoot, rollbackJournalFile, rollbackPreviewFile
} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, directoryRow} from './plugin-p1-mg4-world.mjs';

const api = () => import('../../deploy/plugin-migration-rollback.mjs');
const error = code => ({code});
const pass = {ok:true};
const expected = [
  'undo-commit-activation', 'undo-stop-management-daemon', 'undo-publish-projections', 'undo-import-settings',
  'keep-verify-revision', 'undo-install-git-plugin', 'reinstall-directory-plugin', 'undo-start-management-daemon',
  'undo-clear-provider-override', 'project-sessions', 'keep-maintenance-snapshot', 'undo-verify-writers-exited',
  'undo-stop-daemon', 'undo-disable-old-plugin', 'keep-settings-export', 'stop-daemon-after-rollback', 'clear-maintenance'
];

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

async function world(t, {forward = true, real = false, independent = real} = {}) {
  const spec = await (independent ? buildR7bWorld(t) : isolatedEvidence());
  const paseo = createFakePaseo(spec, {row:directoryRow(spec.liveDirectoryPlugin, true)});
  const {deps} = createFakeDeps(spec, paseo);
  const stepFactory = name => ({
    name, plan: () => ({summary:{name}}), apply: () => ({journal:null}), verify: () => pass
  });
  const tx = forward ? await migrationApply(spec, deps, {
    stepFactory: real ? migrationStepFactory : stepFactory, reviewHash:(await migrationPreview(spec, deps)).reviewHash
  }) : null;
  if (forward && !real) paseo.state.running = false;
  const actionFactory = id => ({
    id, plan: () => ({}),
    apply() {
      if (id === 'undo-stop-management-daemon' || id === 'undo-stop-daemon') paseo.state.running = true;
      if (id === 'undo-start-management-daemon' || id === 'stop-daemon-after-rollback') paseo.state.running = false;
      return pass;
    },
    verify: () => pass
  });
  return {spec, deps, paseo, tx, stepFactory, actionFactory};
}

function assertNoApplyWrites(spec) {
  assert.equal(fs.existsSync(rollbackJournalFile(spec)), false);
  assert.equal(fs.existsSync(path.join(spec.evidence, 'migration.lock')), false);
}

test('C3 missing forward transaction is rejected without writes', async t => {
  const {migrationRollbackPreview, migrationRollbackApply} = await api();
  const {spec, deps, stepFactory} = await world(t, {forward:false});
  const before = fs.readdirSync(spec.evidence);
  await assert.rejects(migrationRollbackPreview(spec, deps), error('ROLLBACK_NO_TRANSACTION'));
  await assert.rejects(migrationRollbackApply(spec, deps, {stepFactory}), error('ROLLBACK_NO_TRANSACTION'));
  assert.deepEqual(fs.readdirSync(spec.evidence), before);
});

test('C4 real migrate produces the complete stopped-daemon preview', async t => {
  const {migrationRollbackPreview} = await api();
  const {spec, deps, tx} = await world(t, {real:true});
  const report = await migrationRollbackPreview(spec, deps);
  assert.equal(tx.status, 'applied');
  assert.deepEqual(tx.steps.map(row => row.name), FORWARD_STEPS['migrate-plugin']);
  assert.equal(report.ok, true);
  assert.equal(report.inputs.daemon, 'stopped');
  assert.deepEqual(report.actions, expected);
  assert.equal(report.reviewHash, migrationReviewHash(report.inputs));
  assert.deepEqual(JSON.parse(fs.readFileSync(rollbackPreviewFile(spec))), report);
});

test('C5 review binds each observed input independently', async t => {
  const {migrationRollbackPreview} = await api();
  const {spec, deps, paseo, actionFactory} = await world(t);
  const preview = () => migrationRollbackPreview(spec, deps, {actionFactory});
  const initial = await preview();
  const files = [
    ['config', spec.config], ['marker', maintenanceMarkerFile(spec)], ['permit', activationPermitFile(spec)],
    ['runtime', path.join(spec.registry, 'terminal-chat-runtime.json')], ['stopRequest', path.join(spec.registry, 'stop-request.json')],
    ['install', path.join(spec.install, 'extra')], ['transactionSha256', forwardTransactionFile(spec)],
    ['rollbackArtifact', spec.rollbackArtifact.path]
  ];
  for (const [key, file] of files) {
    const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
    fs.appendFileSync(file, ' ');
    const next = await preview();
    const changed = Object.keys(initial.inputs).filter(name => !same(initial.inputs[name], next.inputs[name]));
    assert.deepEqual(changed, [Object.hasOwn(initial.inputs.files, key) ? 'files' : key], key);
    if (changed[0] === 'files') {
      assert.deepEqual(Object.keys(initial.inputs.files).filter(name => initial.inputs.files[name] !== next.inputs.files[name]), [key]);
    }
    assert.notEqual(next.reviewHash, initial.reviewHash, key);
    if (before === null) fs.unlinkSync(file);
    else fs.writeFileSync(file, before);
  }
  paseo.state.running = true;
  const running = await preview();
  assert.deepEqual(Object.keys(initial.inputs).filter(name => !same(initial.inputs[name], running.inputs[name])), ['daemon', 'plugin', 'actions']);
  assert.deepEqual(running.actions.slice(0, 3), ['quiesce-disable-plugin', 'quiesce-stop-daemon', 'quiesce-writers']);
  assert.notEqual(running.reviewHash, initial.reviewHash);
});

function same(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

test('C6 blockers prevent apply without creating a journal or a lock', async t => {
  const {migrationRollbackPreview, migrationRollbackApply} = await api();
  const {spec, deps, actionFactory, stepFactory} = await world(t);
  const originalGate = deps.registryGate, originalClassify = deps.classify;
  const backup = fs.readFileSync(spec.rollbackArtifact.path);
  const cases = [
    ['ROLLBACK_GATE_BLOCKED', () => { deps.registryGate = () => ({active:[{terminalId:'test-terminal', kind:'traditional-registration'}], safe:true}); }],
    ['ROLLBACK_GATE_BLOCKED', () => { deps.registryGate = () => ({active:[], safe:false}); }],
    ['MAINTENANCE_DATA_BLOCKING', () => {
      deps.classify = input => {
        assert.deepEqual(input, {registry:spec.registry, agentsRoot:migrationAgentsRoot(spec)});
        return {blocking:true, counts:{ORPHAN:1}};
      };
    }],
    ['ROLLBACK_ARTIFACT_INVALID', () => fs.appendFileSync(spec.rollbackArtifact.path, 'x'),
      () => fs.writeFileSync(spec.rollbackArtifact.path, backup)],
    ['ROLLBACK_DIRECTORY_PLUGIN_MISSING', () => fs.renameSync(spec.liveDirectoryPlugin, spec.liveDirectoryPlugin + '-old'),
      () => fs.renameSync(spec.liveDirectoryPlugin + '-old', spec.liveDirectoryPlugin)]
  ];
  for (const [code, change, restore] of cases) {
    change();
    const report = await migrationRollbackPreview(spec, deps, {actionFactory});
    assert.equal(report.ok, false);
    assert.deepEqual(report.blockers, [{code, detail:null}]);
    await assert.rejects(migrationRollbackApply(spec, deps, {actionFactory, stepFactory, reviewHash:report.reviewHash}), {
      code:'ROLLBACK_PREVIEW_BLOCKED', detail:[code]
    });
    assertNoApplyWrites(spec);
    deps.registryGate = originalGate;
    deps.classify = originalClassify;
    restore?.();
  }
});

test('C7 apply rejects a stale hash without writing evidence', async t => {
  const {migrationRollbackPreview, migrationRollbackApply} = await api();
  const {spec, deps, actionFactory, stepFactory} = await world(t);
  const report = await migrationRollbackPreview(spec, deps, {actionFactory});
  fs.appendFileSync(spec.config, ' ');
  await assert.rejects(migrationRollbackApply(spec, deps, {actionFactory, stepFactory, reviewHash:report.reviewHash}), error('STALE_ROLLBACK_PREVIEW'));
  assertNoApplyWrites(spec);
});

test('C17 an interrupted forward plan produces an empty rollback', async t => {
  const {migrationRollbackPreview, migrationRollbackApply} = await api();
  const {spec, deps} = await world(t, {forward:false});
  const stepFactory = name => ({name, plan:() => ({ok:false, code:'PLAN_STOP'})});
  await assert.rejects(migrationApply(spec, deps, {stepFactory, reviewHash:(await migrationPreview(spec, deps)).reviewHash}), error('PLAN_STOP'));
  const report = await migrationRollbackPreview(spec, deps);
  assert.deepEqual(report.actions, []);
  assert.deepEqual(report.inputs.forward.stoppedAt, {name:'export-settings', state:'pending', code:'PLAN_STOP'});
  const journal = await migrationRollbackApply(spec, deps, {stepFactory, reviewHash:report.reviewHash});
  assert.equal(journal.status, 'rolled-back');
  assert.deepEqual(journal.actions, []);
});

test('C18 update with a planned git switch cannot be rolled back', async t => {
  const {migrationRollbackPreview} = await api();
  const {spec, deps, paseo, stepFactory} = await world(t, {independent:true});
  const {gitRow} = await import('./plugin-p1-mg4-world.mjs');
  const {pluginProvider} = await import('../../deploy/plugin-migration-activation-contract.mjs');
  const {checkoutCandidate} = await import('./plugin-p1-mg3c-world.mjs');
  const update = {...spec, operation:'update-plugin', evidence:spec.evidence + '-update'};
  delete update.legacyHistory;
  delete update.liveDirectoryPlugin;
  const {randomUUID} = await import('node:crypto');
  const checkout = checkoutCandidate(update, randomUUID());
  const row = gitRow(update, checkout, 'b'.repeat(40), true);
  paseo.state.row = row;
  paseo.state.running = true;
  const config = JSON.parse(fs.readFileSync(update.config, 'utf8'));
  const runtime = JSON.parse(fs.readFileSync(path.join(update.registry, 'terminal-chat-runtime.json'), 'utf8'));
  config.agents.providers['terminal-claude'] = pluginProvider(update, runtime, checkout);
  fs.writeFileSync(update.config, JSON.stringify(config));
  await migrationApply(update, deps, {stepFactory, reviewHash:(await migrationPreview(update, deps)).reviewHash});
  await assert.rejects(migrationRollbackPreview(update, deps), error('ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED'));
  assert.equal(fs.existsSync(rollbackPreviewFile(update)), false);
});

test('W1 rollback without apply returns preview and only its evidence', async t => {
  const {spec, deps, actionFactory} = await world(t);
  const report = await runMigrationPhase('rollback', spec, {}, {createDeps:() => deps, actionFactory});
  assert.equal(report.dryRun, true);
  assert.equal(fs.existsSync(rollbackPreviewFile(spec)), true);
  assertNoApplyWrites(spec);
});

test('W2 rollback validates the required hash before constructing deps', async () => {
  let depsCalls = 0;
  for (const reviewHash of [undefined, 'z'.repeat(64), 'a'.repeat(63), 'A'.repeat(64)]) {
    await assert.rejects(runMigrationPhase('rollback', {}, {apply:true, reviewHash}, {
      createDeps() { depsCalls++; return {}; }
    }), error('MIGRATION_REVIEW_HASH_REQUIRED'));
  }
  assert.equal(depsCalls, 0);
});

test('W3 rollback apply uses injected actions and forwards the step factory', async t => {
  const {spec, deps, actionFactory, stepFactory} = await world(t);
  let passedFactory;
  const factory = (id, context) => {
    const action = actionFactory(id);
    if (context.stepFactory) passedFactory = context.stepFactory;
    return action;
  };
  const injected = {createDeps:() => deps, actionFactory:factory, stepFactory};
  const {reviewHash} = await runMigrationPhase('rollback', spec, {}, injected);
  const journal = await runMigrationPhase('rollback', spec, {apply:true, reviewHash}, injected);
  assert.equal(journal.status, 'rolled-back');
  assert.equal(passedFactory, stepFactory);
});

test('W4 CLI rejects missing rollback hash and unknown phase before constructing real deps', async t => {
  const {spec} = await world(t, {forward:false});
  const specFile = path.join(spec.state, 'rollback-cli-spec.json');
  fs.writeFileSync(specFile, JSON.stringify(spec));
  const cli = path.resolve(import.meta.dirname, '../../deploy/terminal-chat-deploy.mjs');
  for (const [phase, flags, code] of [
    ['rollback', ['--apply'], 'MIGRATION_REVIEW_HASH_REQUIRED'], ['future', [], 'MIGRATION_PHASE_NOT_IMPLEMENTED']
  ]) {
    const child = spawnSync(process.execPath, [cli, phase, ...flags, '--spec', specFile], {encoding:'utf8', windowsHide:true});
    assert.equal(child.status, 2, child.stderr);
    assert.match(child.stderr, new RegExp(code));
  }
});

test('R2 both rollback evidence paths are reserved before deps construction', async t => {
  const {spec} = await world(t, {forward:false});
  for (const file of [rollbackJournalFile(spec), rollbackPreviewFile(spec)]) {
    const bad = {...spec, backup:file};
    assert.throws(() => validateMigrationSpec(bad), {code:'MIGRATION_SPEC_INVALID', detail:'evidence'});
    await assert.rejects(migrationApply(bad, {}), {code:'MIGRATION_SPEC_INVALID', detail:'evidence'});
    let depCalls = 0;
    await assert.rejects(runMigrationPhase('rollback', bad, {}, {
      createDeps() { depCalls++; return {}; }
    }), {code:'MIGRATION_SPEC_INVALID', detail:'evidence'});
    assert.equal(depCalls, 0);
  }
});
