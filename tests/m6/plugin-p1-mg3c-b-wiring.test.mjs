import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {fixture, ownRoot, reviewedHostOptions} from '../../deploy/test-support.mjs';
import {desiredProvider} from '../../deploy/engine.mjs';
import {classifyProcesses, sha} from '../../deploy/platform.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {quiesceStepFactory} from '../../deploy/plugin-migration-quiesce-steps.mjs';
import {settingsStepFactory} from '../../deploy/plugin-migration-settings-steps.mjs';
import {activationStepFactory} from '../../deploy/plugin-migration-activation-steps.mjs';
import {cliStepFactory} from '../../deploy/plugin-migration-cli-steps.mjs';
import {migrationReviewHash} from '../../deploy/plugin-migration.mjs';
import {createPf1Harness, readJson} from './plugin-p1-pf1-fixtures.mjs';
import {legacyHistoryInput, withoutOwnedGlobalHooks, withPluginsEnabled, gitInstallPath} from './plugin-p1-mg3c-world.mjs';

const wiringMod = () => import('../../deploy/plugin-migration-wiring.mjs');

const MIGRATE_STEPS = [
  'export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited',
  'snapshot-and-mark-maintenance', 'clear-provider-override', 'start-management-daemon',
  'remove-directory-plugin', 'install-git-plugin', 'verify-revision', 'import-settings',
  'publish-projections', 'stop-management-daemon', 'commit-activation'
];
const UPDATE_STEPS = [
  'export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited',
  'snapshot-and-mark-maintenance', 'start-management-daemon', 'update-git-plugin',
  'verify-revision', 'import-settings', 'publish-projections', 'stop-management-daemon',
  'commit-activation'
];

