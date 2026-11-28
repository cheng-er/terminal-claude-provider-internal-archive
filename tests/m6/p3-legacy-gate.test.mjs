import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import {encode, preflight, preview, apply, verify, rollback, resolveCloseTimeout, rollbackCloseTimeout, tree} from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {pathToFileURL} from 'node:url';
import {copyDeployWithRegistry, fixedRegistryDir, fixture, options as fixtureOptions, ownRoot, repo} from '../../deploy/test-support.mjs';
import {migrationApply, migrationPreview} from '../../deploy/plugin-migration.mjs';
import {migrationRollbackApply, migrationRollbackPreview} from '../../deploy/plugin-migration-rollback.mjs';
import {ROLLBACK_JOURNAL_KIND, rollbackJournalFile} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {pluginProvider} from '../../deploy/plugin-migration-activation-contract.mjs';
import {readInstallIdentity, resolveReviewedHost} from '../../deploy/reviewed-paseo.mjs';

function setup(t) {
  const root = ownRoot(t);
  const s = Object.fromEntries(['home', 'state', 'registry', 'install', 'backup', 'evidence', 'privateRoot'].map(key => [key, path.join(root, key)]));
  for (const key of ['home', 'state', 'registry', 'install', 'evidence']) fs.mkdirSync(s[key], {recursive:true});
  Object.assign(s, {source:path.join(repo, 'stage/terminal-chat'), oldRuntime:path.join(s.state, 'runtime.json'), settings:path.join(s.home, 'settings.json'), config:path.join(s.home, 'config.json'), legacyManifest:path.join(s.state, 'manifest.json'), reviewedCli:path.join(root, 'reviewed-cli.json'), nodePath:process.execPath, claudePath:process.execPath, claudeMinVersion:'2.1.323', rehearsalRoot:root, paseoInstallRoot:path.join(root, 'unreviewed-host')});
  fs.mkdirSync(s.paseoInstallRoot);
  for (const file of [s.oldRuntime, s.settings, s.config, s.legacyManifest, s.reviewedCli]) fs.writeFileSync(file, '{}');
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), '{}');
  fs.writeFileSync(path.join(s.evidence, 'transaction.json'), encode({version:1, phase:'apply', status:'interrupted', specHash:sha(encode(s)), reviewHash:'a'.repeat(64), transactionId:'test', ops:[], originalInstall:{}}));
  const options = {rehearsal:true, readIdentity:() => ({productVersion:'9.9.9', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}}), boundaries:{inventory:() => [], ports:() => ({listening:[], reserved:[]})}};
  return {root, s, options};
}

for (const [name, run] of Object.entries({rollback, resolveCloseTimeout, rollbackCloseTimeout})) {
  test(`P3 legacy ${name} rejects unknown host without changing durable bytes`, async t => {
    const {root, s, options} = setup(t);
    const before = tree(root);
    await assert.rejects(run(s, options), {code:'REVIEWED_HOST_UNKNOWN'});
    assert.deepEqual(tree(root), before);
  });
}

function setupReviewed(t) {
  const {root, s, options} = setup(t);
  const host = s.paseoInstallRoot, asar = path.join(host, 'resources', 'app.asar');
  const runner = path.join(host, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  fs.mkdirSync(path.dirname(runner), {recursive:true});
  fs.writeFileSync(path.join(host, 'Paseo.exe'), 'legacy-test-exe');
  fs.writeFileSync(asar, 'legacy-test-asar');
  fs.writeFileSync(runner, 'legacy-test-runner');
  const entry = JSON.parse(fs.readFileSync(path.join(fixedRegistryDir, '0.17.4.json'), 'utf8'));
  const old = path.dirname(entry.cli.program), oldUrl = pathToFileURL(old).href, newUrl = pathToFileURL(host).href;
  const relocate = value => typeof value === 'string' ? (value.startsWith(old + '\\') ? host + value.slice(old.length) : value.startsWith(oldUrl + '/') ? newUrl + value.slice(oldUrl.length) : value) : Array.isArray(value) ? value.map(relocate) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k,v]) => [k,relocate(v)])) : value;
  entry.cli = relocate(entry.cli);
  entry.installIdentity.paseoExe.sha256 = sha('legacy-test-exe');
  entry.installIdentity.appAsar.sha256 = sha('legacy-test-asar');
  entry.cli.admissionPin.files[0].sha256 = entry.installIdentity.paseoExe.sha256;
  entry.cli.admissionPin.files[1].sha256 = entry.installIdentity.appAsar.sha256;
  entry.cli.admissionPin.files[2].sha256 = sha('legacy-test-runner');
  const registryDir = path.join(root, 'reviewed');
  fs.mkdirSync(registryDir);
  fs.writeFileSync(path.join(registryDir, '0.17.4.json'), JSON.stringify(entry));
  fs.writeFileSync(s.reviewedCli, JSON.stringify(entry.cli));
  options.registryDir = registryDir;
  options.readIdentity = () => entry.installIdentity;
  return {root,s,options,entry};
}

