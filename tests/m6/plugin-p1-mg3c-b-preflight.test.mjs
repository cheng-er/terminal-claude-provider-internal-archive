import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fixture, options, reviewedHostOptions} from '../../deploy/test-support.mjs';
import * as engine from '../../deploy/engine.mjs';
import {fail, sha} from '../../deploy/platform.mjs';
import {
  activationPermitFile, ACTIVATION_PERMIT_KIND, pluginProvider
} from '../../deploy/plugin-migration-activation-contract.mjs';
import {maintenanceMarkerFile} from '../../deploy/plugin-migration-data.mjs';
import {
  migrationApply, migrationPreflight, migrationPreview, migrationReviewHash,
  migrationVerify, validateMigrationSpec
} from '../../deploy/plugin-migration.mjs';
import {cliStepFactory} from '../../deploy/plugin-migration-cli-steps.mjs';
import {gitInstallPath, legacyHistoryInput, withoutOwnedGlobalHooks, withPluginsEnabled} from './plugin-p1-mg3c-world.mjs';

function setup(t, operation = 'migrate-plugin') {
  const s = fixture(t);
  fs.copyFileSync(s.oldRuntime, path.join(s.registry, 'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(s);
  withPluginsEnabled(s);
  const runtime = JSON.parse(fs.readFileSync(s.oldRuntime, 'utf8'));
  const config = JSON.parse(fs.readFileSync(s.config, 'utf8'));
  Object.assign(s, {
    operation,
    commit: 'a'.repeat(40),
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    rollbackArtifact: {path: path.join(s.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')},
    protectedPaths: [s.registry],
    stateRoot: s.state
  });
  fs.writeFileSync(s.rollbackArtifact.path, 'backup');
  const row = {
    id: 'terminal-claude-provider',
    path: path.join(s.install, 'provider'),
    enabled: true,
    status: 'running'
  };
  if (operation === 'migrate-plugin') {
    s.liveDirectoryPlugin = row.path;
    fs.mkdirSync(row.path, {recursive: true});
    s.legacyHistory = legacyHistoryInput(s);
    config.agents.providers['terminal-claude'] = engine.desiredProvider(s, runtime);
    fs.writeFileSync(s.config, JSON.stringify(config));
    row.installation = {identity: {kind: 'directory', path: row.path}};
  } else {
    row.path = gitInstallPath(s, 'u1');
    row.installation = {identity: {kind: 'git', remote: s.remote, pluginPath: s.pluginPath}, currentRevision: 'b'.repeat(40)};
    Object.assign(row, {source: 'git', remote: s.remote, commit: row.installation.currentRevision});
    config.agents.providers['terminal-claude'] = pluginProvider(s, runtime, row.path);
    fs.writeFileSync(s.config, JSON.stringify(config));
  }
  const daemon = {running: true, pid: 41000, createdAt: '2026-11-21T00:00:00.000Z', seq: 0};
  const providers = config.agents.providers;
  const classification = {version: 1, items: [], counts: {}, blocking: false};
  const deps = {
    reviewedHostOptions: reviewedHostOptions(s),
    pluginCli: {
      async list() { return row.removed ? [] : [structuredClone(row)]; },
      async configGet(key) { return {source: 'configured', path: key, set: true, value: structuredClone(providers)}; },
      async daemonStatus() { return {localDaemon: daemon.running ? 'running' : 'stopped', ...(daemon.running ? {pid: daemon.pid} : {})}; },
      async daemonStart() {
        daemon.running = true;
        daemon.seq += 1;
        daemon.pid = 41000 + daemon.seq;
        daemon.createdAt = `2026-11-21T00:00:${String(daemon.seq).padStart(2, '0')}.000Z`;
      },
      async daemonStop() { daemon.running = false; },
      async disable() { row.enabled = false; },
      async enable() { row.enabled = true; },
      async remove() { row.removed = true; },
      async install({ref}) { row.removed = false; row.installation = {identity: {kind: 'git', remote: s.remote, pluginPath: s.pluginPath}, currentRevision: ref}; },
      async update({ref}) { row.installation.currentRevision = ref; }
    },
    pluginRevision(list) {
      const entry = list.find(p => p.id === 'terminal-claude-provider' && !p.removed);
      if (!entry) return {found: false, enabled: null, status: null, kind: null, currentRevision: null};
      return {
        found: true,
        enabled: entry.enabled,
        status: entry.status,
        kind: entry.installation.identity.kind,
        currentRevision: entry.installation.currentRevision ?? null
      };
    },
    async classify() { return classification; },
    processIdentity(pid) {
      if (!daemon.running || pid !== daemon.pid) return null;
      return {pid: daemon.pid, createdAt: daemon.createdAt, commandSha256: sha('paseo')};
    }
  };
  return {s, deps, row, daemon, providers, classification, runtime};
}

test('P1 global hooks incomplete after legacy apply and 6 owned hooks block preflight until cleaned', async t => {
  const base = fixture(t);
  fs.cpSync(base.source, base.install, {recursive: true});
  await engine.preflight(base, options);
  const engPreview = await engine.preview(base, options);
  assert.equal((await engine.apply(base, {...options, reviewHash: engPreview.reviewHash})).ok, true);

  Object.assign(base, {
    operation: 'migrate-plugin',
    commit: 'a'.repeat(40),
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    rollbackArtifact: {path: path.join(base.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')},
    protectedPaths: [base.registry],
    stateRoot: base.state,
    liveDirectoryPlugin: path.join(base.install, 'provider'),
    legacyHistory: legacyHistoryInput(base)
  });
  fs.writeFileSync(base.rollbackArtifact.path, 'backup');
  const runtime = JSON.parse(fs.readFileSync(path.join(base.registry, 'terminal-chat-runtime.json'), 'utf8'));
  const config = JSON.parse(fs.readFileSync(base.config, 'utf8'));
  const row = {
    id: 'terminal-claude-provider',
    path: base.liveDirectoryPlugin,
    enabled: true,
    status: 'running',
    installation: {identity: {kind: 'directory', path: base.liveDirectoryPlugin}}
  };
  const deps = {
    reviewedHostOptions: reviewedHostOptions(base),
    pluginCli: {
      async list() { return [row]; },
      async configGet(key) { return {source: 'configured', path: key, set: true, value: config.agents.providers}; }
    },
    async classify() { return {version: 1, items: [], counts: {}, blocking: false}; }
  };

  const incomplete = await migrationPreflight(base, deps);
  assert.equal(incomplete.ok, false);
  const incBlocker = incomplete.blockers.find(b => b.code === 'GLOBAL_HOOKS_INCOMPLETE');
  assert.ok(incBlocker);
  assert.equal(incBlocker.detail, null);
  assert.equal(Object.hasOwn(incBlocker, 'next'), false);

  const settings = JSON.parse(fs.readFileSync(base.settings, 'utf8'));
  for (const event of ['MessageDisplay', 'Stop', 'StopFailure']) {
    settings.hooks[event] = [{
      hooks: [{
        type: 'http',
        url: `http://127.0.0.1:${runtime.hookPort}/terminal-chat/${event}`,
        headers: {'X-Paseo-Terminal-Id': '$PASEO_TERMINAL_ID'},
        allowedEnvVars: ['PASEO_TERMINAL_ID'],
        timeout: 1
      }]
    }];
  }
  fs.writeFileSync(base.settings, JSON.stringify(settings));
  const present = await migrationPreflight(base, deps);
  assert.equal(present.ok, false);
  assert.ok(present.blockers.some(b => b.code === 'GLOBAL_HOOKS_PRESENT'));

  withoutOwnedGlobalHooks(base);
  const clean = await migrationPreflight(base, deps);
  assert.equal(clean.ok, true, JSON.stringify(clean.blockers));
});

test('P2 runtime registry mismatch or non-loopback ws url triggers HOME_BINDING_MISMATCH', async t => {
  for (const edit of [
    r => { r.registry = 'C:\\some-other-registry'; },
    r => { r.url = 'ws://example.com:29660/ws'; },
    r => { r.url = 'http://127.0.0.1:29660/ws'; }
  ]) {
    const {s, deps} = setup(t);
    const rtFile = path.join(s.registry, 'terminal-chat-runtime.json');
    const rt = JSON.parse(fs.readFileSync(rtFile, 'utf8'));
    edit(rt);
    fs.writeFileSync(rtFile, JSON.stringify(rt));
    const res = await migrationPreflight(s, deps);
    assert.equal(res.ok, false);
    assert.ok(res.blockers.some(b => b.code === 'HOME_BINDING_MISMATCH'), JSON.stringify(res.blockers));
  }
});

test('P3 pluginsEnabled false or missing triggers PLUGINS_NOT_ENABLED', async t => {
  for (const mode of ['false', 'delete']) {
    const {s, deps} = setup(t);
    const config = JSON.parse(fs.readFileSync(s.config, 'utf8'));
    if (mode === 'false') config.pluginsEnabled = false;
    else delete config.pluginsEnabled;
    fs.writeFileSync(s.config, JSON.stringify(config));
    const res = await migrationPreflight(s, deps);
    assert.equal(res.ok, false);
    assert.ok(res.blockers.some(b => b.code === 'PLUGINS_NOT_ENABLED'));
  }
});

test('P4 validateMigrationSpec validates legacyHistory for migrate and forbids it for update', t => {
  const mig = setup(t, 'migrate-plugin').s;
  const badCases = [
    undefined,
    null,
    [],
    'str',
    {...mig.legacyHistory, sourceRoot: 'relative/path'},
    {...mig.legacyHistory, archiveParent: 'relative/path'},
    {...mig.legacyHistory, sourceDigest: 'Z'.repeat(64)},
    {...mig.legacyHistory, sourceDigest: 'a'.repeat(63)},
    {...mig.legacyHistory, extra: 1},
    {sourceRoot: mig.legacyHistory.sourceRoot, archiveParent: mig.legacyHistory.archiveParent}
  ];
  for (const bad of badCases) {
    const candidate = {...mig};
    if (bad === undefined) delete candidate.legacyHistory;
    else candidate.legacyHistory = bad;
    assert.throws(() => validateMigrationSpec(candidate), {code: 'MIGRATION_SPEC_INVALID', detail: 'legacyHistory'});
  }

  const upd = setup(t, 'update-plugin').s;
  assert.throws(
    () => validateMigrationSpec({...upd, legacyHistory: legacyHistoryInput(upd)}),
    {code: 'MIGRATION_SPEC_INVALID', detail: 'legacyHistory'}
  );
  assert.throws(
    () => validateMigrationSpec({...mig, legacyHistory: {...mig.legacyHistory, sourceRoot: mig.evidence}}),
    {code: 'MIGRATION_SPEC_INVALID', detail: 'evidence'}
  );
});

test('P5 preflight propagates legacyHistory freeze plan codes SOURCE_DIGEST_MISMATCH and INVALID_MANIFEST', async t => {
  {
    const {s, deps} = setup(t, 'migrate-plugin');
    fs.writeFileSync(path.join(s.legacyHistory.sourceRoot, 'manifest.json'), JSON.stringify({v: 1, entries: [{id: 1}]}));
    const res = await migrationPreflight(s, deps);
    assert.equal(res.ok, false);
    assert.ok(res.blockers.some(b => b.code === 'SOURCE_DIGEST_MISMATCH'));
  }
  {
    const {s, deps} = setup(t, 'migrate-plugin');
    const badManifest = JSON.stringify({v: 2, entries: []});
    fs.writeFileSync(path.join(s.legacyHistory.sourceRoot, 'manifest.json'), badManifest);
    s.legacyHistory.sourceDigest = sha(badManifest);
    const res = await migrationPreflight(s, deps);
    assert.equal(res.ok, false);
    assert.ok(res.blockers.some(b => b.code === 'INVALID_MANIFEST'));
  }
});

test('P6 maintenance marker without matching permit blocks preflight with MAINTENANCE_IN_PROGRESS', async t => {
  const {s, deps} = setup(t, 'migrate-plugin');
  const markerBytes = Buffer.from(JSON.stringify({v: 1, kind: 'terminal-chat-maintenance'}));
  fs.writeFileSync(maintenanceMarkerFile(s), markerBytes);
  const noPermit = await migrationPreflight(s, deps);
  assert.ok(noPermit.blockers.some(b => b.code === 'MAINTENANCE_IN_PROGRESS'));

  fs.writeFileSync(activationPermitFile(s), JSON.stringify({
    v: 1, kind: ACTIVATION_PERMIT_KIND, markerSha256: '0'.repeat(64)
  }));
  const wrongPermit = await migrationPreflight(s, deps);
  assert.ok(wrongPermit.blockers.some(b => b.code === 'MAINTENANCE_IN_PROGRESS'));

  fs.writeFileSync(activationPermitFile(s), JSON.stringify({
    v: 1, kind: ACTIVATION_PERMIT_KIND, markerSha256: sha(markerBytes)
  }));
  const matchingPermit = await migrationPreflight(s, deps);
  assert.equal(matchingPermit.ok, true, JSON.stringify(matchingPermit.blockers));
});

test('P7 update preflight checks pluginProvider and pluginInstallPath', async t => {
  {
    const {s, deps} = setup(t, 'update-plugin');
    const config = JSON.parse(fs.readFileSync(s.config, 'utf8'));
    delete config.agents.providers['terminal-claude'];
    fs.writeFileSync(s.config, JSON.stringify(config));
    const res = await migrationPreflight(s, deps);
    assert.ok(res.blockers.some(b => b.code === 'PROVIDER_OVERRIDE_DRIFT'));
  }
  {
    const {s, deps, runtime} = setup(t, 'update-plugin');
    const config = JSON.parse(fs.readFileSync(s.config, 'utf8'));
    config.agents.providers['terminal-claude'] = engine.desiredProvider(s, runtime);
    fs.writeFileSync(s.config, JSON.stringify(config));
    const res = await migrationPreflight(s, deps);
    assert.ok(res.blockers.some(b => b.code === 'PROVIDER_OVERRIDE_DRIFT'));
  }
  {
    const {s, deps} = setup(t, 'update-plugin');
    const res = await migrationPreflight(s, deps);
    assert.equal(res.ok, true, JSON.stringify(res.blockers));
  }
  {
    const {s, deps, row} = setup(t, 'update-plugin');
    row.path = path.join(s.home, 'plugins', 'terminal-claude-provider', 'checkout', 'stage', 'terminal-chat');
    const res = await migrationPreflight(s, deps);
    assert.ok(res.blockers.some(b => b.code === 'PLUGIN_INSTALL_PATH_INVALID'));
  }
});

test('P8 ReviewHash binds pluginSettings, legacyHistory, maintenance and globalHooks', async t => {
  const {s, deps} = setup(t, 'migrate-plugin');
  const first = await migrationPreview(s, deps);
  assert.equal(first.inputs.pluginSettings, null);
  assert.equal(typeof first.inputs.legacyHistory, 'string');
  assert.deepEqual(first.inputs.maintenance, {marker: null, permit: null});
  assert.equal(typeof first.inputs.globalHooks, 'string');
  assert.equal(first.inputs.pluginsEnabled, true);

  const psDir = path.join(s.home, 'plugin-settings', 'terminal-claude-provider');
  fs.mkdirSync(psDir, {recursive: true});
  fs.writeFileSync(path.join(psDir, 'runtime.json'), JSON.stringify({version: 1, values: {}}));
  const second = await migrationPreview(s, deps);
  assert.notEqual(second.inputs.pluginSettings, first.inputs.pluginSettings);
  assert.notEqual(second.reviewHash, first.reviewHash);

  const nextManifest = JSON.stringify({v: 1, entries: ['x']});
  fs.writeFileSync(path.join(s.legacyHistory.sourceRoot, 'manifest.json'), nextManifest);
  s.legacyHistory.sourceDigest = sha(nextManifest);
  const third = await migrationPreview(s, deps);
  assert.notEqual(third.inputs.legacyHistory, second.inputs.legacyHistory);
  assert.notEqual(third.reviewHash, second.reviewHash);

  const markerBytes = Buffer.from(JSON.stringify({v: 1, kind: 'terminal-chat-maintenance'}));
  const permitBytes = Buffer.from(JSON.stringify({v: 1, kind: ACTIVATION_PERMIT_KIND, markerSha256: sha(markerBytes)}));
  fs.writeFileSync(maintenanceMarkerFile(s), markerBytes);
  fs.writeFileSync(activationPermitFile(s), permitBytes);
  const fourth = await migrationPreview(s, deps);
  assert.deepEqual(fourth.inputs.maintenance, {marker: sha(markerBytes), permit: sha(permitBytes)});
  assert.notEqual(fourth.reviewHash, third.reviewHash);

  const upd = setup(t, 'update-plugin');
  const updPreview = await migrationPreview(upd.s, upd.deps);
  assert.equal(updPreview.inputs.legacyHistory, null);
});

test('E1 E2 E3 plan failure records interrupted pending with code and resumes cleanly while apply/non-serializable preserve semantics', async t => {
  for (const mode of ['return-code', 'throw-code']) {
    const {s, deps} = setup(t, 'migrate-plugin');
    const preview = await migrationPreview(s, deps);
    let failPlan = true;
    const stepFactory = name => ({
      name,
      plan() {
        if (name === 'export-settings' && failPlan) {
          if (mode === 'return-code') return {ok: false, code: 'X_BLOCKED'};
          fail('X_BLOCKED');
        }
        return {summary: {name}, digest: migrationReviewHash({name})};
      },
      apply() { return {journal: {name}}; },
      verify() { return {ok: true}; }
    });
    await assert.rejects(
      migrationApply(s, deps, {reviewHash: preview.reviewHash, stepFactory}),
      {code: 'X_BLOCKED'}
    );
    const interrupted = JSON.parse(fs.readFileSync(path.join(s.evidence, 'migration-transaction.json'), 'utf8'));
    assert.equal(interrupted.status, 'interrupted');
    assert.equal(interrupted.steps[0].state, 'pending');
    assert.equal(interrupted.steps[0].plan, null);
    assert.equal(interrupted.steps[0].code, 'X_BLOCKED');

    failPlan = false;
    const resumed = await migrationApply(s, deps, {reviewHash: preview.reviewHash, stepFactory});
    assert.equal(resumed.status, 'applied');
    assert.equal(resumed.steps[0].state, 'verified');
    assert.equal(resumed.steps[0].code, null);
  }

  {
    const {s, deps} = setup(t, 'migrate-plugin');
    const preview = await migrationPreview(s, deps);
    const stepFactory = name => ({
      name,
      plan: () => name === 'export-settings' ? {summary: {fn() {}}, digest: 'x'} : {summary: {name}, digest: migrationReviewHash({name})},
      apply: () => ({journal: {}}),
      verify: () => ({ok: true})
    });
    await assert.rejects(
      migrationApply(s, deps, {reviewHash: preview.reviewHash, stepFactory}),
      {code: 'MIGRATION_PLAN_NOT_SERIALIZABLE'}
    );
    assert.equal(fs.existsSync(path.join(s.evidence, 'migration-transaction.json')), false);
  }

  {
    const {s, deps} = setup(t, 'migrate-plugin');
    const preview = await migrationPreview(s, deps);
    const stepFactory = name => ({
      name,
      plan: () => ({summary: {name}, digest: migrationReviewHash({name})}),
      apply: () => name === 'export-settings' ? {ok: false, code: 'Y_APPLY_FAILED'} : {journal: {}},
      verify: () => ({ok: true})
    });
    await assert.rejects(
      migrationApply(s, deps, {reviewHash: preview.reviewHash, stepFactory}),
      {code: 'Y_APPLY_FAILED'}
    );
    const failed = JSON.parse(fs.readFileSync(path.join(s.evidence, 'migration-transaction.json'), 'utf8'));
    assert.equal(failed.status, 'failed');
    assert.equal(failed.steps[0].state, 'failed');
    assert.equal(failed.steps[0].code, 'Y_APPLY_FAILED');
  }
});

test('D1 D2 management daemon identity in start journal and stop plan/final resolves verify semantics', async t => {
  const {s, deps, daemon} = setup(t, 'migrate-plugin');
  const preview = await migrationPreview(s, deps);
  const done = new Set();
  const stepFactory = (name, ctx) => cliStepFactory(name, ctx) ?? {
    name,
    plan: () => ({summary: {name}, digest: migrationReviewHash({name})}),
    apply: () => { done.add(name); return {journal: {name}}; },
    verify: () => ({ok: done.has(name)})
  };
  const tx = await migrationApply(s, deps, {reviewHash: preview.reviewHash, stepFactory});
  assert.equal(tx.status, 'applied');
  const startRow = tx.steps.find(r => r.name === 'start-management-daemon');
  const stopRow = tx.steps.find(r => r.name === 'stop-management-daemon');
  const expectedIdentity = {pid: 41001, createdAt: '2026-11-21T00:00:01.000Z'};
  assert.deepEqual(startRow.journal.managementDaemon, expectedIdentity);
  assert.deepEqual(stopRow.plan.summary.managementDaemon, expectedIdentity);

  daemon.running = true;
  daemon.pid = 41099;
  daemon.createdAt = '2026-11-21T00:09:99.000Z';
  assert.deepEqual(await migrationVerify(s, deps, {stepFactory}), {ok: true});

  daemon.pid = expectedIdentity.pid;
  daemon.createdAt = expectedIdentity.createdAt;
  await assert.rejects(migrationVerify(s, deps, {stepFactory}), {code: 'MANAGEMENT_DAEMON_STILL_RUNNING'});

  const f2 = setup(t, 'migrate-plugin');
  const p2 = await migrationPreview(f2.s, f2.deps);
  const done2 = new Set();
  const sf2 = (name, ctx) => {
    if (name === 'stop-management-daemon') return cliStepFactory(name, ctx);
    return cliStepFactory(name, ctx) ?? {
      name,
      plan: () => ({summary: {name}, digest: migrationReviewHash({name})}),
      apply: () => {
        done2.add(name);
        if (name === 'publish-projections') f2.daemon.running = false;
        return {journal: {name}};
      },
      verify: () => ({ok: done2.has(name)})
    };
  };
  await assert.rejects(
    migrationApply(f2.s, f2.deps, {reviewHash: p2.reviewHash, stepFactory: sf2}),
    {code: 'MANAGEMENT_DAEMON_IDENTITY_UNAVAILABLE'}
  );
  const tx2 = JSON.parse(fs.readFileSync(path.join(f2.s.evidence, 'migration-transaction.json'), 'utf8'));
  assert.equal(tx2.status, 'interrupted');
  const stop2 = tx2.steps.find(r => r.name === 'stop-management-daemon');
  assert.equal(stop2.state, 'pending');
  assert.equal(stop2.plan, null);
  assert.equal(stop2.code, 'MANAGEMENT_DAEMON_IDENTITY_UNAVAILABLE');

  f2.daemon.running = true;
  f2.daemon.pid = 41005;
  f2.daemon.createdAt = '2026-11-21T00:00:05.000Z';
  const resumed = await migrationApply(f2.s, f2.deps, {reviewHash: p2.reviewHash, stepFactory: sf2});
  assert.equal(resumed.status, 'applied');
});
