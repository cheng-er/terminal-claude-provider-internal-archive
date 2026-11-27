import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test, {before, beforeEach, after} from 'node:test';
import {fixture, options, reviewedHostOptions} from '../../deploy/test-support.mjs';
import * as engine from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {PLUGIN_ID, pluginRevision} from '../../deploy/paseo-plugin-cli.mjs';
import {migrationApply, migrationPreflight, migrationPreview, migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {cliStepFactory} from '../../deploy/plugin-migration-cli-steps.mjs';
import {quiesceStepFactory} from '../../deploy/plugin-migration-quiesce-steps.mjs';
import {settingsStepFactory} from '../../deploy/plugin-migration-settings-steps.mjs';
import {maintenanceMarkerFile} from '../../deploy/plugin-migration-data.mjs';
import {
  ACTIVATION_PERMIT_KIND, LOCATOR_RELATIVE,
  activationPermitFile, maintenanceInProgress, pluginProvider, projectionsRecordFile,
} from '../../deploy/plugin-migration-activation-contract.mjs';
import {activationStepFactory} from '../../deploy/plugin-migration-activation-steps.mjs';
import {
  checkoutCandidate, legacyHistoryInput, withPluginsEnabled, withoutOwnedGlobalHooks,
} from './plugin-p1-mg3c-world.mjs';

const STEP = 'commit-activation';
const COMMIT = 'a'.repeat(40);
const OLD_COMMIT = 'b'.repeat(40);
const SECRET_PROVIDER = 'MG3c-A-commit-provider-secret-7733';
const round = x => JSON.parse(JSON.stringify(x));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

let spec, initial, readySeed, readyRow, readyReviewHash, readyLocatorBytes, cleanup, state, clock, rows, token, deps, mutatingCalls;

const roots = () => [...new Set([spec.registry, spec.home, spec.state, spec.stateRoot, spec.backup, spec.evidence])];
const smallRoots = () => [...new Set([spec.registry, spec.state, spec.stateRoot, spec.backup, spec.evidence])];
const hashes = () => roots().map(root => fs.existsSync(root) ? engine.tree(root) : null);
const blankRows = () => ({bridge: [], claude: [], desktop: [], unexpected: [], coordinator: []});
const runtimeFile = () => path.join(spec.registry, 'terminal-chat-runtime.json');
const locatorFile = installPath => path.join(installPath, ...LOCATOR_RELATIVE.split('/'));
const recordFile = () => projectionsRecordFile(spec);
const permitFile = () => activationPermitFile(spec);
const markerFile = () => maintenanceMarkerFile(spec);
const txFile = () => path.join(spec.evidence, 'migration-transaction.json');
const lockFile = () => path.join(spec.registry, 'coordinator.lock');
const stopFile = () => path.join(spec.registry, 'stop-request.json');

function createFactory(overrides = {}) {
  return (name, ctx) => {
    const base = quiesceStepFactory(name, ctx) ??
      settingsStepFactory(name, ctx) ??
      activationStepFactory(name, ctx) ??
      cliStepFactory(name, ctx);
    if (!base) return null;
    return overrides[name] ? overrides[name](base, ctx) : base;
  };
}

function makeDeps() {
  return {
    reviewedHostOptions: reviewedHostOptions(spec),
    now: () => clock,
    sleep: async ms => {
      clock += ms;
      if (fs.existsSync(stopFile()) && fs.existsSync(lockFile())) {
        rows = blankRows();
        fs.unlinkSync(lockFile());
      }
    },
    inventory: () => rows,
    registryGate: () => ({active: [], safe: true}),
    classify: () => ({items: [], counts: {}, blocking: false}),
    processIdentity: pid => state.running && pid === state.pid
      ? {pid: state.pid, createdAt: state.daemonCreatedAt, commandSha256: sha('paseo-daemon-' + state.pid)}
      : null,
    pluginRevision,
    pluginCli: {
      daemonStatus: async () => state.running
        ? {localDaemon: 'running', pid: state.pid}
        : {localDaemon: 'stopped'},
      list: async () => state.row ? [state.row] : [],
      configGet: async key => ({path: key, set: true, value: readJson(spec.config).agents?.providers ?? {}}),
      configSetJson: async () => { mutatingCalls++; },
      daemonStart: async () => {
        mutatingCalls++;
        state.running = true;
        state.pid += 1;
        state.daemonCreatedAt = new Date(clock + state.pid).toISOString();
      },
      daemonStop: async () => {
        mutatingCalls++;
        state.running = false;
      },
      disable: async () => {
        mutatingCalls++;
        if (state.row) {
          state.row.enabled = false;
          state.row.status = 'disabled';
        }
      },
      enable: async () => {
        mutatingCalls++;
        if (state.row) {
          state.row.enabled = true;
          state.row.status = 'running';
        }
        if (state.reformatOnEnable) {
          const cfg = readJson(spec.config);
          fs.writeFileSync(spec.config, JSON.stringify(cfg, null, 4) + '\n');
        }
      },
      remove: async () => {
        mutatingCalls++;
        fs.rmSync(path.join(spec.home, 'plugin-settings', PLUGIN_ID), {recursive: true, force: true});
        state.row = null;
      },
      install: async ({remote, ref}) => {
        mutatingCalls++;
        const uuid = randomUUID();
        const installPath = checkoutCandidate(spec, uuid);
        state.uuid = uuid;
        state.row = {
          id: PLUGIN_ID,
          path: installPath,
          enabled: true,
          status: 'running',
          installation: {identity: {kind: 'git', remote}, currentRevision: ref},
        };
      },
      update: async ({ref}) => {
        mutatingCalls++;
        if (state.uuid) {
          fs.rmSync(path.join(spec.home, 'plugins', PLUGIN_ID, state.uuid), {recursive: true, force: true});
        }
        const uuid = randomUUID();
        const installPath = checkoutCandidate(spec, uuid);
        state.uuid = uuid;
        state.row = {
          id: PLUGIN_ID,
          path: installPath,
          enabled: false,
          status: 'disabled',
          installation: {identity: {kind: 'git', remote: spec.remote}, currentRevision: ref},
        };
      },
    },
  };
}

async function seedCoordinator() {
  const pid = 31002;
  rows.coordinator = [{pid, createdAt: new Date(clock).toISOString(), command: 'node coordinator.mjs'}];
  const lease = await fs.promises.open(lockFile(), 'wx');
  try {
    await lease.writeFile(JSON.stringify({pid, token, startedAt: new Date(clock).toISOString()}));
  } finally {
    await lease.close();
  }
}

async function runUpdateApply(stepFactory) {
  const pf = await migrationPreflight(spec, deps);
  if (pf.ok) {
    const {reviewHash} = await migrationPreview(spec, deps);
    return migrationApply(spec, deps, {reviewHash, stepFactory});
  }
  assert.deepEqual(pf.blockers, [{code: 'PROVIDER_OVERRIDE_DRIFT', detail: null}]);
  const steps = [
    'export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited',
    'snapshot-and-mark-maintenance', 'start-management-daemon', 'update-git-plugin',
    'verify-revision', 'import-settings', 'publish-projections',
    'stop-management-daemon', 'commit-activation',
  ];
  const inputs = {...pf.observed, steps};
  const reviewHash = migrationReviewHash(inputs);
  fs.mkdirSync(spec.evidence, {recursive: true});
  writeJson(path.join(spec.evidence, 'migration-preview.json'), {
    version: 1, phase: 'migration-preview', dryRun: true, operation: 'update-plugin', steps, inputs, reviewHash,
  });
  writeJson(txFile(), {
    version: 1, operation: 'update-plugin', reviewHash, status: 'interrupted',
    steps: steps.map(name => ({name, state: 'pending', plan: null, journal: null, code: null})),
  });
  return migrationApply(spec, deps, {reviewHash, stepFactory});
}

function restoreHomeSmall(seedDir) {
  for (const name of ['config.json', 'settings.json', 'plugin-settings']) {
    const dst = path.join(spec.home, name);
    const src = path.join(seedDir, 'home', name);
    fs.rmSync(dst, {recursive: true, force: true});
    if (fs.existsSync(src)) fs.cpSync(src, dst, {recursive: true});
  }
}

async function setupReadyForCommit({withCoordinator = true} = {}) {
  if (withCoordinator && readySeed) {
    for (const root of smallRoots()) {
      fs.rmSync(root, {recursive: true, force: true});
      const src = path.join(readySeed, path.basename(root));
      if (fs.existsSync(src)) fs.cpSync(src, root, {recursive: true});
    }
    restoreHomeSmall(readySeed);
    fs.writeFileSync(locatorFile(readyRow.path), readyLocatorBytes);
    state.running = false;
    state.row = round(readyRow);
    const validated = validateMigrationSpec(spec);
    return {validated, reviewHash: readyReviewHash, step: activationStepFactory(STEP, {spec: validated, deps})};
  }
  if (withCoordinator) await seedCoordinator();
  const {reviewHash} = await migrationPreview(spec, deps);
  const haltAtCommit = createFactory({
    [STEP]: () => ({
      name: STEP,
      async plan() { throw new Error('STOP_BEFORE_COMMIT'); },
      async apply() { return {ok: true, journal: {}}; },
      async verify() { return {ok: true, code: null}; },
    }),
  });
  await assert.rejects(() => migrationApply(spec, deps, {reviewHash, stepFactory: haltAtCommit}), /STOP_BEFORE_COMMIT/);
  assert.equal(state.running, false);
  const validated = validateMigrationSpec(spec);
  return {validated, reviewHash, step: activationStepFactory(STEP, {spec: validated, deps})};
}

before(async () => {
  spec = fixture({after: fn => { cleanup = fn; }});
  const cfg = readJson(spec.config);
  cfg.agents.providers.other = {env: {apiToken: SECRET_PROVIDER}};
  writeJson(spec.config, cfg);
  fs.cpSync(spec.source, spec.install, {recursive: true});
  const pf = await engine.preflight(spec, options);
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  const pv = await engine.preview(spec, options);
  assert.equal((await engine.apply(spec, {...options, reviewHash: pv.reviewHash})).ok, true);
  withoutOwnedGlobalHooks(spec);
  withPluginsEnabled(spec);
  initial = fs.mkdtempSync(path.join(spec.rehearsalRoot, 'seed-'));
  Object.assign(spec, {
    operation: 'migrate-plugin',
    stateRoot: spec.state,
    protectedPaths: [spec.registry],
    commit: COMMIT,
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    liveDirectoryPlugin: path.join(spec.install, 'provider'),
  });
  spec.evidence = path.join(spec.rehearsalRoot, 'migration');
  spec.backup = path.join(spec.rehearsalRoot, 'objects-backup');
  fs.mkdirSync(spec.evidence, {recursive: true});
  spec.rollbackArtifact = {path: path.join(spec.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')};
  fs.writeFileSync(spec.rollbackArtifact.path, 'backup');
  for (const root of roots()) {
    if (fs.existsSync(root)) fs.cpSync(root, path.join(initial, path.basename(root)), {recursive: true});
  }
  spec.legacyHistory = legacyHistoryInput(spec);
  clock = 1700000000000;
  rows = blankRows();
  token = randomUUID();
  mutatingCalls = 0;
  state = {
    running: true,
    pid: 42000,
    daemonCreatedAt: new Date(clock).toISOString(),
    uuid: null,
    reformatOnEnable: false,
    row: {
      id: PLUGIN_ID,
      path: spec.liveDirectoryPlugin,
      enabled: true,
      status: 'running',
      installation: {identity: {kind: 'directory', path: spec.liveDirectoryPlugin}},
    },
  };
  deps = makeDeps();
  const seeded = await setupReadyForCommit({withCoordinator: true});
  readyRow = round(state.row);
  readyReviewHash = seeded.reviewHash;
  readyLocatorBytes = fs.readFileSync(locatorFile(readyRow.path));
  readySeed = fs.mkdtempSync(path.join(spec.rehearsalRoot, 'ready-commit-'));
  for (const root of smallRoots()) {
    if (fs.existsSync(root)) fs.cpSync(root, path.join(readySeed, path.basename(root)), {recursive: true});
  }
  fs.mkdirSync(path.join(readySeed, 'home'), {recursive: true});
  for (const name of ['config.json', 'settings.json', 'plugin-settings']) {
    const src = path.join(spec.home, name);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(readySeed, 'home', name), {recursive: true});
  }
});

after(() => cleanup?.());

beforeEach(() => {
  for (const root of smallRoots()) {
    assert.equal(path.dirname(root), spec.rehearsalRoot);
    fs.rmSync(root, {recursive: true, force: true});
    const seed = path.join(initial, path.basename(root));
    if (fs.existsSync(seed)) fs.cpSync(seed, root, {recursive: true});
  }
  restoreHomeSmall(initial);
  const pluginsDir = path.join(spec.home, 'plugins', PLUGIN_ID);
  if (fs.existsSync(pluginsDir)) {
    const keepUuid = readyRow ? path.basename(path.dirname(path.dirname(path.dirname(readyRow.path)))) : null;
    for (const entry of fs.readdirSync(pluginsDir)) {
      if (entry !== keepUuid) fs.rmSync(path.join(pluginsDir, entry), {recursive: true, force: true});
    }
  }
  spec.operation = 'migrate-plugin';
  spec.liveDirectoryPlugin = path.join(spec.install, 'provider');
  spec.legacyHistory = legacyHistoryInput(spec);
  clock = 1700000000000;
  rows = blankRows();
  token = randomUUID();
  mutatingCalls = 0;
  state = {
    running: true,
    pid: 42000,
    daemonCreatedAt: new Date(clock).toISOString(),
    uuid: null,
    reformatOnEnable: false,
    row: {
      id: PLUGIN_ID,
      path: spec.liveDirectoryPlugin,
      enabled: true,
      status: 'running',
      installation: {identity: {kind: 'directory', path: spec.liveDirectoryPlugin}},
    },
  };
  deps = makeDeps();
});

test('C1 migrate full chain writes provider and permit, keeps sibling secret out of evidence, deletes stop-request', async () => {
  await seedCoordinator();
  const {reviewHash} = await migrationPreview(spec, deps);
  const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
  assert.equal(result.status, 'applied');
  const validated = validateMigrationSpec(spec);
  const publishRow = result.steps.find(s => s.name === 'publish-projections');
  const snapshotRow = result.steps.find(s => s.name === 'snapshot-and-mark-maintenance');
  const commitRow = result.steps.find(s => s.name === STEP);
  const installPath = publishRow.plan.summary.installPath;
  const rt = readJson(runtimeFile());
  const cfg = readJson(spec.config);
  const expectedProvider = pluginProvider(validated, rt, installPath);
  assert.deepEqual(cfg.agents.providers['terminal-claude'], expectedProvider);
  assert.deepEqual(cfg.agents.providers.other, {env: {apiToken: SECRET_PROVIDER}});
  assert.equal(cfg.pluginsEnabled, true);
  assert.equal(fs.existsSync(stopFile()), false);
  const permit = readJson(permitFile());
  assert.deepEqual(permit, {
    v: 1,
    kind: ACTIVATION_PERMIT_KIND,
    home: validated.home,
    operation: validated.operation,
    evidence: validated.evidence,
    registry: validated.registry,
    reviewHash,
    commit: validated.commit,
    installPath,
    markerSha256: snapshotRow.plan.summary.markerSha256,
    projectionsSha256: publishRow.plan.summary.recordSha256,
    providerSha256: migrationReviewHash(expectedProvider),
    committedAt: commitRow.plan.summary.permit.value.committedAt,
  });
  assert.equal(fs.readFileSync(txFile(), 'utf8').includes(SECRET_PROVIDER), false);
  assert.equal(JSON.stringify(commitRow.plan).includes(SECRET_PROVIDER), false);
});

test('C2 update full chain switches terminal-claude from old installPath to new installPath', async () => {
  await seedCoordinator();
  spec.operation = 'update-plugin';
  delete spec.liveDirectoryPlugin;
  delete spec.legacyHistory;
  const oldUuid = '22222222-2222-4222-8222-222222222222';
  const oldInstall = checkoutCandidate(spec, oldUuid);
  state.uuid = oldUuid;
  state.row = {
    id: PLUGIN_ID,
    path: oldInstall,
    enabled: true,
    status: 'running',
    installation: {identity: {kind: 'git', remote: spec.remote}, currentRevision: OLD_COMMIT},
  };
  const cfg = readJson(spec.config);
  const oldProvider = pluginProvider(spec, readJson(runtimeFile()), oldInstall);
  cfg.agents.providers['terminal-claude'] = oldProvider;
  writeJson(spec.config, cfg);
  const result = await runUpdateApply(createFactory());
  assert.equal(result.status, 'applied');
  const validated = validateMigrationSpec(spec);
  const publishRow = result.steps.find(s => s.name === 'publish-projections');
  const newInstall = publishRow.plan.summary.installPath;
  assert.notEqual(newInstall, oldInstall);
  const afterCfg = readJson(spec.config);
  assert.deepEqual(afterCfg.agents.providers['terminal-claude'], pluginProvider(validated, readJson(runtimeFile()), newInstall));
  assert.deepEqual(afterCfg.agents.providers.other, {env: {apiToken: SECRET_PROVIDER}});
  assert.equal(afterCfg.pluginsEnabled, true);
  assert.equal(fs.existsSync(stopFile()), false);
  assert.equal(readJson(permitFile()).installPath, newInstall);
});

test('C3 config reformatted with 4-space indentation by enable still commits cleanly', async () => {
  state.reformatOnEnable = true;
  const {reviewHash} = await migrationPreview(spec, deps);
  const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
  assert.equal(result.status, 'applied');
  assert.equal(fs.existsSync(permitFile()), true);
});

test('C4 modifying sibling provider before commit plan returns PROVIDER_ACTIVATION_DRIFT with zero writes', async () => {
  const {step} = await setupReadyForCommit();
  const cfg = readJson(spec.config);
  cfg.agents.providers.other.env.apiToken = 'mutated';
  writeJson(spec.config, cfg);
  const before = hashes();
  const callsBefore = mutatingCalls;
  assert.deepEqual(await step.plan(), {ok: false, code: 'PROVIDER_ACTIVATION_DRIFT'});
  assert.deepEqual(hashes(), before);
  assert.equal(mutatingCalls, callsBefore);
});

for (const target of ['record', 'runtime', 'locator']) {
  test('C5 tampering ' + target + ' before commit plan returns ACTIVATION_PROJECTION_DRIFT', async () => {
    const {step} = await setupReadyForCommit();
    const publishRow = readJson(txFile()).steps.find(s => s.name === 'publish-projections');
    const installPath = publishRow.plan.summary.installPath;
    if (target === 'record') fs.appendFileSync(recordFile(), ' ');
    if (target === 'runtime') fs.appendFileSync(runtimeFile(), ' ');
    if (target === 'locator') fs.appendFileSync(locatorFile(installPath), ' ');
    const before = hashes();
    assert.deepEqual(await step.plan(), {ok: false, code: 'ACTIVATION_PROJECTION_DRIFT'});
    assert.deepEqual(hashes(), before);
  });
}

test('C6 missing or mismatched maintenance marker returns ACTIVATION_MARKER_MISSING', async () => {
  const {step} = await setupReadyForCommit();
  const origMarker = fs.readFileSync(markerFile());
  fs.unlinkSync(markerFile());
  assert.deepEqual(await step.plan(), {ok: false, code: 'ACTIVATION_MARKER_MISSING'});
  const foreign = JSON.parse(origMarker.toString('utf8'));
  foreign.operation = 'update-plugin';
  writeJson(markerFile(), foreign);
  assert.deepEqual(await step.plan(), {ok: false, code: 'ACTIVATION_MARKER_MISSING'});
  const sameShapeDiffBytes = JSON.parse(origMarker.toString('utf8'));
  sameShapeDiffBytes.startedAt += 1;
  writeJson(markerFile(), sameShapeDiffBytes);
  assert.deepEqual(await step.plan(), {ok: false, code: 'ACTIVATION_MARKER_MISSING'});
});

test('C7 pluginsEnabled false returns PLUGINS_NOT_ENABLED with zero writes', async () => {
  const {step} = await setupReadyForCommit();
  const cfg = readJson(spec.config);
  cfg.pluginsEnabled = false;
  writeJson(spec.config, cfg);
  const before = hashes();
  assert.deepEqual(await step.plan(), {ok: false, code: 'PLUGINS_NOT_ENABLED'});
  assert.deepEqual(hashes(), before);
});

test('C8 running daemon during commit plan throws pause error without code', async () => {
  const {step} = await setupReadyForCommit();
  state.running = true;
  await assert.rejects(() => step.plan(), err => !('code' in err) && err.pause === 'MIGRATION_DAEMON_RUNNING');
});

test('C9 foreign stop-request is kept untouched and commit succeeds', async () => {
  const {step} = await setupReadyForCommit({withCoordinator: true});
  const foreign = Buffer.from(JSON.stringify({token: 'foreign-coordinator-token'}));
  fs.writeFileSync(stopFile(), foreign);
  const planned = round(await step.plan());
  assert.equal(planned.ok, true);
  assert.equal(planned.summary.stopRequest.action, 'foreign-kept');
  assert.equal((await step.apply(planned)).ok, true);
  assert.equal((await step.verify(planned)).ok, true);
  assert.deepEqual(fs.readFileSync(stopFile()), foreign);
});

test('C10 post-plan drift in stop-request or permit fails apply with zero writes', async () => {
  const {step} = await setupReadyForCommit({withCoordinator: true});
  const planned = round(await step.plan());
  assert.equal(planned.ok, true);
  assert.equal(planned.summary.stopRequest.action, 'delete');
  const origStop = fs.readFileSync(stopFile());
  writeJson(stopFile(), {token: 'tampered-after-plan'});
  const snapStop = hashes();
  assert.deepEqual(await step.apply(planned), {ok: false, code: 'STOP_REQUEST_DRIFT'});
  assert.deepEqual(hashes(), snapStop);
  fs.writeFileSync(stopFile(), origStop);
  writeJson(permitFile(), {v: 1, foreign: true});
  const snapPermit = hashes();
  assert.deepEqual(await step.apply(planned), {ok: false, code: 'ACTIVATION_PERMIT_DRIFT'});
  assert.deepEqual(hashes(), snapPermit);
});

test('C11 rollback rejects running daemon, restores exact bytes when stopped, and rejects drifted config with zero writes', async () => {
  const {step} = await setupReadyForCommit({withCoordinator: true});
  const cfgBefore = fs.readFileSync(spec.config);
  const stopBefore = fs.readFileSync(stopFile());
  const markerBefore = fs.readFileSync(markerFile());
  const planned = round(await step.plan());
  assert.equal((await step.apply(planned)).ok, true);

  state.running = true;
  const snapRunning = hashes();
  assert.deepEqual(await step.rollback(null, planned), {ok: false, code: 'ROLLBACK_DAEMON_RUNNING'});
  assert.deepEqual(hashes(), snapRunning);
  state.running = false;

  assert.deepEqual(await step.rollback(null, planned), {ok: true, code: null});
  assert.deepEqual(fs.readFileSync(spec.config), cfgBefore);
  assert.deepEqual(fs.readFileSync(stopFile()), stopBefore);
  assert.equal(fs.existsSync(permitFile()), false);
  assert.deepEqual(fs.readFileSync(markerFile()), markerBefore);
  assert.deepEqual(await step.rollback(null, planned), {ok: true, code: null});

  assert.equal((await step.apply(planned)).ok, true);
  fs.appendFileSync(spec.config, ' ');
  const snapDrift = hashes();
  assert.deepEqual(await step.rollback(null, planned), {ok: false, code: 'PROVIDER_ACTIVATION_DRIFT'});
  assert.deepEqual(hashes(), snapDrift);
});

test('C12 daily-boot final is read-only, tolerates reformatted config, and catches changed marker', async () => {
  const {reviewHash} = await migrationPreview(spec, deps);
  const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
  assert.equal(result.status, 'applied');
  const commitPlan = round(result.steps.find(s => s.name === STEP).plan);
  await deps.pluginCli.daemonStart();
  const reformatted = readJson(spec.config);
  fs.writeFileSync(spec.config, JSON.stringify(reformatted, null, 4) + '\n');
  const step = activationStepFactory(STEP, {spec: validateMigrationSpec(spec), deps});
  const beforeH = hashes();
  const beforeCalls = mutatingCalls;
  assert.deepEqual(await step.final(commitPlan), {ok: true, code: null});
  assert.deepEqual(hashes(), beforeH);
  assert.equal(mutatingCalls, beforeCalls);

  const markerObj = readJson(markerFile());
  markerObj.startedAt += 1;
  writeJson(markerFile(), markerObj);
  assert.deepEqual(await step.final(commitPlan), {ok: false, code: 'ACTIVATION_PERMIT_MISSING'});
});

test('C13 maintenanceInProgress returns false after commit and true after deleting permit', async () => {
  const {reviewHash} = await migrationPreview(spec, deps);
  const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
  assert.equal(result.status, 'applied');
  const validated = validateMigrationSpec(spec);
  assert.equal(maintenanceInProgress(validated), false);
  fs.unlinkSync(permitFile());
  assert.equal(maintenanceInProgress(validated), true);
});

for (const cut of ['before-apply', 'after-effect', 'before-verify']) {
  test('commit outer interruption ' + cut + ' resumes with new factory, writes once, and rolls back', async t => {
    await seedCoordinator();
    const {reviewHash} = await migrationPreview(spec, deps);
    const syncWrites = new Map();
    const origSyncRename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (src, dst) => {
      const res = origSyncRename(src, dst);
      syncWrites.set(dst, (syncWrites.get(dst) ?? 0) + 1);
      return res;
    });
    let pause = true;
    let preCommitConfig = null;
    let preCommitStop = null;
    const wrappedFactory = () => createFactory({
      [STEP]: base => ({
        ...base,
        async plan() {
          preCommitConfig = fs.readFileSync(spec.config);
          preCommitStop = fs.readFileSync(stopFile());
          const beforeH = hashes();
          const beforeCalls = mutatingCalls;
          const p = await base.plan();
          assert.deepEqual(hashes(), beforeH);
          assert.equal(mutatingCalls, beforeCalls);
          return p;
        },
        async apply(p) {
          if (pause && cut === 'before-apply') throw new Error('commit-cut');
          const r = await base.apply(round(p));
          if (pause && cut === 'after-effect') throw new Error('commit-cut');
          return r;
        },
        async verify(p) {
          if (pause && cut === 'before-verify') throw new Error('commit-cut');
          const beforeH = hashes();
          const beforeCalls = mutatingCalls;
          const r = await base.verify(round(p));
          assert.deepEqual(hashes(), beforeH);
          assert.equal(mutatingCalls, beforeCalls);
          return r;
        },
      }),
    });
    await assert.rejects(() => migrationApply(spec, deps, {reviewHash, stepFactory: wrappedFactory()}), /commit-cut/);
    assert.equal(readJson(txFile()).status, 'interrupted');
    pause = false;
    const result = await migrationApply(spec, deps, {reviewHash, stepFactory: wrappedFactory()});
    assert.equal(result.status, 'applied');
    assert.equal(syncWrites.get(permitFile()), 1);
    assert.equal(syncWrites.get(spec.config), 2);
    const commitPlan = round(result.steps.find(s => s.name === STEP).plan);
    const freshStep = activationStepFactory(STEP, {spec: validateMigrationSpec(spec), deps});
    assert.deepEqual(await freshStep.rollback(null, commitPlan), {ok: true, code: null});
    assert.deepEqual(fs.readFileSync(spec.config), preCommitConfig);
    assert.deepEqual(fs.readFileSync(stopFile()), preCommitStop);
    assert.equal(fs.existsSync(permitFile()), false);
  });
}

test('commit verify catches drift and corrupt backup, and plan checks journal completeness and install tree', async () => {
  const {step, validated} = await setupReadyForCommit({withCoordinator: true});
  const planned = round(await step.plan());
  assert.equal((await step.apply(planned)).ok, true);
  assert.deepEqual(await step.verify(planned), {ok: true, code: null});

  const cfgBackup = path.join(validated.backup, 'objects', planned.restore.configBeforeSha256 + '.bin');
  const origBackup = fs.readFileSync(cfgBackup);
  fs.writeFileSync(cfgBackup, 'bad');
  assert.deepEqual(await step.verify(planned), {ok: false, code: 'BACKUP_CORRUPT'});
  fs.writeFileSync(cfgBackup, origBackup);

  const origPermit = fs.readFileSync(permitFile());
  fs.appendFileSync(permitFile(), ' ');
  assert.deepEqual(await step.verify(planned), {ok: false, code: 'ACTIVATION_PERMIT_DRIFT'});
  fs.writeFileSync(permitFile(), origPermit);

  writeJson(stopFile(), {token: 'reappeared'});
  assert.deepEqual(await step.verify(planned), {ok: false, code: 'STOP_REQUEST_DRIFT'});
  fs.unlinkSync(stopFile());

  const origTx = fs.readFileSync(txFile());
  const brokenTx = readJson(txFile());
  brokenTx.steps = brokenTx.steps.filter(s => s.name !== 'publish-projections');
  writeJson(txFile(), brokenTx);
  assert.deepEqual(await step.plan(), {ok: false, code: 'MIGRATION_JOURNAL_INCOMPLETE'});
  fs.writeFileSync(txFile(), origTx);

  const installPath = planned.summary.installPath;
  const extraFile = path.join(installPath, 'extra-after-publish.txt');
  fs.writeFileSync(extraFile, 'x');
  assert.deepEqual(await step.plan(), {ok: false, code: 'INSTALL_TREE_MISMATCH'});
  fs.unlinkSync(extraFile);

  const origDaemonStatus = deps.pluginCli.daemonStatus;
  deps.pluginCli.daemonStatus = async () => { throw Object.assign(new Error(SECRET_PROVIDER), {code: 'EACCES', errno: -13, syscall: 'open'}); };
  const ioRes = await step.plan();
  assert.deepEqual(ioRes, {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail: 'EACCES'});
  assert.equal(JSON.stringify(ioRes).includes(SECRET_PROVIDER), false);
  deps.pluginCli.daemonStatus = origDaemonStatus;
});