function writeStaleLease(s, phase, status) {
  const file = path.join(s.evidence, 'transaction.json');
  const tx = JSON.parse(fs.readFileSync(file, 'utf8'));
  const token = 'synthetic-lease';
  const lock = {tool:'m6-d1', transactionId:tx.transactionId, pid:55555, createdAt:'2026-01-01T00:00:00Z', commandSha256:sha('synthetic-command'), token, tokenSha256:sha(token)};
  fs.writeFileSync(file, encode({...tx, phase, status, locks:[{...lock, state:'prepared'}]}));
  fs.writeFileSync(path.join(s.registry, 'coordinator.lock'), encode(lock));
}

for (const status of ['interrupted', 'resolved']) {
  for (const apply of [false, true]) {
    test('P3 historical close-timeout rollback preserves stale lease and journal: ' + status + ' / ' + (apply ? 'apply' : 'preview'), async t => {
      const {root,s,options} = setupReviewed(t);
      writeStaleLease(s, 'resolve-close-timeout', status);
      options.boundaries.processIdentity = pid => pid === process.pid ? {pid, createdAt:'2026-01-01T00:00:01Z'} : null;
      const before = tree(root);
      await assert.rejects(rollbackCloseTimeout(s, {...options,apply}), {code:'REVIEWED_IDENTITY_REQUIRED'});
      assert.deepEqual(tree(root), before);
    });
  }
}

test('P3 legacy preflight refuses unknown host before recovering a stale lease', async t => {
  const {root,s,options} = setup(t);
  writeStaleLease(s, 'apply', 'interrupted');
  options.boundaries.processIdentity = () => null;
  const before = tree(root);
  await assert.rejects(preflight(s, options), {code:'REVIEWED_HOST_UNKNOWN'});
  assert.deepEqual(tree(root), before);
});

test('P3 legacy preflight preserves a stale lease if its journal lacks identity', async t => {
  const {root,s,options} = setupReviewed(t);
  writeStaleLease(s, 'apply', 'interrupted');
  options.boundaries.processIdentity = () => null;
  const before = tree(root);
  await assert.rejects(preflight(s, options), {code:'REVIEWED_IDENTITY_REQUIRED'});
  assert.deepEqual(tree(root), before);
});

const lockOwner = {pid:55555, createdAt:'2026-01-01T00:00:00Z', token:'12ee5296-cb84-4661-a8eb-685648a2ecbe'};
const selfIdentity = {pid:process.pid, createdAt:'2026-01-01T00:00:02Z'};
const maintenanceLock = s => path.join(s.evidence, 'migration.lock');
const hasRecoveryGuidance = code => error => error.code === code && typeof error.next === 'string' && error.next.length > 0;

for (const [name, raw, ownerIdentity] of [
  ['a live owner', encode(lockOwner), () => lockOwner],
  ['a live owner reported at a different time precision', encode(lockOwner), () => ({...lockOwner, createdAt:'2026-01-01T00:00:00.0000000Z'})],
  ['malformed JSON', Buffer.from('{'), () => null],
  ['an incomplete record', encode({pid:lockOwner.pid, createdAt:lockOwner.createdAt}), () => null],
  ['a malformed creation time', encode({...lockOwner, createdAt:'0'}), () => null],
  ['an unproven owner identity', encode(lockOwner), () => ({pid:lockOwner.pid})],
  ['an unavailable owner identity probe', encode(lockOwner), () => { throw Error('IDENTITY_PROBE_FAILED'); }]
]) {
  test('P3 legacy maintenance refuses lock recovery with ' + name + ' before writes', async t => {
    const {root,s,options} = setupReviewed(t);
    fs.writeFileSync(maintenanceLock(s), raw);
    options.boundaries.processIdentity = pid => pid === process.pid ? selfIdentity : ownerIdentity();
    const before = tree(root);
    await assert.rejects(preview(s, options), hasRecoveryGuidance('MIGRATION_LOCKED'));
    assert.deepEqual(tree(root), before);
  });
}

