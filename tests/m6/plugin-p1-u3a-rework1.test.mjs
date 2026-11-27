import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import * as engine from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {pluginProvider} from '../../deploy/plugin-migration-activation-contract.mjs';
import {ownRoot, repo} from '../../deploy/test-support.mjs';
import {gitInstallPath, withPluginsEnabled, withoutOwnedGlobalHooks} from './plugin-p1-mg3c-world.mjs';

const blob = b => createHash('sha1').update(Buffer.from('blob ' + b.length + '\0')).update(b).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

function writeHostFiles(dir, exeBytes, asarBytes) {
  const exePath = path.join(dir, 'Paseo.exe');
  const asarPath = path.join(dir, 'resources', 'app.asar');
  const runnerPath = path.join(dir, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  fs.mkdirSync(path.dirname(asarPath), {recursive: true});
  fs.mkdirSync(path.dirname(runnerPath), {recursive: true});
  fs.writeFileSync(exePath, exeBytes);
  fs.writeFileSync(asarPath, asarBytes);
  fs.writeFileSync(runnerPath, 'runner');
  return {
    dir,
    exeSha: sha(Buffer.from(exeBytes)),
    asarSha: sha(Buffer.from(asarBytes))
  };
}

function makeEntryForRoot(version, hostRoot, hostInfo, baseEntry) {
  const entry = structuredClone(baseEntry);
  entry.version = version;
  entry.installIdentity = {
    paseoExe: {fileVersion: version, sha256: hostInfo.exeSha},
    appAsar: {sha256: hostInfo.asarSha}
  };
  const fromRoot = path.dirname(entry.cli.program);
  const fromUrl = pathToFileURL(fromRoot).href;
  const toRoot = path.resolve(hostRoot);
  const toUrl = pathToFileURL(toRoot).href;
  const remap = v => typeof v === 'string'
    ? (v.startsWith(fromRoot + '\\') ? toRoot + v.slice(fromRoot.length)
      : v.startsWith(fromUrl + '/') ? toUrl + v.slice(fromUrl.length) : v)
    : Array.isArray(v) ? v.map(remap)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]))
    : v;
  entry.cli = remap(entry.cli);
  entry.cli.admissionPin.cliVersion = version;
  entry.cli.admissionPin.clientVersion = version;
  entry.cli.admissionPin.files[0].sha256 = hostInfo.exeSha;
  entry.cli.admissionPin.files[1].sha256 = hostInfo.asarSha;
  entry.cli.admissionPin.files[2].sha256 = sha('runner');
  return entry;
}

function buildManifest(sourceDir, deployDir) {
  const files = {};
  const walk = dir => {
    for (const ent of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else files[path.relative(sourceDir, full).split(path.sep).join('/')] = blob(fs.readFileSync(full));
    }
  };
  walk(sourceDir);
  writeJson(path.join(deployDir, 'candidate-manifest.json'), {base: engine.BASE, files});
}

