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
import {loadObject} from '../../deploy/plugin-migration-data.mjs';
import {writeTrustedRootsLocator} from '../../deploy/write-trusted-roots.mjs';
import {
  LOCATOR_RELATIVE, PROJECTIONS_RECORD_KIND, RETIRED_RUNTIME_KEYS,
  pluginProvider, projectionsRecordFile,
} from '../../deploy/plugin-migration-activation-contract.mjs';
import {
  ACTIVATION_STEP_NAMES, activationStepFactory, readProjectionsRecord,
} from '../../deploy/plugin-migration-activation-steps.mjs';
import {
  checkoutCandidate, gitInstallPath, legacyHistoryInput, withPluginsEnabled, withoutOwnedGlobalHooks,
} from './plugin-p1-mg3c-world.mjs';

const STEP = 'publish-projections';
const COMMIT = 'a'.repeat(40);
const OLD_COMMIT = 'b'.repeat(40);
const SECRET_PROVIDER = 'MG3c-A-provider-token-9911';
const SECRET_LAUNCHER = 'MG3c-A-launcher-token-8822';
const round = x => JSON.parse(JSON.stringify(x));
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => fs.writeFileSync(file, JSON.stringify(value));

function writeHost(file, values) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const normalized = {
    claudePath: values.claudePath?.trim() ?? null,
    claudeMinVersion: values.claudeMinVersion?.trim() ?? null,
    paseoInstallRoot: values.paseoInstallRoot?.trim() ?? null,
    hookPort: values.hookPort ?? null,
    nativeMcpHttpsPort: values.nativeMcpHttpsPort ?? null,
    hiddenTerminal: values.hiddenTerminal ?? null,
  };
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, Buffer.from(JSON.stringify({version: 1, values: normalized})), {flag: 'wx', mode: 0o600});
  fs.renameSync(tmp, file);
}

let spec, initial, readySeed, readyRow, readyReviewHash, cleanup, state, clock, rows, token, deps, cliEvents, mutatingCalls;