for (const status of ['interrupted', 'manualRequired']) {
  test('P3 legacy rollback preserves a dead maintenance lock and journals when transaction identity is missing: ' + status, async t => {
    const {root,s,options} = setupReviewed(t);
    const transaction = path.join(s.evidence, 'transaction.json');
    fs.writeFileSync(transaction, encode({...JSON.parse(fs.readFileSync(transaction)), status}));
    fs.writeFileSync(maintenanceLock(s), encode(lockOwner));
    fs.writeFileSync(rollbackJournalFile(s), encode({status:'prepared'}));
    const probed = [];
    options.boundaries.processIdentity = pid => { probed.push(pid); return pid === process.pid ? selfIdentity : null; };
    const before = tree(root);
    await assert.rejects(rollback(s, options), {code:'REVIEWED_IDENTITY_REQUIRED'});
    assert.deepEqual(probed, []);
    assert.deepEqual(tree(root), before);
  });
}

test('P3 legacy maintenance rechecks host identity after probing a stale lock owner', async t => {
  const {root,s,options} = setupReviewed(t);
  fs.writeFileSync(maintenanceLock(s), encode(lockOwner));
  options.boundaries.processIdentity = pid => {
    if (pid === process.pid) return selfIdentity;
    options.readIdentity = () => ({productVersion:'9.9.9', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}});
    return null;
  };
  const before = tree(root);
  await assert.rejects(preview(s, options), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), before);
});

test('P3 legacy rollback refuses a corrupt coordinator lock without a transaction before writes', async t => {
  const {root,s,options} = setupReviewed(t);
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  fs.writeFileSync(path.join(s.registry, 'coordinator.lock'), '{');
  fs.writeFileSync(maintenanceLock(s), encode(lockOwner));
  options.boundaries.processIdentity = pid => pid === process.pid ? selfIdentity : null;
  const before = tree(root);
  await assert.rejects(rollback(s, options), hasRecoveryGuidance('LOCK_RECOVERY_REFUSED'));
  assert.deepEqual(tree(root), before);
});

test('P3 legacy rollback gives recovery guidance for a complete coordinator lock with a dead owner and no transaction', async t => {
  const {root,s,options} = setupReviewed(t);
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  const lock = path.join(s.registry, 'coordinator.lock');
  const raw = encode({pid:lockOwner.pid, token:lockOwner.token, startedAt:lockOwner.createdAt});
  fs.writeFileSync(lock, raw);
  options.boundaries.processIdentity = () => null;
  const evidence = fs.readdirSync(s.evidence);
  const before = tree(root);
  await assert.rejects(rollback(s, options), hasRecoveryGuidance('LOCK_RECOVERY_REFUSED'));
  assert.deepEqual(fs.readFileSync(lock), raw);
  assert.deepEqual(fs.readdirSync(s.evidence), evidence);
  assert.deepEqual(tree(root), before);
});

test('P3 legacy rollback reports a missing transaction when there is no coordinator lock', async t => {
  const {root,s,options} = setupReviewed(t);
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  const before = tree(root);
  await assert.rejects(rollback(s, options), {code:'MISSING_TRANSACTION'});
  assert.deepEqual(tree(root), before);
});

for (const [reason, identity] of [
  ['owner-dead', null],
  ['pid-reused', {...lockOwner, createdAt:'2026-01-01T00:00:00.0000001Z'}]
]) {
  test('P3 legacy maintenance recovers an authenticated stale lock and records ' + reason, async t => {
    const s = fixture(t);
    const probed = [];
    const options = {...fixtureOptions, boundaries:{...fixtureOptions.boundaries, processIdentity:pid => {
      probed.push(pid);
      return pid === process.pid ? selfIdentity : identity;
    }}};
    assert.equal((await preflight(s, options)).ok, true);
    fs.writeFileSync(maintenanceLock(s), encode(lockOwner));
    assert.equal((await preview(s, options)).dryRun, true);
    assert.ok(probed.includes(lockOwner.pid));
    assert.equal(fs.existsSync(maintenanceLock(s)), false);
    const evidence = JSON.parse(fs.readFileSync(path.join(s.evidence, 'migration-lock-recovery.json')));
    assert.equal(evidence.ok, true);
    assert.equal(evidence.pid, lockOwner.pid);
    assert.equal(evidence.createdAt, lockOwner.createdAt);
    assert.equal(evidence.reason, reason);
  });
}