function snapshotTreeAndFiles(roots, labelFiles) {
  const map = new Map();
  const walk = (root, prefix) => {
    for (const ent of fs.readdirSync(root, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(root, ent.name);
      const key = prefix + '/' + ent.name;
      if (ent.isDirectory()) walk(full, key);
      else map.set(key, fs.readFileSync(full));
    }
  };
  for (const [label, dir] of Object.entries(roots)) {
    if (fs.existsSync(dir)) walk(dir, label);
  }
  for (const [label, file] of Object.entries(labelFiles)) {
    assert.ok(fs.existsSync(file), 'expected existing file for snapshot: ' + label);
    const buf = fs.readFileSync(file);
    assert.ok(buf.length > 0, 'expected non-empty snapshot file: ' + label);
    map.set(label, buf);
  }
  assert.ok(map.has('evidence/migration-transaction.json'), 'transaction file must exist in snapshot');
  assert.ok(map.get('evidence/migration-transaction.json').length > 0);
  return map;
}

function assertSnapshotsByteEqual(before, after) {
  assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  for (const [k, buf] of before.entries()) {
    assert.equal(after.get(k).equals(buf), true, 'bytes changed for ' + k);
  }
}

function localFixture(t) {
  const root = ownRoot(t);
  const s = Object.fromEntries(['home', 'state', 'registry', 'install', 'backup', 'evidence', 'privateRoot'].map(k => [k, path.join(root, k)]));
  for (const key of ['home', 'state', 'registry', 'install', 'evidence']) fs.mkdirSync(s[key], {recursive: true});
  Object.assign(s, {source:path.join(repo, 'stage/terminal-chat'), oldRuntime:path.join(s.state, 'terminal-chat-runtime.json'), settings:path.join(s.home, 'settings.json'), config:path.join(s.home, 'config.json'), legacyManifest:path.join(s.state, 'backup-manifest.json'), reviewedCli:path.join(root, 'reviewed-cli.json'), nodePath:process.execPath, claudePath:process.execPath, claudeMinVersion:'2.1.323', rehearsalRoot:root, paseoInstallRoot:path.join(root, 'unreviewed')});
  fs.writeFileSync(path.join(s.install, 'bridge.mjs'), 'old code\r\n');
  writeJson(s.oldRuntime, {registry:s.registry, url:'ws://127.0.0.1:29660/ws', hookPort:28468, managedEnabled:true, hiddenTerminal:true, claudePath:process.execPath});
  const command = `"${process.execPath}" "${path.join(s.install, 'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider = {extends:'acp', command:[process.execPath, path.join(s.install, 'bridge.mjs')], env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  writeJson(s.settings, {hooks:Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'SessionEnd'].map(event => [event, [{hooks:[{type:'command', command, timeout:1}]}]]))});
  writeJson(s.config, {daemon:{mcp:{injectIntoAgents:true}}, agents:{providers:{'terminal-claude':provider}}, plugins:{'better-paseo':{enabled:true}}});
  writeJson(s.legacyManifest, {v:1, status:'active', targets:[s.settings,s.config,s.oldRuntime], owned:{command,provider}});
  writeJson(path.join(s.registry, 'bindings.json'), {v:1, bindings:{}});
  writeJson(s.reviewedCli, readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json')).cli);
  return s;
}

async function setupScratchMigration(t, tag) {
  const scratch = ownRoot(t);
  const deployDir = path.join(scratch, 'deploy');
  const sourceDir = path.join(scratch, 'stage', 'terminal-chat');
  const regDir = path.join(deployDir, 'reviewed-paseo');
  fs.mkdirSync(regDir, {recursive: true});
  for (const ent of fs.readdirSync(path.join(repo, 'deploy'), {withFileTypes: true})) {
    if (!ent.isFile()) continue;
    if (ent.name.endsWith('.mjs') && !ent.name.endsWith('.test.mjs')) {
      fs.copyFileSync(path.join(repo, 'deploy', ent.name), path.join(deployDir, ent.name));
    }
  }
  fs.cpSync(path.join(repo, 'deploy', 'maintenance'), path.join(deployDir, 'maintenance'), {recursive: true});
  fs.cpSync(path.join(repo, 'stage', 'terminal-chat'), sourceDir, {recursive: true});

  const baseEntry = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const liveHostDir = path.join(scratch, 'paseo-live');
  const altHostDir = path.join(scratch, 'paseo-alt-b');
  let unreviewedHostDir = path.join(scratch, 'paseo-unreviewed');

  const hostA = writeHostFiles(liveHostDir, 'paseo-0174-exe', 'paseo-0174-asar');
  const hostBInfo = {
    dir: liveHostDir,
    exeSha: sha(Buffer.from('paseo-0175-exe')),
    asarSha: sha(Buffer.from('paseo-0175-asar'))
  };
  const hostC = writeHostFiles(altHostDir, 'paseo-0176-exe', 'paseo-0176-asar');
  writeHostFiles(unreviewedHostDir, 'paseo-unreviewed-exe', 'paseo-unreviewed-asar');

  const entryA = makeEntryForRoot('0.17.4', liveHostDir, hostA, baseEntry);
  const entryB = makeEntryForRoot('0.17.5', liveHostDir, hostBInfo, baseEntry);
  const entryC = makeEntryForRoot('0.17.6', altHostDir, hostC, baseEntry);
  writeJson(path.join(regDir, '0.17.4.json'), entryA);
  writeJson(path.join(regDir, '0.17.5.json'), entryB);
  writeJson(path.join(regDir, '0.17.6.json'), entryC);

  writeJson(path.join(sourceDir, 'vendor', 'VERSION.json'), {
    schema: 1,
    paseoVersion: '0.17.4',
    pureRules: {
      sourceAgentSha256: baseEntry.vendorSource.sourceAgentSha256,
      modelManifestSha256: baseEntry.vendorSource.modelManifestSha256,
      entries: []
    }
  });
  buildManifest(sourceDir, deployDir);

  const modUrl = pathToFileURL(path.join(deployDir, 'plugin-migration.mjs')).href + '?rw1=' + tag + '-' + Date.now();
  const migration = await import(modUrl);

  const s = localFixture(t);
  unreviewedHostDir = path.join(s.rehearsalRoot, 'paseo-unreviewed');
  writeHostFiles(unreviewedHostDir, 'paseo-unreviewed-exe', 'paseo-unreviewed-asar');
  const runtime = readJson(s.oldRuntime);
  fs.copyFileSync(s.oldRuntime, path.join(s.registry, 'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(s);
  withPluginsEnabled(s);
  Object.assign(s, {
    source: sourceDir,
    paseoInstallRoot: liveHostDir,
    operation: 'update-plugin',
    commit: 'a'.repeat(40),
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    rollbackArtifact: {path: path.join(s.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')},
    protectedPaths: [s.registry],
    stateRoot: s.state
  });
  writeJson(s.reviewedCli, entryA.cli);

  const rowPath = gitInstallPath(s, 'rw1');
  fs.mkdirSync(rowPath, {recursive: true});
  fs.writeFileSync(s.rollbackArtifact.path, 'backup');
  const row = {
    id: 'terminal-claude-provider',
    path: rowPath,
    source: 'git',
    remote: s.remote,
    commit: 'b'.repeat(40),
    enabled: true,
    status: 'running',
    installation: {identity: {kind: 'git', remote: s.remote, pluginPath: s.pluginPath}, currentRevision: 'b'.repeat(40)}
  };
  const config = readJson(s.config);
  config.agents.providers = {other: {extends: 'acp'}, 'terminal-claude': pluginProvider(s, runtime, row.path)};
  writeJson(s.config, config);

  const deps = {
    pluginCli: {
      async list() { return [structuredClone(row)]; },
      async configGet(key) { return {source: 'configured', path: key, set: true, value: structuredClone(config.agents.providers)}; },
      async daemonStatus() { return {localDaemon: 'running', pid: 41000}; }
    },
    pluginRevision(list) {
      const item = list.find(x => x.id === 'terminal-claude-provider');
      return {found: !!item, enabled: item?.enabled ?? null, status: item?.status ?? null, kind: item?.installation?.identity?.kind ?? null, currentRevision: item?.installation?.currentRevision ?? null};
    },
    async classify() { return {version: 1, items: [], counts: {}, blocking: false}; }
  };

  let stepCalls = 0;
  let interruptAt = null;
  const done = new Set();
  const stepFactory = name => ({
    name,
    plan() {
      stepCalls++;
      return {summary: {name}, digest: migration.migrationReviewHash({name})};
    },
    apply() {
      stepCalls++;
      if (name === interruptAt) throw Error('SIMULATED_INTERRUPT');
      done.add(name);
      return {journal: {name}};
    },
    verify() {
      stepCalls++;
      return {ok: done.has(name), code: 'STEP_DATA_MISSING'};
    },
    final() {
      stepCalls++;
      return {ok: done.has(name), code: 'FINAL_MISSING'};
    }
  });

  const snap = () => snapshotTreeAndFiles(
    {evidence: s.evidence, home: s.home, registry: s.registry, state: s.state},
    {
      config: s.config,
      settings: s.settings,
      oldRuntime: s.oldRuntime,
      runtimeInRegistry: path.join(s.registry, 'terminal-chat-runtime.json'),
      rollbackArtifact: s.rollbackArtifact.path,
      reviewedCli: s.reviewedCli
    }
  );

  return {
    scratch, deployDir, sourceDir, regDir,
    liveHostDir, altHostDir, unreviewedHostDir,
    hostA, entryA, hostBInfo, entryB, hostC, entryC,
    migration, s, deps, stepFactory,
    setInterruptAt: name => { interruptAt = name; },
    getStepCalls: () => stepCalls,
    resetStepCalls: () => { stepCalls = 0; },
    snap,
    txFile: path.join(s.evidence, 'migration-transaction.json'),
    lockFile: path.join(s.evidence, 'migration.lock')
  };
}

test('P3 interrupted transaction detects replacement by an unreviewed host and zero step calls', async t => {
  const ctx = await setupScratchMigration(t, 'unreg');
  const preview = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    /SIMULATED_INTERRUPT/
  );
  assert.equal(readJson(ctx.txFile).status, 'interrupted');

  ctx.setInterruptAt(null);
  ctx.resetStepCalls();
  const sUnreg = {...ctx.s, paseoInstallRoot: ctx.unreviewedHostDir};
  const before = ctx.snap();
  await assert.rejects(
    ctx.migration.migrationApply(sUnreg, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    {code: 'REVIEWED_HOST_CHANGED'}
  );
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(before, ctx.snap());
  assert.equal(fs.existsSync(ctx.lockFile), false);

  writeHostFiles(ctx.liveHostDir, 'unregistered-auto-upgraded-exe', 'unregistered-auto-upgraded-asar');
  const beforeInPlace = ctx.snap();
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    {code: 'REVIEWED_HOST_CHANGED'}
  );
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(beforeInPlace, ctx.snap());
  assert.equal(fs.existsSync(ctx.lockFile), false);
});

test('R1 registered host change A to B rejects interrupted transaction with REVIEWED_HOST_CHANGED and zero step calls', async t => {
  const ctx = await setupScratchMigration(t, 'changed');
  const preview = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    /SIMULATED_INTERRUPT/
  );

  ctx.setInterruptAt(null);
  ctx.resetStepCalls();

  writeHostFiles(ctx.liveHostDir, 'paseo-0175-exe', 'paseo-0175-asar');
  const beforeInPlace = ctx.snap();
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    {code: 'REVIEWED_HOST_CHANGED'}
  );
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(beforeInPlace, ctx.snap());
  assert.equal(fs.existsSync(ctx.lockFile), false);

  const altCliFile = path.join(ctx.s.rehearsalRoot, 'reviewed-cli-c.json');
  writeJson(altCliFile, ctx.entryC.cli);
  const sAlt = {...ctx.s, paseoInstallRoot: ctx.altHostDir, reviewedCli: altCliFile};
  const beforeAlt = ctx.snap();
  await assert.rejects(
    ctx.migration.migrationApply(sAlt, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    {code: 'REVIEWED_HOST_CHANGED'}
  );
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(beforeAlt, ctx.snap());
  assert.equal(fs.existsSync(ctx.lockFile), false);
});

test('R1 same registered host records reviewedHost on creation and succeeds on resume', async t => {
  const ctx = await setupScratchMigration(t, 'same');
  const preview = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    /SIMULATED_INTERRUPT/
  );

  const expectedHost = {
    version: '0.17.4',
    paseoExe: {sha256: ctx.hostA.exeSha},
    appAsar: {sha256: ctx.hostA.asarSha}
  };
  const interruptedTx = readJson(ctx.txFile);
  assert.equal(interruptedTx.status, 'interrupted');
  assert.deepEqual(interruptedTx.reviewedHost, expectedHost);

  ctx.setInterruptAt(null);
  const completedTx = await ctx.migration.migrationApply(ctx.s, ctx.deps, {
    reviewHash: preview.reviewHash,
    stepFactory: ctx.stepFactory
  });
  assert.equal(completedTx.status, 'applied');
  assert.deepEqual(readJson(ctx.txFile).reviewedHost, expectedHost);
});

test('R1 legacy interrupted transaction without reviewedHost resumes on registered host and writes reviewedHost', async t => {
  const ctx = await setupScratchMigration(t, 'legacy-ok');
  const preview = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    /SIMULATED_INTERRUPT/
  );

  const legacyTx = readJson(ctx.txFile);
  delete legacyTx.reviewedHost;
  writeJson(ctx.txFile, legacyTx);
  assert.equal(Object.hasOwn(readJson(ctx.txFile), 'reviewedHost'), false);

  ctx.setInterruptAt(null);
  const resumed = await ctx.migration.migrationApply(ctx.s, ctx.deps, {
    reviewHash: preview.reviewHash,
    stepFactory: ctx.stepFactory
  });
  assert.equal(resumed.status, 'applied');
  assert.deepEqual(readJson(ctx.txFile).reviewedHost, {
    version: '0.17.4',
    paseoExe: {sha256: ctx.hostA.exeSha},
    appAsar: {sha256: ctx.hostA.asarSha}
  });
});

test('R1 legacy interrupted transaction without reviewedHost rejects on unregistered host with zero step calls', async t => {
  const ctx = await setupScratchMigration(t, 'legacy-unreg');
  const preview = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    /SIMULATED_INTERRUPT/
  );

  const legacyTx = readJson(ctx.txFile);
  delete legacyTx.reviewedHost;
  writeJson(ctx.txFile, legacyTx);

  ctx.setInterruptAt(null);
  ctx.resetStepCalls();
  writeHostFiles(ctx.liveHostDir, 'legacy-unreviewed-exe', 'legacy-unreviewed-asar');
  const before = ctx.snap();
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    {code: 'REVIEWED_HOST_UNKNOWN'}
  );
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(before, ctx.snap());
  assert.equal(fs.existsSync(ctx.lockFile), false);
});

test('R1 resume on same registered host still enforces sourceCheck and cliCheck version gates', async t => {
  const ctx = await setupScratchMigration(t, 'same-gate');
  const preview = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    /SIMULATED_INTERRUPT/
  );

  ctx.setInterruptAt(null);
  ctx.resetStepCalls();
  const tamperedCli = structuredClone(ctx.entryA.cli);
  tamperedCli.admissionPin.cliVersion = '0.17.9';
  writeJson(ctx.s.reviewedCli, tamperedCli);
  const beforeCliTamper = ctx.snap();
  await assert.rejects(
    ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash: preview.reviewHash, stepFactory: ctx.stepFactory}),
    {code: 'CLI_PIN_INVALID'}
  );
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(beforeCliTamper, ctx.snap());
  assert.equal(fs.existsSync(ctx.lockFile), false);
});

test('P3 preview rechecks the host under the maintenance lock before recording', async t => {
  const ctx = await setupScratchMigration(t, 'preview-lock');
  let calls = 0;
  ctx.deps.classify = async () => {
    calls++;
    assert.equal(fs.existsSync(ctx.lockFile), true);
    writeHostFiles(ctx.liveHostDir, 'paseo-0175-exe', 'paseo-0175-asar');
    return {version:1, items:[], counts:{}, blocking:false};
  };
  const before = fs.readdirSync(ctx.s.evidence).sort();
  await assert.rejects(ctx.migration.migrationPreview(ctx.s, ctx.deps), {code:'REVIEWED_HOST_CHANGED'});
  assert.equal(calls, 1);
  assert.equal(ctx.getStepCalls(), 0);
  assert.deepEqual(fs.readdirSync(ctx.s.evidence).sort(), before);
});

test('P3 preflight honors reviewed host dependency options', async t => {
  const ctx = await setupScratchMigration(t, 'preflight-options');
  ctx.deps.reviewedHostOptions = {registryDir:ctx.regDir, readIdentity:() => ({paseoExe:{fileVersion:'9.9.9', sha256:'f'.repeat(64)}, appAsar:{sha256:'e'.repeat(64)}})};
  const result = await ctx.migration.migrationPreflight(ctx.s, ctx.deps);
  assert.ok(result.blockers.some(item => item.code === 'REVIEWED_HOST_UNKNOWN'));
});

test('P3 stops before the next action if the host changes during a transaction', async t => {
  const ctx = await setupScratchMigration(t, 'mid-transaction');
  const reviewed = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  let changed = false;
  const factory = (name, context) => {
    const step = ctx.stepFactory(name, context);
    const apply = step.apply;
    step.apply = async (...args) => {
      const result = await apply(...args);
      if (!changed) {
        changed = true;
        writeHostFiles(ctx.liveHostDir, 'paseo-0175-exe', 'paseo-0175-asar');
      }
      return result;
    };
    return step;
  };
  await assert.rejects(ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:factory}), {code:'REVIEWED_HOST_CHANGED'});
  const tx = readJson(ctx.txFile);
  assert.equal(tx.steps[0].state, 'verified');
  assert.ok(tx.steps.slice(1).every(row => row.state === 'pending'));
});

test('P3 already applied retry refuses a changed host without calling steps or rewriting journal', async t => {
  const ctx = await setupScratchMigration(t, 'applied-retry');
  const reviewed = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  await ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:ctx.stepFactory});
  ctx.resetStepCalls();
  writeHostFiles(ctx.liveHostDir, 'paseo-0175-exe', 'paseo-0175-asar');
  const before = ctx.snap();
  await assert.rejects(ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:ctx.stepFactory}), {code:'REVIEWED_HOST_CHANGED'});
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(before, ctx.snap());
});

test('P3 verification rejects changed host under lock before running final checks', async t => {
  const ctx = await setupScratchMigration(t, 'verify-host');
  const reviewed = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  await ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:ctx.stepFactory});
  ctx.resetStepCalls();
  writeHostFiles(ctx.liveHostDir, 'paseo-0175-exe', 'paseo-0175-asar');
  const before = ctx.snap();
  await assert.rejects(ctx.migration.migrationVerify(ctx.s, ctx.deps, {stepFactory:ctx.stepFactory}), {code:'REVIEWED_HOST_CHANGED'});
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(before, ctx.snap());
});

test('P3 resume refuses a re-manifested source change and preserves its journal', async t => {
  const ctx = await setupScratchMigration(t, 'changed-release');
  const reviewed = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  ctx.setInterruptAt('disable-old-plugin');
  await assert.rejects(ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:ctx.stepFactory}), /SIMULATED_INTERRUPT/);
  ctx.setInterruptAt(null);
  ctx.resetStepCalls();
  fs.appendFileSync(path.join(ctx.sourceDir, 'bridge.mjs'), '\n');
  buildManifest(ctx.sourceDir, ctx.deployDir);
  const before = ctx.snap();
  await assert.rejects(ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:ctx.stepFactory}), {code:'REVIEWED_SOURCE_CHANGED'});
  assert.equal(ctx.getStepCalls(), 0);
  assertSnapshotsByteEqual(before, ctx.snap());
});

test('P3 preview detects source and manifest replacement during inspection before recording', async t => {
  const ctx = await setupScratchMigration(t, 'preview-source-change');
  ctx.deps.classify = async () => {
    fs.appendFileSync(path.join(ctx.sourceDir, 'bridge.mjs'), '\n');
    buildManifest(ctx.sourceDir, ctx.deployDir);
    return {version:1, items:[], counts:{}, blocking:false};
  };
  const before = fs.readdirSync(ctx.s.evidence).sort();
  await assert.rejects(ctx.migration.migrationPreview(ctx.s, ctx.deps), {code:'REVIEWED_SOURCE_CHANGED'});
  assert.equal(ctx.getStepCalls(), 0);
  assert.deepEqual(fs.readdirSync(ctx.s.evidence).sort(), before);
});

test('P3 legacy rollback validates its preserved recovery source when the original source is gone', async t => {
  const ctx = await setupScratchMigration(t, 'legacy-recovery-source');
  const tool = path.join(ctx.s.evidence, 'recovery-code', 'tool');
  fs.cpSync(ctx.deployDir, path.join(tool, 'deploy'), {recursive:true});
  fs.cpSync(ctx.sourceDir, path.join(tool, 'stage', 'terminal-chat'), {recursive:true});
  ctx.s.source = path.join(ctx.s.rehearsalRoot, 'missing-original-source');
  const proof = path.join(ctx.s.evidence, 'recovery-code', 'files.json');
  writeJson(proof, {version:1, specHash:sha(engine.encode(ctx.s)), commit:'c'.repeat(40)});
  const transaction = path.join(ctx.s.evidence, 'transaction.json');
  writeJson(transaction, {version:1, phase:'apply', status:'manualRequired', specHash:sha(engine.encode(ctx.s)),
    transactionId:'recovery-test', ops:[], recoveryCode:{file:proof, sha256:sha(fs.readFileSync(proof))}});
  const before = fs.readFileSync(transaction);
  const recoveryEngine = await import(pathToFileURL(path.join(tool, 'deploy', 'engine.mjs')).href + '?recovery=' + Date.now());
  await assert.rejects(recoveryEngine.rollback(ctx.s, {boundaries:{inventory:() => []}}), {code:'ROLLBACK_REGISTRY_UNSNAPSHOTTED'});
  assert.deepEqual(fs.readFileSync(transaction), before);
});

test('P3 first apply rejects a host changed since preview without actions or journal writes', async t => {
  const ctx = await setupScratchMigration(t, 'first-apply-changed');
  const reviewed = await ctx.migration.migrationPreview(ctx.s, ctx.deps);
  writeHostFiles(ctx.liveHostDir, 'paseo-0175-exe', 'paseo-0175-asar');
  ctx.resetStepCalls();
  const before = engine.tree(ctx.s.rehearsalRoot);
  await assert.rejects(ctx.migration.migrationApply(ctx.s, ctx.deps, {reviewHash:reviewed.reviewHash, stepFactory:ctx.stepFactory}), {code:'REVIEWED_HOST_CHANGED'});
  assert.equal(ctx.getStepCalls(), 0);
  assert.deepEqual(engine.tree(ctx.s.rehearsalRoot), before);
  assert.equal(fs.existsSync(ctx.txFile), false);
});