const roots = () => [...new Set([spec.registry, spec.home, spec.state, spec.stateRoot, spec.backup, spec.evidence])];
const smallRoots = () => [...new Set([spec.registry, spec.state, spec.stateRoot, spec.backup, spec.evidence])];
const hashes = () => roots().map(root => fs.existsSync(root) ? engine.tree(root) : null);
const blankRows = () => ({bridge: [], claude: [], desktop: [], unexpected: [], coordinator: []});
const runtimeFile = () => path.join(spec.registry, 'terminal-chat-runtime.json');
const protectedRootsFile = () => path.join(spec.registry, 'terminal-chat-protected-roots.json');
const locatorFile = installPath => path.join(installPath, ...LOCATOR_RELATIVE.split('/'));
const recordFile = () => projectionsRecordFile(spec);
const txFile = () => path.join(spec.evidence, 'migration-transaction.json');
const lockFile = () => path.join(spec.registry, 'coordinator.lock');
const stopFile = () => path.join(spec.registry, 'stop-request.json');
const hostSettingsFile = () => path.join(spec.home, 'plugin-settings', PLUGIN_ID, 'runtime.json');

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
      list: async () => state.rows ? [...state.rows] : (state.row ? [state.row] : []),
      configGet: async key => ({path: key, set: true, value: readJson(spec.config).agents?.providers ?? {}}),
      configSetJson: async () => { mutatingCalls++; },
      daemonStart: async () => {
        mutatingCalls++;
        cliEvents.push('daemonStart');
        state.running = true;
        state.pid += 1;
        state.daemonCreatedAt = new Date(clock + state.pid).toISOString();
      },
      daemonStop: async () => {
        mutatingCalls++;
        cliEvents.push('daemonStop');
        state.running = false;
      },
      disable: async () => {
        mutatingCalls++;
        cliEvents.push('disable');
        if (state.row) {
          state.row.enabled = false;
          state.row.status = 'disabled';
        }
        if (state.onDisable) await state.onDisable();
      },
      enable: async () => {
        mutatingCalls++;
        cliEvents.push('enable');
        if (state.row) {
          state.row.enabled = true;
          state.row.status = state.enableStatus ?? 'running';
        }
        if (state.onEnable) await state.onEnable();
      },
      remove: async () => {
        mutatingCalls++;
        cliEvents.push('remove');
        fs.rmSync(path.join(spec.home, 'plugin-settings', PLUGIN_ID), {recursive: true, force: true});
        state.row = null;
      },
      install: async ({remote, ref}) => {
        mutatingCalls++;
        cliEvents.push('install');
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
        cliEvents.push('update');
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
  const pid = 31001;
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

async function setupReadyForPublish({hostValues} = {}) {
  if (!hostValues && readySeed) {
    for (const root of smallRoots()) {
      fs.rmSync(root, {recursive: true, force: true});
      const src = path.join(readySeed, path.basename(root));
      if (fs.existsSync(src)) fs.cpSync(src, root, {recursive: true});
    }
    restoreHomeSmall(readySeed);
    fs.rmSync(locatorFile(readyRow.path), {force: true});
    state.running = true;
    state.rows = null;
    state.row = round(readyRow);
    const validated = validateMigrationSpec(spec);
    return {validated, reviewHash: readyReviewHash, step: activationStepFactory(STEP, {spec: validated, deps})};
  }
  spec.operation = 'migrate-plugin';
  spec.legacyHistory = legacyHistoryInput(spec);
  if (hostValues) writeHost(hostSettingsFile(), hostValues);
  state.running = true;
  const {reviewHash} = await migrationPreview(spec, deps);
  let stopped = false;
  const haltAtPublish = createFactory({
    [STEP]: () => ({
      name: STEP,
      async plan() {
        stopped = true;
        throw new Error('STOP_BEFORE_PUBLISH');
      },
      async apply() { return {ok: true, journal: {}}; },
      async verify() { return {ok: true, code: null}; },
    }),
  });
  await assert.rejects(() => migrationApply(spec, deps, {reviewHash, stepFactory: haltAtPublish}), /STOP_BEFORE_PUBLISH/);
  assert.equal(stopped, true);
  assert.equal(state.running, true);
  const validated = validateMigrationSpec(spec);
  return {validated, reviewHash, step: activationStepFactory(STEP, {spec: validated, deps})};
}

before(async () => {
  spec = fixture({after: fn => { cleanup = fn; }});
  const oldRt = readJson(spec.oldRuntime);
  oldRt.launcherEnv = {TEST_LAUNCHER_SECRET: SECRET_LAUNCHER};
  oldRt.nativeMcpHttpsPort = 29468;
  oldRt.nativeMcpTlsRef = {id: '00000000-0000-4000-8000-000000000001'};
  writeJson(spec.oldRuntime, oldRt);
  const cfg = readJson(spec.config);
  cfg.agents.providers.other = {env: {apiToken: SECRET_PROVIDER}};
  writeJson(spec.config, cfg);
  fs.cpSync(spec.source, spec.install, {recursive: true});
  const pf = await engine.preflight(spec, options);
  assert.equal(pf.ok, true, JSON.stringify(pf.blockers));
  const pv = await engine.preview(spec, options);
  assert.equal((await engine.apply(spec, {...options, reviewHash: pv.reviewHash})).ok, true);
  const rt = readJson(runtimeFile());
  rt.claudeSha256 = 'c'.repeat(64);
  writeJson(runtimeFile(), rt);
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
  clock = 1700000000000;
  rows = blankRows();
  token = randomUUID();
  cliEvents = [];
  mutatingCalls = 0;
  state = {
    running: true,
    pid: 41000,
    daemonCreatedAt: new Date(clock).toISOString(),
    uuid: null,
    rows: null,
    enableStatus: 'running',
    row: {
      id: PLUGIN_ID,
      path: spec.liveDirectoryPlugin,
      enabled: true,
      status: 'running',
      installation: {identity: {kind: 'directory', path: spec.liveDirectoryPlugin}},
    },
  };
  deps = makeDeps();
  const seeded = await setupReadyForPublish();
  readyRow = round(state.row);
  readyReviewHash = seeded.reviewHash;
  readySeed = fs.mkdtempSync(path.join(spec.rehearsalRoot, 'ready-publish-'));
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
  cliEvents = [];
  mutatingCalls = 0;
  state = {
    running: true,
    pid: 41000,
    daemonCreatedAt: new Date(clock).toISOString(),
    uuid: null,
    rows: null,
    enableStatus: 'running',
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

test('exports contract and factory routing', () => {
  assert.deepEqual(ACTIVATION_STEP_NAMES, ['publish-projections', 'commit-activation']);
  assert.equal(Object.isFrozen(ACTIVATION_STEP_NAMES), true);
  assert.equal(activationStepFactory('unknown-step', {spec, deps}), null);
  const step = activationStepFactory(STEP, {spec, deps});
  assert.equal(step.name, STEP);
  assert.equal(step.rollback.length, 2);
});

test('P1 migrate full chain writes runtime, locators, record in exact order and removes retired keys', async t => {
  await seedCoordinator();
  const timeline = [];
  const origRename = fs.promises.rename;
  t.mock.method(fs.promises, 'rename', async (src, dst) => {
    const res = await origRename(src, dst);
    if (dst === protectedRootsFile()) timeline.push('write:protectedRoots');
    if (state.row && dst === locatorFile(state.row.path)) timeline.push('write:locator');
    return res;
  });
  state.onDisable = () => { timeline.push('disable'); };
  state.onEnable = () => { timeline.push('enable'); };
  const {reviewHash} = await migrationPreview(spec, deps);
  const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
  assert.equal(result.status, 'applied');
  const publishRow = result.steps.find(s => s.name === STEP);
  const {summary} = publishRow.plan;
  const rt = readJson(runtimeFile());
  for (const key of RETIRED_RUNTIME_KEYS) assert.equal(Object.hasOwn(rt, key), false);
  assert.deepEqual(summary.runtime.removedKeys, [...RETIRED_RUNTIME_KEYS]);
  assert.deepEqual(rt.paseoCli, engine.cliCheck(spec, options));
  const validated = validateMigrationSpec(spec);
  assert.equal(rt.claudePath, validated.claudePath);
  assert.equal(rt.claudeMinVersion, validated.claudeMinVersion);
  assert.equal(rt.paseoInstallRoot, validated.paseoInstallRoot);
  assert.equal(rt.nativeMcpPrivateRoot, validated.privateRoot);
  const directProtBackup = fs.readFileSync(protectedRootsFile());
  const directLocBackup = fs.readFileSync(locatorFile(summary.installPath));
  await writeTrustedRootsLocator(summary.installPath, runtimeFile(), {stateRoot: validated.stateRoot});
  assert.deepEqual(fs.readFileSync(protectedRootsFile()), directProtBackup);
  assert.deepEqual(fs.readFileSync(locatorFile(summary.installPath)), directLocBackup);
  const locIdx = timeline.indexOf('write:locator');
  const protIdx = timeline.indexOf('write:protectedRoots');
  const disIdx = timeline.indexOf('disable', 1);
  const enIdx = timeline.indexOf('enable');
  assert.ok(protIdx >= 0 && locIdx >= 0);
  assert.ok(disIdx > Math.max(protIdx, locIdx));
  assert.equal(enIdx, disIdx + 1);
  assert.equal(sha(fs.readFileSync(recordFile())), summary.recordSha256);
});

test('P2 update full chain writes locator in new uuid dir and removes old dir', async () => {
  spec.operation = 'update-plugin';
  delete spec.liveDirectoryPlugin;
  delete spec.legacyHistory;
  const oldUuid = '11111111-1111-4111-8111-111111111111';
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
  cfg.agents.providers['terminal-claude'] = pluginProvider(spec, readJson(runtimeFile()), oldInstall);
  writeJson(spec.config, cfg);
  const result = await runUpdateApply(createFactory());
  assert.equal(result.status, 'applied');
  const publishRow = result.steps.find(s => s.name === STEP);
  const newInstall = publishRow.plan.summary.installPath;
  assert.notEqual(newInstall, oldInstall);
  assert.equal(fs.existsSync(path.join(spec.home, 'plugins', PLUGIN_ID, oldUuid)), false);
  assert.equal(fs.existsSync(locatorFile(newInstall)), true);
  assert.equal(sha(fs.readFileSync(recordFile())), publishRow.plan.summary.recordSha256);
});

for (const mode of ['extra', 'missing', 'modified']) {
  test('P3 install tree mismatch rejects ' + mode + ' file with zero writes', async () => {
    const {step} = await setupReadyForPublish();
    const installPath = state.row.path;
    const bridge = path.join(installPath, 'bridge.mjs');
    const origBridge = fs.readFileSync(bridge);
    const extra = path.join(installPath, 'unexpected-extra.txt');
    try {
      if (mode === 'extra') fs.writeFileSync(extra, 'x');
      if (mode === 'missing') fs.unlinkSync(bridge);
      if (mode === 'modified') fs.appendFileSync(bridge, ' ');
      const before = hashes();
      const callsBefore = mutatingCalls;
      const res = await step.plan();
      assert.deepEqual(res, {ok: false, code: 'INSTALL_TREE_MISMATCH'});
      assert.deepEqual(hashes(), before);
      assert.equal(mutatingCalls, callsBefore);
    } finally {
      fs.rmSync(extra, {force: true});
      fs.writeFileSync(bridge, origBridge);
    }
  });
}

test('P4 revision mismatch, invalid install path, unexpected plugin state, and install path change', async () => {
  const {step, validated} = await setupReadyForPublish();
  const goodRow = round(state.row);
  state.row = {...round(goodRow), installation: {...goodRow.installation, currentRevision: OLD_COMMIT}};
  assert.deepEqual(await step.plan(), {ok: false, code: 'MIGRATION_REVISION_MISMATCH'});
  state.row = {...round(goodRow), path: path.join(spec.home, 'plugins', PLUGIN_ID, 'checkout', 'stage', 'terminal-chat')};
  assert.deepEqual(await step.plan(), {ok: false, code: 'PLUGIN_INSTALL_PATH_INVALID'});
  state.rows = [];
  assert.deepEqual(await step.plan(), {ok: false, code: 'PLUGIN_STATE_UNEXPECTED'});
  state.rows = [goodRow, goodRow];
  assert.deepEqual(await step.plan(), {ok: false, code: 'PLUGIN_STATE_UNEXPECTED'});
  state.rows = null;
  state.row = round(goodRow);
  const planned = await step.plan();
  assert.equal(planned.ok, true);
  const otherUuid = randomUUID();
  const otherPath = checkoutCandidate(validated, otherUuid);
  state.row = {...round(goodRow), path: otherPath};
  assert.deepEqual(await step.apply(round(planned)), {ok: false, code: 'PLUGIN_INSTALL_PATH_CHANGED'});
});

test('P5 runtime drift after plan aborts apply with zero locator/record writes and zero disable/enable calls', async () => {
  const {step} = await setupReadyForPublish();
  const planned = await step.plan();
  assert.equal(planned.ok, true);
  const rt = readJson(runtimeFile());
  rt.thirdParty = true;
  writeJson(runtimeFile(), rt);
  const callsBefore = mutatingCalls;
  cliEvents = [];
  const res = await step.apply(round(planned));
  assert.deepEqual(res, {ok: false, code: 'RUNTIME_PROJECTION_DRIFT'});
  assert.equal(fs.existsSync(protectedRootsFile()), false);
  assert.equal(fs.existsSync(locatorFile(state.row.path)), false);
  assert.equal(fs.existsSync(recordFile()), false);
  assert.equal(mutatingCalls, callsBefore);
  assert.deepEqual(cliEvents, []);
});

test('P6 reviewedCli changed returns REVIEWED_CLI_CHANGED and CLI_PIN_* passes through', async () => {
  const {step} = await setupReadyForPublish();
  const previewPath = path.join(spec.evidence, 'migration-preview.json');
  const preview = readJson(previewPath);
  const tx = readJson(txFile());
  const origPreview = fs.readFileSync(previewPath);
  const origTx = fs.readFileSync(txFile());
  preview.inputs.cli = '1'.repeat(64);
  preview.reviewHash = migrationReviewHash(preview.inputs);
  tx.reviewHash = preview.reviewHash;
  writeJson(previewPath, preview);
  writeJson(txFile(), tx);
  assert.deepEqual(await step.plan(), {ok: false, code: 'REVIEWED_CLI_CHANGED'});
  fs.writeFileSync(previewPath, origPreview);
  fs.writeFileSync(txFile(), origTx);
  const origCli = fs.readFileSync(spec.reviewedCli);
  try {
    const cli = readJson(spec.reviewedCli);
    cli.admissionPin.cliVersion = '0.0.0';
    writeJson(spec.reviewedCli, cli);
    const pinRes = await step.plan();
    assert.equal(pinRes.ok, false);
    assert.ok(pinRes.code.startsWith('CLI_PIN_'));
  } finally {
    fs.writeFileSync(spec.reviewedCli, origCli);
  }
});

test('P7 host settings hookPort conflicting with runtime fails closed', async () => {
  const rt = readJson(runtimeFile());
  const {step} = await setupReadyForPublish({hostValues: {hookPort: rt.hookPort + 1, hiddenTerminal: rt.hiddenTerminal}});
  assert.deepEqual(await step.plan(), {ok: false, code: 'RUNTIME_SETTINGS_CONFLICT'});
});

test('P7 host settings hiddenTerminal conflicting with runtime fails closed', async () => {
  const rt = readJson(runtimeFile());
  const {step} = await setupReadyForPublish({hostValues: {hookPort: rt.hookPort, hiddenTerminal: !rt.hiddenTerminal}});
  assert.deepEqual(await step.plan(), {ok: false, code: 'RUNTIME_SETTINGS_CONFLICT'});
});

test('P7 host settings matching non-null hookPort and hiddenTerminal allows plan', async () => {
  const rt = readJson(runtimeFile());
  assert.notEqual(rt.hookPort, null);
  assert.notEqual(rt.hiddenTerminal, null);
  const {step} = await setupReadyForPublish({hostValues: {hookPort: rt.hookPort, hiddenTerminal: rt.hiddenTerminal}});
  assert.equal((await step.plan()).ok, true);
});

test('P8 failed plugin enable returns PLUGIN_ENABLE_FAILED without writing record', async () => {
  const {step} = await setupReadyForPublish();
  const planned = await step.plan();
  assert.equal(planned.ok, true);
  state.enableStatus = 'failed';
  const res = await step.apply(round(planned));
  assert.deepEqual(res, {ok: false, code: 'PLUGIN_ENABLE_FAILED'});
  assert.equal(fs.existsSync(recordFile()), false);
});

test('P9 stopped daemon throws pause error without code and interrupts migrationApply', async () => {
  const {step, reviewHash} = await setupReadyForPublish();
  state.running = false;
  await assert.rejects(() => step.plan(), err => !('code' in err) && err.pause === 'MIGRATION_DAEMON_NOT_RUNNING');
  await assert.rejects(
    () => migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()}),
    err => !('code' in err) && err.pause === 'MIGRATION_DAEMON_NOT_RUNNING',
  );
  assert.equal(readJson(txFile()).status, 'interrupted');
});

test('P10 runtime secret stored only in backup object, absent from planResult, tx, and evidence', async () => {
  const {step, validated} = await setupReadyForPublish();
  const planned = await step.plan();
  assert.equal(planned.ok, true);
  assert.equal(JSON.stringify(planned).includes(SECRET_LAUNCHER), false);
  const applied = await step.apply(round(planned));
  assert.equal(applied.ok, true);
  const backupBytes = loadObject(validated, planned.summary.runtime.beforeSha256);
  assert.equal(backupBytes.toString('utf8').includes(SECRET_LAUNCHER), true);
  assert.equal(fs.readFileSync(txFile(), 'utf8').includes(SECRET_LAUNCHER), false);
  for (const rel of Object.keys(engine.tree(spec.evidence))) {
    const content = fs.readFileSync(path.join(spec.evidence, rel), 'utf8');
    assert.equal(content.includes(SECRET_LAUNCHER), false);
  }
});

async function assertRollbackKeepsPluginState(run) {
  const callsBefore = mutatingCalls;
  const eventsBefore = [...cliEvents];
  const enabledBefore = state.row.enabled;
  const statusBefore = state.row.status;
  const res = await run();
  assert.equal(mutatingCalls, callsBefore);
  assert.deepEqual(cliEvents, eventsBefore);
  assert.equal(state.row.enabled, enabledBefore);
  assert.equal(state.row.status, statusBefore);
  return res;
}

test('P11 rollback from planResult only is idempotent and fails closed with zero writes on drift', async () => {
  const {step} = await setupReadyForPublish();
  const rtBefore = fs.readFileSync(runtimeFile());
  const installPath = state.row.path;
  const planned = round(await step.plan());
  assert.equal((await step.apply(planned)).ok, true);
  const rb1 = await assertRollbackKeepsPluginState(() => step.rollback(null, planned));
  assert.deepEqual(rb1, {ok: true, code: null});
  assert.deepEqual(fs.readFileSync(runtimeFile()), rtBefore);
  assert.equal(fs.existsSync(protectedRootsFile()), false);
  assert.equal(fs.existsSync(locatorFile(installPath)), false);
  assert.equal(fs.existsSync(recordFile()), false);
  const rb2 = await assertRollbackKeepsPluginState(() => step.rollback(null, planned));
  assert.deepEqual(rb2, {ok: true, code: null});

  assert.equal((await step.apply(planned)).ok, true);
  fs.appendFileSync(runtimeFile(), ' ');
  const snapRt = hashes();
  assert.deepEqual(await step.rollback(null, planned), {ok: false, code: 'RUNTIME_PROJECTION_DRIFT'});
  assert.deepEqual(hashes(), snapRt);

  fs.writeFileSync(runtimeFile(), rtBefore);
  fs.unlinkSync(recordFile());
  fs.unlinkSync(protectedRootsFile());
  fs.unlinkSync(locatorFile(installPath));
  assert.equal((await step.apply(planned)).ok, true);
  fs.appendFileSync(locatorFile(installPath), ' ');
  const snapLoc = hashes();
  assert.deepEqual(await step.rollback(null, planned), {ok: false, code: 'TRUSTED_LOCATOR_DRIFT'});
  assert.deepEqual(hashes(), snapLoc);
});

for (const cut of ['after-runtime', 'after-locator', 'after-disable', 'after-enable']) {
  test('P12 internal interruption point ' + cut + ' resumes cleanly with single file writes and rolls back', async t => {
    const {reviewHash} = await migrationPreview(spec, deps);
    const rtBefore = fs.readFileSync(runtimeFile());
    const syncWrites = new Map();
    const asyncWrites = new Map();
    const origSyncRename = fs.renameSync;
    const origAsyncRename = fs.promises.rename;
    let shouldCut = true;
    let cutFired = false;
    let locatorDone = false;
    let lastLocWriteIndex = -1;
    let lastEnableIndex = -1;
    let seq = 0;
    t.mock.method(fs, 'renameSync', (src, dst) => {
      const res = origSyncRename(src, dst);
      syncWrites.set(dst, (syncWrites.get(dst) ?? 0) + 1);
      if (shouldCut && cut === 'after-runtime' && dst === runtimeFile()) {
        shouldCut = false;
        cutFired = true;
        throw new Error('cut-runtime');
      }
      return res;
    });
    t.mock.method(fs.promises, 'rename', async (src, dst) => {
      const res = await origAsyncRename(src, dst);
      asyncWrites.set(dst, (asyncWrites.get(dst) ?? 0) + 1);
      if (state.row && dst === locatorFile(state.row.path)) {
        lastLocWriteIndex = ++seq;
        locatorDone = true;
        if (shouldCut && cut === 'after-locator') {
          shouldCut = false;
          cutFired = true;
          throw new Error('cut-locator');
        }
      }
      return res;
    });
    state.onDisable = () => {
      if (shouldCut && cut === 'after-disable' && locatorDone) {
        shouldCut = false;
        cutFired = true;
        throw new Error('cut-disable');
      }
    };
    state.onEnable = () => {
      lastEnableIndex = ++seq;
      if (shouldCut && cut === 'after-enable' && locatorDone) {
        shouldCut = false;
        cutFired = true;
        throw new Error('cut-enable');
      }
    };
    const cutFactory = () => createFactory({
      [STEP]: base => ({
        ...base,
        async apply(p) {
          const r = await base.apply(round(p));
          if (cutFired) {
            cutFired = false;
            throw new Error('cut-' + cut);
          }
          return r;
        },
      }),
    });
    await assert.rejects(() => migrationApply(spec, deps, {reviewHash, stepFactory: cutFactory()}), /cut-/);
    assert.equal(readJson(txFile()).status, 'interrupted');
    const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
    assert.equal(result.status, 'applied');
    const publishPlan = round(result.steps.find(s => s.name === STEP).plan);
    const installPath = publishPlan.summary.installPath;
    assert.equal(syncWrites.get(runtimeFile()), 1);
    assert.equal(asyncWrites.get(protectedRootsFile()), 1);
    assert.equal(asyncWrites.get(locatorFile(installPath)), 1);
    assert.equal(state.row.enabled, true);
    assert.equal(state.row.status, 'running');
    assert.ok(lastEnableIndex > lastLocWriteIndex);
    const freshStep = activationStepFactory(STEP, {spec: validateMigrationSpec(spec), deps});
    const rb = await assertRollbackKeepsPluginState(() => freshStep.rollback(null, publishPlan));
    assert.deepEqual(rb, {ok: true, code: null});
    assert.deepEqual(fs.readFileSync(runtimeFile()), rtBefore);
    assert.equal(fs.existsSync(protectedRootsFile()), false);
    assert.equal(fs.existsSync(locatorFile(installPath)), false);
    assert.equal(fs.existsSync(recordFile()), false);
  });
}

for (const cut of ['before-apply', 'after-effect', 'before-verify']) {
  test('publish outer interruption ' + cut + ' resumes with new factory and rolls back cleanly', async t => {
    const {reviewHash} = await migrationPreview(spec, deps);
    const rtBefore = fs.readFileSync(runtimeFile());
    const syncWrites = new Map();
    const asyncWrites = new Map();
    const origSyncRename = fs.renameSync;
    const origAsyncRename = fs.promises.rename;
    t.mock.method(fs, 'renameSync', (src, dst) => {
      const res = origSyncRename(src, dst);
      syncWrites.set(dst, (syncWrites.get(dst) ?? 0) + 1);
      return res;
    });
    t.mock.method(fs.promises, 'rename', async (src, dst) => {
      const res = await origAsyncRename(src, dst);
      asyncWrites.set(dst, (asyncWrites.get(dst) ?? 0) + 1);
      return res;
    });
    let pause = true;
    const wrappedFactory = () => createFactory({
      [STEP]: base => ({
        ...base,
        async plan() {
          const beforeH = hashes();
          const beforeCalls = mutatingCalls;
          const p = await base.plan();
          assert.deepEqual(hashes(), beforeH);
          assert.equal(mutatingCalls, beforeCalls);
          return p;
        },
        async apply(p) {
          if (pause && cut === 'before-apply') throw new Error('outer-cut');
          const r = await base.apply(round(p));
          if (pause && cut === 'after-effect') throw new Error('outer-cut');
          return r;
        },
        async verify(p) {
          if (pause && cut === 'before-verify') throw new Error('outer-cut');
          const beforeH = hashes();
          const beforeCalls = mutatingCalls;
          const r = await base.verify(round(p));
          assert.deepEqual(hashes(), beforeH);
          assert.equal(mutatingCalls, beforeCalls);
          return r;
        },
      }),
    });
    await assert.rejects(() => migrationApply(spec, deps, {reviewHash, stepFactory: wrappedFactory()}), /outer-cut/);
    assert.equal(readJson(txFile()).status, 'interrupted');
    pause = false;
    const result = await migrationApply(spec, deps, {reviewHash, stepFactory: wrappedFactory()});
    assert.equal(result.status, 'applied');
    const publishPlan = round(result.steps.find(s => s.name === STEP).plan);
    const installPath = publishPlan.summary.installPath;
    assert.equal(syncWrites.get(runtimeFile()), 1);
    assert.equal(syncWrites.get(recordFile()), 1);
    assert.equal(asyncWrites.get(protectedRootsFile()), 1);
    assert.equal(asyncWrites.get(locatorFile(installPath)), 1);
    const freshStep = activationStepFactory(STEP, {spec: validateMigrationSpec(spec), deps});
    const rb = await assertRollbackKeepsPluginState(() => freshStep.rollback(null, publishPlan));
    assert.deepEqual(rb, {ok: true, code: null});
    assert.deepEqual(fs.readFileSync(runtimeFile()), rtBefore);
    assert.equal(fs.existsSync(recordFile()), false);
  });
}

test('P13 daily-boot final is read-only and catches missing locator or disabled plugin', async () => {
  const {reviewHash} = await migrationPreview(spec, deps);
  const result = await migrationApply(spec, deps, {reviewHash, stepFactory: createFactory()});
  assert.equal(result.status, 'applied');
  const publishPlan = round(result.steps.find(s => s.name === STEP).plan);
  await deps.pluginCli.daemonStart();
  const validated = validateMigrationSpec(spec);
  const step = activationStepFactory(STEP, {spec: validated, deps});
  const beforeH = hashes();
  const beforeCalls = mutatingCalls;
  assert.deepEqual(await step.final(publishPlan), {ok: true, code: null});
  assert.deepEqual(hashes(), beforeH);
  assert.equal(mutatingCalls, beforeCalls);
  fs.unlinkSync(locatorFile(publishPlan.summary.installPath));
  assert.deepEqual(await step.final(publishPlan), {ok: false, code: 'TRUSTED_LOCATOR_MISMATCH'});
  await writeTrustedRootsLocator(publishPlan.summary.installPath, runtimeFile(), {stateRoot: validated.stateRoot});
  state.row.enabled = false;
  assert.deepEqual(await step.final(publishPlan), {ok: false, code: 'PLUGIN_ENABLE_FAILED'});
});

test('P14 readProjectionsRecord validates schema and returns record with raw bytes sha256', async () => {
  const {step, validated} = await setupReadyForPublish();
  assert.throws(() => readProjectionsRecord(validated), {code: 'ACTIVATION_PROJECTION_DRIFT'});
  const planned = round(await step.plan());
  assert.equal((await step.apply(planned)).ok, true);
  const raw = fs.readFileSync(recordFile());
  const parsed = readProjectionsRecord(validated);
  assert.deepEqual(parsed.record, planned.summary.record);
  assert.equal(parsed.sha256, sha(raw));
  assert.equal(parsed.record.kind, PROJECTIONS_RECORD_KIND);
  const badVariants = [
    rec => { delete rec.reviewHash; },
    rec => { rec.kind = 'wrong-kind'; },
    rec => { rec.commit = OLD_COMMIT; },
    rec => { rec.files.locator.sha256 = 'not-a-hex-digest'; },
    rec => { rec.installPath = 'relative/path'; },
  ];
  for (const mutate of badVariants) {
    const copy = round(parsed.record);
    mutate(copy);
    writeJson(recordFile(), copy);
    assert.throws(() => readProjectionsRecord(validated), {code: 'ACTIVATION_PROJECTION_DRIFT'});
  }
  fs.writeFileSync(recordFile(), '{bad json');
  assert.throws(() => readProjectionsRecord(validated), {code: 'ACTIVATION_PROJECTION_DRIFT'});
});

test('publish verify catches drift and corrupt backup, and wrapper maps pass-through and IO errors', async () => {
  const {step, validated} = await setupReadyForPublish();
  const planned = round(await step.plan());
  assert.equal((await step.apply(planned)).ok, true);
  assert.deepEqual(await step.verify(planned), {ok: true, code: null});
  const backupFile = path.join(validated.backup, 'objects', planned.summary.runtime.beforeSha256 + '.bin');
  const backupOrig = fs.readFileSync(backupFile);
  fs.writeFileSync(backupFile, 'corrupted');
  assert.deepEqual(await step.verify(planned), {ok: false, code: 'BACKUP_CORRUPT'});
  fs.writeFileSync(backupFile, backupOrig);
  const recOrig = fs.readFileSync(recordFile());
  fs.appendFileSync(recordFile(), ' ');
  assert.deepEqual(await step.verify(planned), {ok: false, code: 'PROJECTIONS_RECORD_DRIFT'});
  fs.writeFileSync(recordFile(), recOrig);
  const rtOrig = fs.readFileSync(runtimeFile());
  fs.appendFileSync(runtimeFile(), ' ');
  assert.deepEqual(await step.verify(planned), {ok: false, code: 'RUNTIME_PROJECTION_DRIFT'});
  fs.writeFileSync(runtimeFile(), '{bad-runtime-json');
  assert.deepEqual(await step.plan(), {ok: false, code: 'RUNTIME_PROJECTION_INVALID'});
  fs.writeFileSync(runtimeFile(), rtOrig);

  fs.writeFileSync(path.join(validated.evidence, 'migration-settings-export.json'), '{bad');
  assert.deepEqual(await step.plan(), {ok: false, code: 'SETTINGS_EXPORT_CORRUPT'});

  const cliList = deps.pluginCli.list;
  deps.pluginCli.list = async () => { throw Object.assign(new Error('PASEO_CLI_TIMEOUT'), {code: 'PASEO_CLI_TIMEOUT'}); };
  assert.deepEqual(await step.plan(), {ok: false, code: 'PASEO_CLI_TIMEOUT'});
  deps.pluginCli.list = async () => { throw Object.assign(new Error(SECRET_LAUNCHER), {code: 'EIO', errno: -5, syscall: 'read'}); };
  const ioRes = await step.plan();
  assert.deepEqual(ioRes, {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail: 'EIO'});
  assert.equal(JSON.stringify(ioRes).includes(SECRET_LAUNCHER), false);
  deps.pluginCli.list = cliList;
});