function migrationSpec(s) {
  return {...s, operation:'update-plugin', stateRoot:s.state, commit:'a'.repeat(40), remote:'https://example.org/plugin.git',
    pluginPath:'stage/terminal-chat', protectedPaths:[s.registry], rollbackArtifact:{path:path.join(s.state, 'rollback.bin'), sha256:sha('backup')}};
}

function packageAsar(productVersion) {
  const body = Buffer.from(JSON.stringify({version:productVersion}));
  const header = Buffer.from(JSON.stringify({files:{'package.json':{size:body.length, offset:'0'}}}));
  const prefix = Buffer.alloc(16);
  prefix.writeUInt32LE(4, 0);
  prefix.writeUInt32LE(header.length + 8, 4);
  prefix.writeUInt32LE(header.length + 4, 8);
  prefix.writeUInt32LE(header.length, 12);
  return Buffer.concat([prefix, header, body]);
}

for (const [productVersion, code] of [
  ['9.9.9', 'REVIEWED_HOST_UNKNOWN'],
  ['0.17.4', 'REVIEWED_HOST_BUILD_MISMATCH']
]) {
  for (const [phase, mode, exit] of [['preview','legacy',2], ['preview','migration',2], ['rollback','migration',1]]) {
    test('P3 ' + mode + ' ' + phase + ' reports ' + code + ' with current fingerprints and no writes', t => {
      const {root,s} = setup(t);
      const asar = packageAsar(productVersion), exe = 'synthetic-unreviewed-exe';
      fs.mkdirSync(path.join(s.paseoInstallRoot, 'resources'));
      fs.writeFileSync(path.join(s.paseoInstallRoot, 'Paseo.exe'), exe);
      fs.writeFileSync(path.join(s.paseoInstallRoot, 'resources', 'app.asar'), asar);
      const specFile = path.join(root, 'spec.json');
      fs.writeFileSync(specFile, encode(mode === 'legacy' ? s : migrationSpec(s)));
      const tools = copyDeployWithRegistry(path.join(root, 'tool'), fixedRegistryDir);
      const before = tree(root);
      const child = spawnSync(process.execPath, [path.join(tools, 'terminal-chat-deploy.mjs'), phase, '--spec', specFile], {encoding:'utf8', windowsHide:true, timeout:60000});
      assert.ifError(child.error);
      assert.equal(child.status, exit, child.stderr);
      assert.deepEqual(tree(root), before);
      const report = phase === 'rollback' ? JSON.parse(child.stdout.slice(child.stdout.indexOf('\n') + 1)) : JSON.parse(child.stderr.trim().split(/\r?\n/).at(-1));
      assert.equal(phase === 'rollback' ? report.blockers[0].code : report.code, code);
      assert.deepEqual(report.hostFingerprint, {productVersion, paseoExeSha256:sha(exe), appAsarSha256:sha(asar)});
      assert.match(report.next, /先将宿主复制到快照目录.*node deploy\/review-paseo-version\.mjs --install "[^"]+" --out "[^"]+"$/);
    });
  }
}

async function setupMigration(t) {
  const {root,s,options} = setupReviewed(t);
  const spec = migrationSpec(s);
  const runtime = {registry:s.registry, url:'ws://127.0.0.1:29660/ws', hookPort:28468};
  const id = 'terminal-claude-provider';
  const installPath = path.join(s.home, 'plugins', id, 'fixture', 'checkout', ...spec.pluginPath.split('/'));
  const providers = {'terminal-claude':pluginProvider(spec, runtime, installPath)};
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), encode({v:1, bindings:{}}));
  fs.writeFileSync(path.join(s.registry, 'terminal-chat-runtime.json'), encode(runtime));
  fs.writeFileSync(s.config, encode({pluginsEnabled:true, agents:{providers}}));
  fs.writeFileSync(spec.rollbackArtifact.path, 'backup');
  const deps = {
    reviewedHostOptions:{registryDir:options.registryDir},
    resolveReviewedHost: input => resolveReviewedHost(input, {registryDir:options.registryDir}),
    pluginCli:{
      list:() => [{id, path:installPath, enabled:true, installation:{identity:{kind:'git', remote:spec.remote}, currentRevision:'b'.repeat(40)}}],
      configGet: key => ({path:key, set:true, value:providers}),
      daemonStatus:() => ({localDaemon:'running'})
    },
    pluginRevision:() => ({currentRevision:'b'.repeat(40)}),
    classify:() => ({blocking:false, counts:{}}),
    registryGate:() => ({safe:true, active:[]})
  };
  const report = await migrationPreview(spec,deps);
  const lock = path.join(s.evidence, 'migration.lock');
  const journal = path.join(s.evidence, 'migration-transaction.json');
  const replaceHost = () => fs.writeFileSync(path.join(s.paseoInstallRoot, 'Paseo.exe'), 'host-changed-during-plan');
  const replaceUnderLock = () => {
    assert.equal(JSON.parse(fs.readFileSync(lock, 'utf8')).pid, process.pid);
    replaceHost();
  };
  return {root, spec, deps, report, lock, journal, replaceHost, replaceUnderLock};
}