function setupSpec(t, operation = 'migrate-plugin') {
  const spec = fixture(t);
  fs.copyFileSync(spec.oldRuntime, path.join(spec.registry, 'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(spec);
  withPluginsEnabled(spec);
  const runtime = JSON.parse(fs.readFileSync(spec.oldRuntime, 'utf8'));
  const config = JSON.parse(fs.readFileSync(spec.config, 'utf8'));
  Object.assign(spec, {
    operation,
    commit: 'a'.repeat(40),
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    rollbackArtifact: {path: path.join(spec.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')},
    protectedPaths: [spec.registry],
    stateRoot: spec.state
  });
  fs.writeFileSync(spec.rollbackArtifact.path, 'backup');
  const row = {
    id: 'terminal-claude-provider',
    path: path.join(spec.install, 'provider'),
    enabled: true,
    status: 'running'
  };
  if (operation === 'migrate-plugin') {
    spec.liveDirectoryPlugin = row.path;
    fs.mkdirSync(row.path, {recursive: true});
    spec.legacyHistory = legacyHistoryInput(spec);
    config.agents.providers['terminal-claude'] = desiredProvider(spec, runtime);
    fs.writeFileSync(spec.config, JSON.stringify(config));
    row.installation = {identity: {kind: 'directory', path: row.path}};
  } else {
    row.path = gitInstallPath(spec, 'u1');
    row.installation = {identity: {kind: 'git', remote: spec.remote, pluginPath: spec.pluginPath}, currentRevision: 'b'.repeat(40)};
    Object.assign(row, {source: 'git', remote: spec.remote, commit: row.installation.currentRevision});
    config.agents.providers['terminal-claude'] = {
      command: [spec.nodePath, path.join(row.path, 'bridge.mjs')],
      env: {
        TERMINAL_CHAT_RUNTIME: path.join(spec.registry, 'terminal-chat-runtime.json'),
        TERMINAL_CHAT_REGISTRY: spec.registry,
        TERMINAL_CHAT_DAEMON_URL: runtime.url,
        TERMINAL_CHAT_PASEO_CONFIG: spec.config,
        TERMINAL_CHAT_LOG_DIR: spec.registry
      }
    };
    fs.writeFileSync(spec.config, JSON.stringify(config));
  }
  return {spec, row, providers: config.agents.providers};
}

function makeFakeDeps(t, spec, row, providers) {
  const mutatingCalls = [];
  let running = true;
  let pid = 50000;
  let createdAt = '2026-11-21T00:00:00.000Z';
  const pluginCli = {
    async list() { return [structuredClone(row)]; },
    async configGet(key) { return {source: 'configured', path: key, set: true, value: structuredClone(providers)}; },
    async configSetJson(...args) { mutatingCalls.push(['configSetJson', args]); },
    async daemonStatus() { return {localDaemon: running ? 'running' : 'stopped', ...(running ? {pid} : {})}; },
    async daemonStart() { mutatingCalls.push(['daemonStart']); running = true; pid += 1; createdAt = '2026-11-21T00:00:01.000Z'; },
    async daemonStop() { mutatingCalls.push(['daemonStop']); running = false; },
    async disable() { mutatingCalls.push(['disable']); row.enabled = false; },
    async enable() { mutatingCalls.push(['enable']); row.enabled = true; },
    async remove() { mutatingCalls.push(['remove']); },
    async install(...args) { mutatingCalls.push(['install', args]); },
    async update(...args) { mutatingCalls.push(['update', args]); }
  };
  return {
    mutatingCalls,
    deps: {
      reviewedHostOptions: reviewedHostOptions(spec),
      pluginCli,
      pluginRevision: list => ({
        found: list.length > 0,
        enabled: list[0]?.enabled ?? null,
        status: list[0]?.status ?? null,
        kind: list[0]?.installation?.identity?.kind ?? null,
        currentRevision: list[0]?.installation?.currentRevision ?? null
      }),
      async classify() { return {version: 1, items: [], counts: {}, blocking: false}; },
      async registryGate() { return {active: [], safe: true}; },
      async inventory() { return {bridge: [], claude: [], coordinator: [], unexpected: [], desktop: []}; },
      processIdentity(id) { return running && id === pid ? {pid, createdAt, commandSha256: sha('paseo')} : null; },
      async sleep() {},
      now() { return 1700000000000; }
    }
  };
}

test('W1 createMigrationStepFactory routes all 14 migrate and 12 update names to unique fake factory', async () => {
  const {createMigrationStepFactory} = await wiringMod();
  const groupA = new Set(['export-settings', 'import-settings', 'verify-writers-exited']);
  const groupB = new Set(['snapshot-and-mark-maintenance', 'clear-provider-override', 'publish-projections', 'commit-activation']);
  const groupC = new Set(['disable-old-plugin', 'stop-daemon', 'start-management-daemon', 'remove-directory-plugin']);
  const groupD = new Set(['install-git-plugin', 'update-git-plugin', 'verify-revision', 'stop-management-daemon']);
  const calls = [];
  const makeFake = (id, set) => (name, context) => {
    calls.push([id, name, context]);
    return set.has(name) ? {name, owner: id} : null;
  };
  const factory = createMigrationStepFactory([
    makeFake('A', groupA),
    makeFake('B', groupB),
    makeFake('C', groupC),
    makeFake('D', groupD)
  ]);
  const ctx = {spec: {operation: 'migrate-plugin'}, deps: {}};
  for (const name of [...MIGRATE_STEPS, ...UPDATE_STEPS]) {
    calls.length = 0;
    const step = factory(name, ctx);
    assert.equal(step.name, name);
    assert.equal(calls.length, 4);
    assert.ok(calls.every(([, calledName, calledCtx]) => calledName === name && calledCtx === ctx));
    const expectedOwner = groupA.has(name) ? 'A' : groupB.has(name) ? 'B' : groupC.has(name) ? 'C' : 'D';
    assert.equal(step.owner, expectedOwner);
  }
});

test('W2 default MIGRATION_STEP_FACTORIES and migrationStepFactory resolve all 26 operation steps without calling activation methods', async t => {
  const {MIGRATION_STEP_FACTORIES, migrationStepFactory} = await wiringMod();
  assert.ok(Object.isFrozen(MIGRATION_STEP_FACTORIES));
  assert.equal(MIGRATION_STEP_FACTORIES.length, 4);
  assert.equal(MIGRATION_STEP_FACTORIES[0], quiesceStepFactory);
  assert.equal(MIGRATION_STEP_FACTORIES[1], settingsStepFactory);
  assert.equal(MIGRATION_STEP_FACTORIES[2], activationStepFactory);
  assert.equal(MIGRATION_STEP_FACTORIES[3], cliStepFactory);

  const mig = setupSpec(t, 'migrate-plugin');
  const migFake = makeFakeDeps(t, mig.spec, mig.row, mig.providers);
  for (const name of MIGRATE_STEPS) {
    const step = migrationStepFactory(name, {spec: mig.spec, deps: migFake.deps});
    assert.equal(step.name, name);
  }

  const upd = setupSpec(t, 'update-plugin');
  const updFake = makeFakeDeps(t, upd.spec, upd.row, upd.providers);
  for (const name of UPDATE_STEPS) {
    const step = migrationStepFactory(name, {spec: upd.spec, deps: updFake.deps});
    assert.equal(step.name, name);
  }
});

test('W3 createMigrationStepFactory rejects ambiguous or missing step wiring', async () => {
  const {createMigrationStepFactory} = await wiringMod();
  const ambiguous = createMigrationStepFactory([
    name => name === 'dup' ? {name} : null,
    name => name === 'dup' ? {name} : null
  ]);
  assert.throws(() => ambiguous('dup', {}), {code: 'MIGRATION_STEP_AMBIGUOUS'});
  const missing = createMigrationStepFactory([() => null, () => null]);
  assert.throws(() => missing('absent', {}), {code: 'MIGRATION_NOT_WIRED'});
});

test('W4 runMigrationPhase apply without apply:true runs preview read-only without writing tx or lock', async t => {
  const {runMigrationPhase} = await wiringMod();
  const {spec, row, providers} = setupSpec(t, 'migrate-plugin');
  const {deps, mutatingCalls} = makeFakeDeps(t, spec, row, providers);
  for (const opts of [{apply: false}, {}]) {
    const result = await runMigrationPhase('apply', spec, opts, {createDeps: () => deps});
    assert.equal(result.dryRun, true);
    assert.equal(result.phase, 'migration-preview');
    assert.equal(fs.existsSync(path.join(spec.evidence, 'migration-preview.json')), true);
    assert.equal(fs.existsSync(path.join(spec.evidence, 'migration-transaction.json')), false);
    assert.equal(fs.existsSync(path.join(spec.evidence, 'migration.lock')), false);
    assert.deepEqual(mutatingCalls, []);
  }
});

test('W5 runMigrationPhase apply with apply:true rejects missing or invalid reviewHash before calling createDeps', async t => {
  const {runMigrationPhase} = await wiringMod();
  const {spec} = setupSpec(t, 'migrate-plugin');
  let calls = 0;
  const createDeps = () => { calls++; return {}; };
  for (const reviewHash of [undefined, '', 'abc', 'A'.repeat(64), 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 123]) {
    await assert.rejects(
      runMigrationPhase('apply', spec, {apply: true, reviewHash}, {createDeps}),
      {code: 'MIGRATION_REVIEW_HASH_REQUIRED'}
    );
  }
  assert.equal(calls, 0);
});

test('W6 runMigrationPhase rejects unknown phase and invalid rollback hash before calling createDeps', async t => {
  const {runMigrationPhase} = await wiringMod();
  const {spec} = setupSpec(t, 'migrate-plugin');
  let calls = 0;
  const createDeps = () => { calls++; return {}; };
  for (const phase of ['future']) {
    await assert.rejects(
      runMigrationPhase(phase, spec, {}, {createDeps}),
      {code: 'MIGRATION_PHASE_NOT_IMPLEMENTED'}
    );
  }
  for (const reviewHash of [undefined, 'not-a-sha256']) {
    await assert.rejects(
      runMigrationPhase('rollback', spec, {apply: true, reviewHash}, {createDeps}),
      {code: 'MIGRATION_REVIEW_HASH_REQUIRED'}
    );
  }
  assert.equal(calls, 0);
});

test('W7 runMigrationPhase apply with apply:true and valid reviewHash passes reviewHash and stepFactory to migrationApply', async t => {
  const {runMigrationPhase} = await wiringMod();
  const {spec, row, providers} = setupSpec(t, 'migrate-plugin');
  const {deps} = makeFakeDeps(t, spec, row, providers);
  const preview = await runMigrationPhase('preview', spec, {}, {createDeps: () => deps});
  const done = new Set();
  const factoryCalls = [];
  const stepFactory = name => {
    factoryCalls.push(name);
    return {
      name,
      plan: () => ({summary: {name}, digest: migrationReviewHash({name})}),
      apply: () => { done.add(name); return {journal: {name}}; },
      verify: () => ({ok: done.has(name)})
    };
  };
  const tx = await runMigrationPhase(
    'apply',
    spec,
    {apply: true, reviewHash: preview.reviewHash},
    {createDeps: () => deps, stepFactory}
  );
  assert.equal(tx.status, 'applied');
  assert.equal(tx.reviewHash, preview.reviewHash);
  assert.deepEqual(factoryCalls, MIGRATE_STEPS);
});

test('W8 runMigrationPhase translates MIGRATION_DAEMON_STATE pause code and records interrupted transaction', async t => {
  const {runMigrationPhase} = await wiringMod();
  for (const pause of ['MIGRATION_DAEMON_RUNNING', 'MIGRATION_DAEMON_NOT_RUNNING']) {
    const {spec, row, providers} = setupSpec(t, 'migrate-plugin');
    const {deps} = makeFakeDeps(t, spec, row, providers);
    const preview = await runMigrationPhase('preview', spec, {}, {createDeps: () => deps});
    const stepFactory = name => ({
      name,
      plan: () => ({summary: {name}, digest: migrationReviewHash({name})}),
      apply: () => {
        if (name === 'export-settings') {
          throw Object.assign(new Error('MIGRATION_DAEMON_STATE'), {pause});
        }
        return {journal: {name}};
      },
      verify: () => ({ok: true})
    });
    await assert.rejects(
      runMigrationPhase('apply', spec, {apply: true, reviewHash: preview.reviewHash}, {createDeps: () => deps, stepFactory}),
      err => err.code === pause && err.message === pause
    );
    const tx = JSON.parse(fs.readFileSync(path.join(spec.evidence, 'migration-transaction.json'), 'utf8'));
    assert.equal(tx.status, 'interrupted');
  }
});

test('W9 terminal-chat-deploy CLI pre-deps failure paths never touch real Paseo', t => {
  const {spec} = setupSpec(t, 'migrate-plugin');
  const specFile = path.join(spec.state, 'cli-spec.json');
  const script = path.resolve(import.meta.dirname, '../../deploy/terminal-chat-deploy.mjs');
  const cases = [
    ['rollback-no-hash', ['rollback', '--apply', '--spec', specFile], 'MIGRATION_REVIEW_HASH_REQUIRED'],
    ['future', ['future', '--spec', specFile], 'MIGRATION_PHASE_NOT_IMPLEMENTED'],
    ['apply-no-hash', ['apply', '--apply', '--spec', specFile], 'MIGRATION_REVIEW_HASH_REQUIRED'],
    ['legacy', ['apply', '--apply', '--rehearsal', '--spec', specFile], 'MISSING_PREVIEW']
  ];
  for (const [label, args, expected] of cases) {
    const payload = label === 'legacy' ? (() => { const copy = {...spec}; delete copy.operation; return copy; })() : spec;
    fs.writeFileSync(specFile, JSON.stringify(payload));
    const res = spawnSync(process.execPath, [script, ...args], {encoding: 'utf8', windowsHide: true});
    assert.equal(res.status, 2, label + ': ' + res.stderr);
    assert.match(res.stderr, new RegExp(expected), label);
  }
});

test('W10 inventoryBuckets classifies synthetic CIM rows into five buckets and rejects unknown kind', async t => {
  const {inventoryBuckets} = await wiringMod();
  const {spec} = setupSpec(t, 'migrate-plugin');
  spec.claudePath = path.join(spec.state, 'claude.exe');
  spec.nodePath = path.join(spec.state, 'node.exe');
  const coordScript = path.join(spec.install, 'coordinator.mjs');
  const bridgeScript = path.join(spec.install, 'bridge.mjs');
  const cimRows = [
    {pid: 101, createdAt: 't1', exe: spec.nodePath, command: `"${spec.nodePath}" "${coordScript}" --registry "${spec.registry}"`},
    {pid: 102, createdAt: 't2', exe: spec.nodePath, command: `"${spec.nodePath}" "${coordScript}" --registry "C:\\other"`},
    {pid: 103, createdAt: 't3', exe: spec.nodePath, command: `"${spec.nodePath}" "${bridgeScript}"`},
    {pid: 104, createdAt: 't4', exe: spec.claudePath, command: `"${spec.claudePath}" --print`},
    {pid: 105, createdAt: 't5', exe: path.join(spec.paseoInstallRoot, 'Paseo.exe'), command: `"${path.join(spec.paseoInstallRoot, 'Paseo.exe')}"`},
    {pid: 106, createdAt: 't6', exe: 'C:\\Windows\\System32\\cmd.exe', command: 'cmd.exe /c echo ok'}
  ];
  const classified = classifyProcesses(cimRows, spec, {includePaseoCommand: true, unresolvedProductWriters: true});
  const buckets = inventoryBuckets(classified, spec);
  assert.equal(buckets.coordinator.length, 1);
  assert.equal(buckets.coordinator[0].pid, 101);
  assert.strictEqual(buckets.coordinator[0], classified.find(r => r.pid === 101));
  assert.equal(buckets.unexpected.length, 1);
  assert.equal(buckets.unexpected[0].pid, 102);
  assert.strictEqual(buckets.unexpected[0], classified.find(r => r.pid === 102));
  assert.equal(buckets.bridge.length, 1);
  assert.equal(buckets.bridge[0].pid, 103);
  assert.strictEqual(buckets.bridge[0], classified.find(r => r.pid === 103));
  assert.equal(buckets.claude.length, 1);
  assert.equal(buckets.claude[0].pid, 104);
  assert.strictEqual(buckets.claude[0], classified.find(r => r.pid === 104));
  assert.equal(buckets.desktop.length, 1);
  assert.equal(buckets.desktop[0].pid, 105);
  assert.strictEqual(buckets.desktop[0], classified.find(r => r.pid === 105));
  assert.throws(() => inventoryBuckets([{pid: 999, kind: 'unknown-kind'}], spec), {code: 'INVENTORY_KIND_UNKNOWN'});
});

test('W11 createMigrationDeps exposes all 8 fields, pluginCliOptions normalizes paths, invalid spec rejects', async t => {
  const {createMigrationDeps, pluginCliOptions} = await wiringMod();
  const {spec} = setupSpec(t, 'migrate-plugin');
  const unnormalized = {
    ...spec,
    paseoInstallRoot: spec.paseoInstallRoot.replaceAll('\\', '/') + '/',
    home: spec.home.replaceAll('\\', '/') + '/'
  };
  const deps = createMigrationDeps(unnormalized);
  assert.deepEqual(Object.keys(deps).sort(), [
    'classify', 'inventory', 'now', 'pluginCli', 'pluginRevision', 'processIdentity', 'registryGate', 'sleep'
  ]);
  assert.equal(typeof deps.pluginCli.list, 'function');
  assert.equal(typeof deps.pluginRevision, 'function');
  assert.equal(typeof deps.classify, 'function');
  assert.equal(typeof deps.registryGate, 'function');
  assert.equal(typeof deps.inventory, 'function');
  assert.equal(typeof deps.processIdentity, 'function');
  assert.equal(typeof deps.sleep, 'function');
  assert.equal(typeof deps.now, 'function');
  assert.deepEqual(pluginCliOptions(unnormalized), {
    paseoInstallRoot: path.normalize(unnormalized.paseoInstallRoot),
    home: path.normalize(unnormalized.home)
  });
  assert.throws(() => createMigrationDeps({...spec, commit: 'bad'}), {code: 'MIGRATION_SPEC_INVALID'});
});

test('W12 classify child avoids in-process rebuild-trace cache and masks child failures', async t => {
  const {createMigrationDeps} = await wiringMod();
  const h = createPf1Harness(t);
  const s = await h.startStartingSession({agentId: 'w12-cache', sid: 'terminal-w12-cache'});
  const intent = readJson(h.registry('intents/' + s.sid + '.json'));
  fs.unlinkSync(h.registry('managed/' + s.sid + '.json'));
  fs.unlinkSync(h.registry('intents/' + s.sid + '.json'));
  await atomicJson(h.registry('notifications/past.json'), {owner: s.agentId});
  await atomicJson(h.ledgerFile, {...readJson(h.ledgerFile), unprovenBindings: true, preRebuildFiles: ['notifications/past.json']});
  await atomicJson(h.registry('intents/' + s.sid + '.json'), intent);
  fs.writeFileSync(h.registry('bindings.json.corrupt-' + randomUUID()), '{"x":1');

  const spec = h.s;
  fs.copyFileSync(spec.oldRuntime, path.join(spec.registry, 'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(spec);
  withPluginsEnabled(spec);
  Object.assign(spec, {
    operation: 'migrate-plugin',
    commit: 'a'.repeat(40),
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    rollbackArtifact: {path: path.join(spec.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')},
    protectedPaths: [spec.registry],
    stateRoot: spec.state,
    liveDirectoryPlugin: path.join(spec.install, 'provider'),
    legacyHistory: legacyHistoryInput(spec)
  });
  fs.mkdirSync(spec.liveDirectoryPlugin, {recursive: true});
  fs.writeFileSync(spec.rollbackArtifact.path, 'backup');

  const deps = createMigrationDeps(spec);
  const first = await deps.classify({registry: h.s.registry, agentsRoot: h.agentsRoot});
  assert.ok(first.items.some(i => i.class === 'STALE_INTENT_CONFLICT' && i.evidence?.reason === 'REBUILT_INTENT_UNPROVEN'));

  fs.unlinkSync(h.registry('notifications/past.json'));
  const second = await deps.classify({registry: h.s.registry, agentsRoot: h.agentsRoot});
  assert.equal(second.items.some(i => i.class === 'STALE_INTENT_CONFLICT' && i.evidence?.reason === 'REBUILT_INTENT_UNPROVEN'), false);

  const agentsUnderHome = path.join(spec.home, 'agents');
  fs.cpSync(h.agentsRoot, agentsUnderHome, {recursive: true});
  const bySpec = await deps.classify(spec);
  assert.equal(bySpec.version, 1);

  const badDir = ownRoot(t);
  for (const badInput of [{registry: '', agentsRoot: badDir}, {registry: badDir}]) {
    await assert.rejects(
      deps.classify(badInput),
      err => {
        assert.equal(err.code, 'MAINTENANCE_CLASSIFY_FAILED');
        const serialized = JSON.stringify({message: err.message, ...err});
        assert.equal(serialized.includes(badDir), false);
        assert.equal(serialized.includes('plugin-migration-classify-child'), false);
        return true;
      }
    );
  }
});

test('R1 M1 stop-management-daemon final rejects missing or malformed managementDaemon identity with MIGRATION_JOURNAL_INCOMPLETE', async () => {
  let identityCalls = 0;
  const step = cliStepFactory('stop-management-daemon', {
    spec: {},
    deps: {
      pluginCli: {},
      processIdentity() {
        identityCalls += 1;
        return {pid: 1, createdAt: 'x'};
      }
    }
  });
  for (const planResult of [
    null,
    {summary: {localDaemon: 'running'}},
    {summary: {localDaemon: 'running', managementDaemon: {pid: 0, createdAt: '2026-11-21T00:00:00.000Z'}}},
    {summary: {localDaemon: 'running', managementDaemon: {pid: 123, createdAt: ''}}}
  ]) {
    assert.deepEqual(await step.final(planResult), {ok: false, code: 'MIGRATION_JOURNAL_INCOMPLETE'});
  }
  assert.equal(identityCalls, 0);
});