test('P3 migration refuses a step apply when the host changes during its plan', async t => {
  const {spec,deps,report,journal,replaceUnderLock} = await setupMigration(t);
  let effects = 0;
  const stepFactory = name => ({
    name,
    plan() { replaceUnderLock(); return {}; },
    apply() { effects++; return {journal:{}}; },
    verify() { return {ok:true}; }
  });
  await assert.rejects(migrationApply(spec,deps,{reviewHash:report.reviewHash,stepFactory}), {code:'REVIEWED_HOST_CHANGED'});
  assert.equal(effects, 0);
  assert.ok(JSON.parse(fs.readFileSync(journal, 'utf8')).steps.every(row => row.state === 'pending'));
});

test('P3 rollback refuses an action apply when the host changes during its plan', async t => {
  const {spec,deps,report,journal,replaceUnderLock} = await setupMigration(t);
  const steps = report.steps.map((name, index) => ({name, state:index === 0 ? 'verified' : 'pending', plan:index === 0 ? {} : null, journal:null, code:null}));
  fs.writeFileSync(journal, encode({version:1, operation:spec.operation, reviewHash:report.reviewHash, reviewedHost:report.inputs.reviewedHost, status:'interrupted', steps}));
  let effects = 0;
  const actionFactory = id => ({
    id,
    plan() { replaceUnderLock(); return {}; },
    apply() { effects++; return {ok:true}; },
    verify() { return {ok:true}; }
  });
  const reverse = await migrationRollbackPreview(spec,deps,{actionFactory});
  assert.equal(reverse.ok, true, JSON.stringify(reverse.blockers));
  await assert.rejects(migrationRollbackApply(spec,deps,{reviewHash:reverse.reviewHash,actionFactory,stepFactory:()=>{}}), {code:'REVIEWED_HOST_CHANGED'});
  assert.equal(effects, 0);
  const reverseJournal = JSON.parse(fs.readFileSync(path.join(spec.evidence, 'migration-rollback.json'), 'utf8'));
  assert.equal(reverseJournal.status, 'interrupted');
  assert.ok(reverseJournal.actions.every(row => row.state === 'pending'));
});

function evidenceTimes(s) {
  const {mtimeNs, ctimeNs} = fs.statSync(s.evidence, {bigint:true});
  return {mtimeNs,ctimeNs};
}

test('P3 completed migration rollback status leaves the evidence directory untouched', async t => {
  const {root,spec,deps,report,journal,replaceHost} = await setupMigration(t);
  const steps = report.steps.map(name => ({name, state:'verified', plan:null, journal:null, code:null}));
  const host = report.inputs.reviewedHost;
  const forward = encode({version:1, operation:spec.operation, reviewHash:report.reviewHash, reviewedHost:host, status:'applied', steps});
  fs.writeFileSync(journal, forward);
  const reverse = {
    version:1, kind:ROLLBACK_JOURNAL_KIND, operation:spec.operation, status:'rolled-back', actions:[],
    transactionSha256:sha(forward), reviewHash:'c'.repeat(64),
    reviewedHost:{version:host.version, paseoExeSha256:host.paseoExe.sha256, appAsarSha256:host.appAsar.sha256}
  };
  fs.writeFileSync(rollbackJournalFile(spec), encode(reverse));
  const before = tree(root), timestamps = evidenceTimes(spec);
  const status = await migrationRollbackPreview(spec, deps);
  assert.equal(status.alreadyRolledBack, true);
  assert.deepEqual(evidenceTimes(spec), timestamps);
  assert.deepEqual(await migrationRollbackApply(spec,deps,{reviewHash:reverse.reviewHash,stepFactory:()=>{}}), reverse);
  assert.deepEqual(evidenceTimes(spec), timestamps);
  assert.deepEqual(tree(root), before);
  replaceHost();
  const drifted = tree(root);
  assert.equal((await migrationRollbackPreview(spec, deps)).ok, false);
  assert.deepEqual(evidenceTimes(spec), timestamps);
  assert.deepEqual(tree(root), drifted);
});

test('P3 migration resume preserves a stale lock when its recorded host has changed', async t => {
  const {root,spec,deps,report,lock,journal,replaceHost} = await setupMigration(t);
  const steps = report.steps.map(name => ({name, state:'pending', plan:null, journal:null, code:null}));
  fs.writeFileSync(journal, encode({version:1, operation:spec.operation, reviewHash:report.reviewHash, reviewedHost:report.inputs.reviewedHost, status:'interrupted', steps}));
  fs.writeFileSync(lock, encode({pid:process.pid, createdAt:'2026-01-01T00:00:00Z'}));
  replaceHost();
  const before = tree(root);
  await assert.rejects(migrationApply(spec,deps,{reviewHash:report.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), before);
});

test('P3 legacy close-timeout preview reviews identity while holding its maintenance lock', async t => {
  const {root,s,options,entry} = setupReviewed(t);
  const managed = path.join(s.registry, 'managed', 'terminal-test.json');
  const agent = path.join(s.home, '.paseo', 'agents', 'agent-test.json');
  fs.mkdirSync(path.dirname(managed), {recursive:true});
  fs.mkdirSync(path.dirname(agent), {recursive:true});
  fs.writeFileSync(managed, JSON.stringify({state:'close-timeout', acpSessionId:'terminal-test', agentId:'agent-test'}));
  fs.writeFileSync(agent, JSON.stringify({id:'agent-test', archivedAt:'2026-01-01T00:00:00Z'}));
  let lockedReads = 0;
  options.readIdentity = () => {
    if (fs.existsSync(path.join(s.evidence, 'migration.lock'))) lockedReads++;
    return entry.installIdentity;
  };
  const command = `"${process.execPath}" "${path.join(s.install, 'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider = {extends:'acp',command:[process.execPath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  fs.writeFileSync(s.oldRuntime, JSON.stringify({registry:s.registry,url:'ws://127.0.0.1:29660/ws',hookPort:28468,managedEnabled:true,hiddenTerminal:true,claudePath:process.execPath}));
  fs.writeFileSync(s.settings, JSON.stringify({hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(event=>[event,[{hooks:[{type:'command',command,timeout:1}]}]]))}));
  fs.writeFileSync(s.config, JSON.stringify({daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},plugins:{}}));
  fs.writeFileSync(s.legacyManifest, JSON.stringify({v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}}));
  const preflight = {ok:true,specHash:sha(encode(s)),namesHash:sha(encode([])),recordHash:'a'.repeat(64),processes:[]};
  fs.writeFileSync(path.join(s.evidence,'preflight.json'), JSON.stringify(preflight));
  lockedReads = 0;
  const deploymentPreview = await preview(s, options);
  assert.equal(deploymentPreview.dryRun, true);
  assert.ok(lockedReads > 0);
  assert.deepEqual(deploymentPreview.maintenanceIdentity?.host, {version:'0.17.4',exe:entry.installIdentity.paseoExe.sha256,asar:entry.installIdentity.appAsar.sha256});
  const beforeDeployment = tree(root);
  options.readIdentity = () => ({productVersion:'0.18.0',paseoExe:{sha256:'a'.repeat(64)},appAsar:{sha256:'b'.repeat(64)}});
  await assert.rejects(apply(s, {...options,reviewHash:deploymentPreview.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), beforeDeployment);
  const transactionFile = path.join(s.evidence, 'transaction.json');
  const originalTransaction = fs.readFileSync(transactionFile);
  fs.writeFileSync(transactionFile, encode({version:1,phase:'apply',status:'applied',specHash:sha(encode(s)),reviewHash:deploymentPreview.reviewHash,maintenanceIdentity:deploymentPreview.maintenanceIdentity,installed:deploymentPreview.inputs.source,ops:[]}));
  const beforeVerify = tree(root);
  await assert.rejects(verify(s, options), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), beforeVerify);
  fs.writeFileSync(transactionFile, encode({version:1,phase:'apply',status:'interrupted',specHash:sha(encode(s)),reviewHash:deploymentPreview.reviewHash,maintenanceIdentity:deploymentPreview.maintenanceIdentity,transactionId:'test',ops:[],originalInstall:{}}));
  const beforeRollback = tree(root);
  await assert.rejects(rollback(s, options), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), beforeRollback);
  fs.writeFileSync(transactionFile, originalTransaction);
  options.readIdentity = () => {
    if (fs.existsSync(path.join(s.evidence, 'migration.lock'))) lockedReads++;
    return entry.installIdentity;
  };
  fs.unlinkSync(path.join(s.evidence,'preflight.json'));
  fs.unlinkSync(path.join(s.evidence,'preview.json'));
  const result = await resolveCloseTimeout(s, options);
  assert.equal(result.dryRun, true);
  assert.deepEqual(result.maintenanceIdentity?.host, {version:'0.17.4', exe:entry.installIdentity.paseoExe.sha256, asar:entry.installIdentity.appAsar.sha256});
  assert.ok(lockedReads > 0);
  assert.equal(fs.existsSync(path.join(s.evidence, 'migration.lock')), false);
  const before = tree(root);
  options.readIdentity = () => ({productVersion:'0.18.0', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}});
  await assert.rejects(resolveCloseTimeout(s, {...options, apply:true, reviewHash:result.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), before);
  options.readIdentity = () => {
    if (fs.existsSync(path.join(s.evidence, 'migration.lock'))) lockedReads++;
    return entry.installIdentity;
  };
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  const originalManaged = fs.readFileSync(managed);
  const fresh = await resolveCloseTimeout(s, options);
  await resolveCloseTimeout(s, {...options, apply:true, reviewHash:fresh.reviewHash});
  lockedReads = 0;
  const rollbackPreview = await rollbackCloseTimeout(s, options);
  assert.equal(rollbackPreview.dryRun, true);
  assert.ok(lockedReads > 0);
  const afterApply = tree(root);
  options.readIdentity = () => ({productVersion:'0.18.0', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}});
  await assert.rejects(rollbackCloseTimeout(s, {...options, apply:true, reviewHash:rollbackPreview.reviewHash}), {code:'REVIEWED_HOST_CHANGED'});
  assert.deepEqual(tree(root), afterApply);
  options.readIdentity = () => entry.installIdentity;
  await rollbackCloseTimeout(s, {...options, apply:true, reviewHash:rollbackPreview.reviewHash});
  assert.deepEqual(fs.readFileSync(managed), originalManaged);
});

test('P3 legacy deployment verifies and rolls back an isolated transaction with a reviewed host', async t => {
  const {s, options} = setupReviewed(t);
  fs.unlinkSync(path.join(s.evidence, 'transaction.json'));
  fs.writeFileSync(path.join(s.install, 'bridge.mjs'), 'old code\r\n');
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), JSON.stringify({v:1,bindings:{}}));
  const command = `"${process.execPath}" "${path.join(s.install, 'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider = {extends:'acp',command:[process.execPath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  fs.writeFileSync(s.oldRuntime, JSON.stringify({registry:s.registry,url:'ws://127.0.0.1:29660/ws',hookPort:28468,managedEnabled:true,hiddenTerminal:true,claudePath:process.execPath}));
  fs.writeFileSync(s.settings, JSON.stringify({hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(event=>[event,[{hooks:[{type:'command',command,timeout:1}]}]]))}));
  fs.writeFileSync(s.config, JSON.stringify({daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},plugins:{}}));
  fs.writeFileSync(s.legacyManifest, JSON.stringify({v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}}));
  const original = Object.fromEntries([s.settings,s.config,s.oldRuntime,s.legacyManifest].map(file=>[file,fs.readFileSync(file)]));
  const pf = await preflight(s,options);
  assert.equal(pf.ok,true,JSON.stringify(pf.blockers));
  const plan = await preview(s,options);
  const applied = await apply(s,{...options,reviewHash:plan.reviewHash});
  assert.equal(applied.ok,true);
  assert.equal((await verify(s,options)).ok,true);
  const reverse = await rollback(s,options);
  const result = await rollback(s,{...options,apply:true,reviewHash:reverse.reviewHash});
  assert.equal(result.ok,true);
  for(const [file,bytes] of Object.entries(original))assert.deepEqual(fs.readFileSync(file),bytes,file);
});

test('P3 completed legacy rollback status leaves the evidence directory untouched', async t => {
  const s = fixture(t);
  assert.equal((await preflight(s,fixtureOptions)).ok, true);
  const plan = await preview(s,fixtureOptions);
  fs.writeFileSync(path.join(s.evidence,'transaction.json'), encode({
    version:1, phase:'apply', status:'rolledBack', specHash:sha(encode(s)),
    reviewHash:plan.reviewHash, maintenanceIdentity:plan.maintenanceIdentity, transactionId:'completed', ops:[]
  }));
  const before = tree(s.rehearsalRoot), timestamps = evidenceTimes(s);
  assert.deepEqual(await rollback(s,fixtureOptions), {ok:true,alreadyRolledBack:true});
  assert.deepEqual(evidenceTimes(s), timestamps);
  assert.deepEqual(tree(s.rehearsalRoot), before);
});

async function prepareLegacyCodeBatch(t) {
  const s = fixture(t);
  const source = path.join(s.rehearsalRoot, 'candidate');
  fs.cpSync(s.source, source, {recursive:true});
  s.source = source;
  assert.equal((await preflight(s,fixtureOptions)).ok, true);
  return {s, plan:await preview(s,fixtureOptions)};
}

const readLegacyTransaction = s => JSON.parse(fs.readFileSync(path.join(s.evidence, 'transaction.json'), 'utf8'));

for (const [drift, code] of [
  ['host','REVIEWED_HOST_CHANGED'],
  ['pending code file','CANDIDATE_HASH'],
  ['missing pending code file','CANDIDATE_FILES']
]) {
  test('P3 legacy code batch stops before writing a second file when the ' + drift + ' changes', async t => {
    const {s,plan} = await prepareLegacyCodeBatch(t);
    const pending = Object.keys(plan.inputs.source).find(name => name !== 'bridge.mjs');
    let writes = 0;
    const boundaries = {...fixtureOptions.boundaries, afterWrite(op) {
      if (op.label !== 'code' || ++writes !== 1) return;
      if (drift === 'host') fs.writeFileSync(path.join(s.paseoInstallRoot, 'Paseo.exe'), 'changed host');
      else if (drift === 'missing pending code file') fs.unlinkSync(path.join(s.source,pending));
      else fs.writeFileSync(path.join(s.source,pending), 'changed code');
    }};
    await assert.rejects(apply(s,{...fixtureOptions,reviewHash:plan.reviewHash,boundaries}), {code});
    assert.equal(writes, 1);
    assert.equal(fs.existsSync(path.join(s.install,pending)), false);
  });
}

test('P3 legacy apply rechecks the full candidate after the code batch before publishing runtime or settings', async t => {
  const {s,plan} = await prepareLegacyCodeBatch(t);
  let writes = 0;
  const boundaries = {...fixtureOptions.boundaries, afterWrite(op) {
    if (op.label !== 'code' || ++writes !== 1) return;
    const written = path.relative(s.install, op.file);
    fs.appendFileSync(path.join(s.source, written), '\nchanged after write');
  }};
  await assert.rejects(apply(s,{...fixtureOptions,reviewHash:plan.reviewHash,boundaries}), {code:'CANDIDATE_HASH'});
  const tx = readLegacyTransaction(s);
  assert.equal(writes, Object.keys(plan.inputs.source).length);
  assert.equal(tx.status, 'interrupted');
  assert.deepEqual(tx.ops.filter(op => op.label !== 'code').map(op => op.label), ['suspend-hooks']);
});

test('P3 legacy rollback rechecks the full candidate after restoring code before finalizing settings', async t => {
  const {s,plan} = await prepareLegacyCodeBatch(t);
  const written = [];
  const boundaries = {...fixtureOptions.boundaries, afterWrite(op) {
    if (op.label === 'code') written.push(op.file);
  }};
  assert.equal((await apply(s,{...fixtureOptions,reviewHash:plan.reviewHash,boundaries})).ok, true);
  const reverse = await rollback(s,fixtureOptions);
  assert.equal(reverse.dryRun, true);
  const firstToUndo = written.at(-1);
  assert.ok(fs.existsSync(firstToUndo));
  let driftedAfter;
  const readIdentity = root => {
    if (driftedAfter === undefined && !fs.existsSync(firstToUndo)) {
      driftedAfter = readLegacyTransaction(s).ops.filter(op => op.label === 'code' && op.status === 'undone').length;
      fs.appendFileSync(path.join(s.source, 'bridge.mjs'), '\nchanged after undo');
    }
    return readInstallIdentity(root);
  };
  await assert.rejects(rollback(s,{...fixtureOptions,readIdentity,apply:true,reviewHash:reverse.reviewHash}), {code:'CANDIDATE_HASH'});
  const tx = readLegacyTransaction(s);
  assert.equal(driftedAfter, 1);
  assert.equal(tx.ops.filter(op => op.label === 'code' && op.status === 'undone').length, written.length);
  assert.equal(tx.rollbackFinalSettings, undefined);
  assert.notEqual(tx.status, 'rolledBack');
});
