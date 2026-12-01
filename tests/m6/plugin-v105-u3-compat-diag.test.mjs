import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire, registerHooks, syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const dependencies = new Map(['zod', '@getpaseo/plugin'].map(name => [name, pathToFileURL(require.resolve(name)).href]));
registerHooks({resolve(name, context, next) {
  if (name === '../shared/settings-contract') return next(name + '.ts', context);
  return dependencies.has(name) ? {url: dependencies.get(name), shortCircuit: true} : next(name, context);
}});
const load = file => import(new URL(`../../stage/terminal-chat/${file}`, import.meta.url));

test('four read-only RPC contracts preserve the frozen names and reject extra input', async () => {
  const api = await load('shared/admin-experience-contract.ts');
  const rpcs = [api.compatibilityRpc, api.diagnosticSummaryRpc, api.rollbackPreviewRpc, api.cleanupBackupPreviewRpc];
  assert.deepEqual(rpcs.map(rpc => rpc.name), [
    'compatibility.v1', 'diagnostics.summary.v1', 'versions.rollback-preview.v1', 'cleanup.backup-preview.v1',
  ]);
  for (const rpc of rpcs) {
    assert.equal(rpc.input.safeParse({extra: true}).success, false);
    assert.equal(rpc.output.safeParse({ok: false, error: {code: 'TYPE', message: 'Invalid input'}}).success, true);
    assert.equal(rpc.output.safeParse({ok: false, error: {code: 'TYPE', message: 'private'}}).success, false);
  }
  for (const id of ['../outside', 'x/y', 'x\\y', 'x\n', 'x'.repeat(129)]) {
    assert.equal(api.cleanupBackupPreviewRpc.input.safeParse({id}).success, false);
  }
  const candidate = {schemaVersion: 1, checkedAt: 1, currentCommit: 'a'.repeat(40), targetCommit: 'b'.repeat(40),
    state: 'candidate', source: 'hot_history', code: null};
  assert.equal(api.RollbackPreview.safeParse(candidate).success, true);
  for (const overrides of [{source: 'offline_transaction'}, {currentCommit: null}, {targetCommit: null}, {targetCommit: candidate.currentCommit}]) {
    assert.equal(api.RollbackPreview.safeParse({...candidate, ...overrides}).success, false);
  }
});

const commit = 'a'.repeat(40), previousCommit = 'b'.repeat(40);
const sha = value => createHash('sha256').update(value).digest('hex');
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}'
  : JSON.stringify(value);

function spyChildren(t) {
  const attempts = [];
  const methods = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'];
  const saved = new Map(methods.map(key => [key, childProcess[key]]));
  for (const key of methods) childProcess[key] = command => { attempts.push([key, command]); throw Error('spawn spy'); };
  syncBuiltinESMExports();
  t.after(() => {
    for (const [key, original] of saved) childProcess[key] = original;
    syncBuiltinESMExports();
  });
  return attempts;
}

async function fixture(t, versionReader, hostSettings) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'u3-experience-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const registry = path.join(root, 'registry'), state = path.join(root, 'state'), pluginRoot = path.join(root, 'plugin');
  const install = path.join(root, 'paseo'), claudeDir = path.join(root, 'claude');
  for (const dir of [registry, state, pluginRoot, install, claudeDir]) fs.mkdirSync(dir);
  const runtimeFile = path.join(registry, 'runtime.json'), claudeExe = path.join(claudeDir, 'claude.exe');
  const configure = (claudePath = claudeExe) => write(runtimeFile, {claudePath, claudeMinVersion: '2.0.0', paseoInstallRoot: install});
  configure();
  write(path.join(pluginRoot, 'package.json'), {name: 'terminal-claude-paseo-plugin', version: '1.0.5'});
  const trusted = {pluginRoot, pluginCommit: commit, registry, runtimeFile, protectedRoots: [path.join(root, 'private'), registry, state]};
  let at = Date.now();
  const {createExperienceEvidence, registerAdminExperience} = await load('server/admin-experience.ts');
  const evidence = createExperienceEvidence(() => at);
  const remember = home => evidence.rememberRuntime(trusted, home);
  remember();
  const handlers = new Map();
  const host = {handle(rpc, run) { handlers.set(rpc.name, {rpc, run}); }};
  const settingsSource = hostSettings ? {hostSettings, compareWithRuntime: (await load('server/host-settings.ts')).compareWithRuntime} : undefined;
  registerAdminExperience(host, evidence, versionReader, settingsSource);
  const call = async (name, input = {}, context = {}) => {
    const {rpc, run} = handlers.get(name);
    const result = await run(input, context);
    return rpc.output.parse(result);
  };
  const data = async (...args) => {
    const result = await call(...args);
    assert.equal(result.ok, true);
    return result.data;
  };
  return {root, state, registry, pluginRoot, trusted, install, claudeDir, claudeExe, configure, remember,
    evidence, host, call, data, now: () => at, tick: ms => { at += ms; }};
}

const compat = 'compatibility.v1';
const summary = 'diagnostics.summary.v1';
const rollback = 'versions.rollback-preview.v1';
const backup = 'cleanup.backup-preview.v1';
const noSample = {state: 'unverified', source: 'none', checkedAt: null, code: null};

test('publishing the managed pointer and unrelated portable settings saves preserve all four RPCs', async t => {
  const attempts = spyChildren(t);
  let probes = 0;
  const f = await fixture(t, async () => {
    probes++;
    return {installedVersion: '0.18.2', claude: {version: '2.17.4', usable: true}};
  });
  const home = path.join(f.root, 'home'), config = path.join(home, 'config.json');
  const descriptor = path.join(home, 'plugin-data', 'terminal-claude-provider', 'trusted-roots.json');
  fs.mkdirSync(path.dirname(descriptor), {recursive: true});
  write(descriptor, {kind: 'terminal-chat-protected-roots', v: 2, runtimeFile: f.trusted.runtimeFile});
  const plugins = {'terminal-claude-provider': {path: f.pluginRoot}};
  write(config, {plugins});
  write(path.join(f.state, 'hot-update-history.json'), [{action: 'update', fromCommit: previousCommit,
    toCommit: commit, at: new Date().toISOString()}]);
  const id = 'u3-publish', run = path.join(f.state, 'cleanup', 'runs', id), backupDir = path.join(run, 'backup');
  fs.mkdirSync(backupDir, {recursive: true});
  const action = {class: 'CLEAR_RECEIPT_RESIDUE', root: 'registry', path: 'launch/receipt.json', id: 'receipt',
    action: 'remove-clear-receipt', beforeSha256: 'c'.repeat(64), afterSha256: null, summary: {}};
  const plan = {version: 1, actions: [action], untouched: []};
  const reviewHash = sha(canonical(plan));
  write(path.join(backupDir, 'preview.json'), {...plan, reviewHash});
  write(path.join(run, 'journal.json'), {version: 1, reviewHash, status: 'done', entries: [{path: action.path, action: action.action,
    beforeSha256: action.beforeSha256, afterSha256: action.afterSha256, state: 'applied'}]});

  const {commitCurrentPlugin} = await load('server/plugin-shims.mjs');
  f.remember(home);
  const startup = f.evidence.peek();
  assert.ok(startup);
  await commitCurrentPlugin(f.state, f.pluginRoot, commit);
  f.evidence.currentPluginPublished(startup);
  const healthy = async () => {
    assert.equal((await f.data(compat)).paseo.installedVersion, '0.18.2');
    assert.equal((await f.data(summary)).plugin.commit, commit);
    assert.equal((await f.data(rollback)).state, 'candidate');
    assert.equal((await f.data(backup, {id})).status, 'metadata_verified');
  };
  await healthy();
  const published = f.evidence.peek();
  await commitCurrentPlugin(f.state, f.pluginRoot, commit);
  assert.equal(f.evidence.current(), published);
  const next = `${config}.tmp`;
  write(next, {plugins: {'terminal-claude-provider': {...plugins['terminal-claude-provider'], settings: {idleCloseTerminal: true}}}, theme: 'light'});
  fs.renameSync(next, config);
  await healthy();
  assert.equal(probes, 1);

  write(config, {plugins: {'terminal-claude-provider': {path: path.join(f.root, 'another-plugin')}}});
  assert.equal((await f.data(compat)).paseo.installedVersion, null);
  assert.equal((await f.data(summary)).plugin.commit, null);
  assert.equal((await f.data(rollback)).state, 'unknown');
  assert.equal((await f.data(backup, {id})).status, 'unavailable');

  write(descriptor, {kind: 'terminal-chat-protected-roots', v: 1, pluginRoot: f.pluginRoot});
  f.remember(home);
  fs.writeFileSync(config, 'invalid and irrelevant config');
  await healthy();
  const pointer = path.join(f.state, 'current-plugin.json'), target = path.join(f.state, 'pointer-copy.json');
  fs.renameSync(pointer, target);
  fs.linkSync(target, pointer);
  assert.equal((await f.data(compat)).paseo.installedVersion, null);
  assert.deepEqual(attempts, []);
});

test('portable trust with a stamped instance does not use the host config file', async t => {
  const f = await fixture(t);
  const moduleUrl = new URL('../../stage/terminal-chat/server/admin-experience.ts?stamped-fixture', import.meta.url);
  const hooks = registerHooks({resolve(name, context, next) {
    if (name === './build-instance.ts' && context.parentURL === moduleUrl.href) {
      return {url: 'data:text/javascript,export%20const%20INSTANCE_NONCE%3D%22u3-fixture-stamp%22', shortCircuit: true};
    }
    return next(name, context);
  }});
  t.after(() => hooks.deregister());
  const {createExperienceEvidence} = await import(moduleUrl);
  const home = path.join(f.root, 'home'), config = path.join(home, 'config.json');
  const descriptor = path.join(home, 'plugin-data', 'terminal-claude-provider', 'trusted-roots.json');
  fs.mkdirSync(path.dirname(descriptor), {recursive: true});
  write(descriptor, {kind: 'terminal-chat-protected-roots', v: 2, runtimeFile: f.trusted.runtimeFile});
  const evidence = createExperienceEvidence();
  evidence.rememberRuntime(f.trusted, home);
  const snapshot = evidence.current();
  assert.ok(snapshot);
  fs.writeFileSync(config, 'a malformed irrelevant config');
  assert.equal(evidence.current(), snapshot);
  assert.equal(await evidence.verify(snapshot, new AbortController().signal), true);
});

test('compatibility keeps running and installed versions distinct and invalidates stale, disconnected and replaced evidence', async t => {
  let probes = 0;
  const f = await fixture(t, async () => {
    probes++;
    return {installedVersion: '0.18.2', claude: {version: '2.1.3.0', usable: true}};
  });
  const first = Symbol(), second = Symbol();
  const qualify = (source, fields = {}) => f.evidence.qualification(f.evidence.current(), source, {
    hostRejection: '', version: '0.19.0', qualifiedAt: f.now(), ...fields,
  });
  qualify(first);
  const legacy = await f.data(compat);
  assert.deepEqual(legacy.paseo, {runningVersion: '0.19.0', installedVersion: '0.18.2', displayTested: false,
    deployment: 'unverified', deploymentCode: null});
  assert.deepEqual(legacy.checks.admin_rpc, {state: 'pass', source: 'rpc', checkedAt: f.now(), code: null});
  assert.deepEqual(legacy.checks.runtime_host, noSample);
  assert.equal(legacy.checks.claude_version.state, 'pass');
  for (const key of ['sessions_read', 'models', 'terminal_session', 'message_delivery']) assert.deepEqual(legacy.checks[key], noSample);

  f.tick(1);
  qualify(first, {decision: 'AVAILABLE'});
  assert.equal((await f.data(compat)).checks.runtime_host.state, 'pass');
  f.tick(1);
  qualify(second, {decision: 'WRONG_IDENTITY', hostRejection: 'fixed rejection'});
  qualify(second, {decision: 'AVAILABLE', qualifiedAt: f.now() - 1});
  assert.equal((await f.data(compat)).checks.runtime_host.code, 'WRONG_IDENTITY');
  f.evidence.qualification(f.evidence.current(), second, null);
  assert.equal((await f.data(compat)).checks.runtime_host.state, 'pass');
  assert.equal(probes, 1);
  f.tick(300_001);
  assert.deepEqual((await f.data(compat)).checks.runtime_host, {...noSample, code: 'SAMPLE_EXPIRED'});
  const expired = await f.data(summary);
  assert.equal(expired.checks.runtime_host.code, 'SAMPLE_EXPIRED');
  assert.ok(expired.recentCodes.includes('SAMPLE_EXPIRED'));
  assert.equal(probes, 2);

  qualify(first, {decision: 'AVAILABLE'});
  f.evidence.qualification(f.evidence.current(), first, null);
  assert.deepEqual((await f.data(compat)).checks.runtime_host, noSample);
  qualify(first, {decision: 'AVAILABLE'});
  write(path.join(f.state, 'current-plugin.json'), {v: 1, commit: previousCommit, pluginRoot: f.pluginRoot});
  const changed = await f.data(compat);
  assert.deepEqual(changed.checks.runtime_host, noSample);
  assert.equal(changed.paseo.runningVersion, null);
  assert.equal(changed.paseo.installedVersion, null);
});

test('compatibility coalesces refreshes and returns within three seconds for a stalled version check', async t => {
  let probes = 0, signal;
  const deferred = Promise.withResolvers();
  const f = await fixture(t, (_trusted, abort) => { probes++; signal = abort; return deferred.promise; });
  const start = performance.now();
  const results = await Promise.all([f.data(compat, {refresh: true}), f.data(compat), f.data(compat, {refresh: true})]);
  const elapsed = performance.now() - start;
  assert.ok(elapsed <= 3000, `compatibility took ${elapsed.toFixed(1)}ms`);
  t.diagnostic(`stalled version probe returned in ${elapsed.toFixed(1)} ms with ${probes} sample for 3 callers`);
  assert.equal(probes, 1);
  assert.equal(signal.aborted, true);
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[1], results[2]);
  assert.deepEqual(results[0].checks.claude_version, {state: 'unverified', source: 'pe', checkedAt: f.now(), code: 'CHECK_TIMEOUT'});
  deferred.resolve({installedVersion: '0.18.2', claude: {version: '2.1.3', usable: true}});
  assert.deepEqual((await f.data(compat)).checks.claude_version, results[0].checks.claude_version);
});

test('an explicit refresh bypasses a concurrent cache-only compatibility check', async t => {
  let probes = 0;
  const f = await fixture(t, async () => ({installedVersion: `0.18.${++probes}`, claude: {version: null, usable: null}}));
  assert.equal((await f.data(compat)).paseo.installedVersion, '0.18.1');
  const [, forced, joined] = await Promise.all([f.data(compat), f.data(compat, {refresh: true}), f.data(compat, {refresh: true})]);
  assert.equal(probes, 2);
  assert.equal(forced.paseo.installedVersion, '0.18.2');
  assert.deepEqual(forced, joined);
});

test('untimed bridge rejection is observable and an explicit decision preserves the legacy overview packet', async t => {
  const f = await fixture(t);
  const bridge = Symbol();
  const observe = message => f.evidence.qualification(f.evidence.current(), bridge, message);
  observe({hostRejection: '无法连接宿主或读取宿主状态。', version: null, qualifiedAt: null});
  assert.deepEqual((await f.data(compat)).checks.runtime_host,
    {state: 'blocked', source: 'qualification', checkedAt: f.now(), code: 'host_unreachable'});
  observe({hostRejection: '', version: '0.19.0', qualifiedAt: null, decision: 'AVAILABLE'});
  assert.equal((await f.data(compat)).checks.runtime_host.code, 'host_unreachable');
  const {legacyQualificationReply} = await load('server/admin-experience.ts');
  const {overviewSchema} = await load('shared/admin-contract.ts');
  const message = {hostRejection: '', version: '0.19.0', qualifiedAt: f.now(), decision: 'AVAILABLE'};
  const legacy = overviewSchema.hostQualificationReply.parse(legacyQualificationReply(message));
  assert.deepEqual(legacy, {hostRejection: '', version: '0.19.0', qualifiedAt: f.now()});
  observe(message);
  assert.equal((await f.data(compat)).checks.runtime_host.state, 'pass');
});

test('summary reads only projected settings and bounds an unavailable host read', async t => {
  const attempts = spyChildren(t);
  let reply;
  const protectedValue = 'C:\\private-u3\\secret-cli.exe';
  const revision = 'secret-settings-revision';
  const hostSettings = {settings: {read: () => Promise.resolve(reply)}};
  const f = await fixture(t, undefined, hostSettings);
  reply = {status: 'ready', values: {idleCloseTerminal: true, hookPort: null}, revision};
  assert.deepEqual((await f.data(summary)).settings, {state: 'applied', idleCloseTerminal: true, changedFields: []});
  reply = {status: 'ready', values: {claudePath: protectedValue, idleCloseTerminal: false, hookPort: 49123}, revision};
  const pending = await f.data(summary);
  assert.deepEqual(pending.settings, {state: 'unapplied', idleCloseTerminal: false, changedFields: ['claudePath', 'hookPort']});
  for (const secret of [revision, 'private-u3', 'secret-cli.exe', '49123']) assert.equal(JSON.stringify(pending).includes(secret), false);
  reply = {status: 'ready', values: {idleCloseTerminal: 'true'}, revision};
  const unknown = {state: 'unknown', idleCloseTerminal: null, changedFields: []};
  assert.deepEqual((await f.data(summary)).settings, unknown);
  reply = new Promise(() => {});
  const before = performance.now();
  assert.deepEqual((await f.data(summary)).settings, unknown);
  const duration = performance.now() - before;
  assert.ok(duration <= 500, `summary settings timeout took ${duration.toFixed(1)}ms`);
  assert.deepEqual(attempts, []);
  t.diagnostic(`blocked settings read returned in ${duration.toFixed(1)} ms`);
});

test('cleanup apply with invalid input preserves the observed preview and outcome', async t => {
  const f = await fixture(t);
  const {cleanupPreviewRpc, cleanupApplyRpc, cleanupSchemas} = await load('shared/cleanup-contract.ts');
  const {registerAction} = await load('server/diagnostic-outlet.ts');
  const observer = f.evidence.cleanupObserver(f.host);
  const reviewHash = 'c'.repeat(64);
  observer.handle(cleanupPreviewRpc, async () => ({checkedAt: f.now(), reviewHash, cleanableCount: 4, serviceRunning: false,
    groups: [], blocked: [], history: [{id: 'previous', backupPath: f.state, completedAt: f.now(), cleanedCount: 3, status: 'done'}]}));
  let applies = 0;
  registerAction(observer, cleanupApplyRpc, cleanupSchemas.apply, () => {
    applies++;
    return {ok: false, code: 'STALE_PREVIEW'};
  });
  await f.call('cleanup.preview');
  assert.deepEqual(await f.call('cleanup.apply', {reviewHash, selectedKeys: []}), {code: 'PROBE_FAILED', message: 'Probe failed'});
  const rejected = await f.data(summary);
  assert.equal(applies, 0);
  assert.equal(rejected.counts.cleanupCleanable, 4);
  assert.equal(rejected.recovery.lastCleanup, 'done');
  assert.deepEqual(await f.call('cleanup.apply', {reviewHash, selectedKeys: ['entry']}), {ok: false, code: 'STALE_PREVIEW'});
  assert.equal(applies, 1);
  assert.equal((await f.data(summary)).counts.cleanupCleanable, null);
});

test('sessions evidence comes only from a matched successful read along the existing sessions.list route', async t => {
  const f = await fixture(t, async () => ({installedVersion: null, claude: {version: null, usable: null}}));
  const {registerSessionsReadModel} = await load('server/sessions-read-model.ts');
  registerSessionsReadModel(f.host, () => f.trusted, f.evidence.observeSessions);
  const sid = 'terminal-fixture', agentId = 'fixture-agent';
  let reads = 0, agent = null, fail = false;
  const context = {paseo: {agents: {ref(id) {
    assert.equal(id, agentId);
    return {async refresh() { reads++; if (fail) throw Error('private stack'); return {agent}; }};
  }}}};
  await f.call('sessions.list', {}, context);
  assert.equal(reads, 0);
  assert.deepEqual((await f.data(compat)).checks.sessions_read, noSample);
  const directory = path.join(f.registry, 'managed');
  fs.mkdirSync(directory);
  write(path.join(directory, sid + '.json'), {v: 1, acpSessionId: sid, agentId, state: 'start-failed'});
  agent = {id: agentId, provider: 'another-provider', persistence: {sessionId: sid}};
  assert.deepEqual((await f.call('sessions.list', {}, context)).items, []);
  assert.deepEqual((await f.data(compat)).checks.sessions_read, noSample);
  agent.provider = 'terminal-claude';
  assert.equal((await f.call('sessions.list', {}, context)).items.length, 1);
  assert.equal((await f.data(compat)).checks.sessions_read.state, 'pass');
  f.tick(1);
  fail = true;
  assert.deepEqual((await f.call('sessions.list', {}, context)).items, []);
  assert.equal((await f.data(compat)).checks.sessions_read.code, 'SESSIONS_UNAVAILABLE');
  assert.equal(reads, 3);
});

test('summary projects only safe scalars, rejects extra and oversized data, and never invokes a probe', async t => {
  const secrets = ['-----BEGIN PRIVATE KEY-----', 'Bearer u3-private', 'sk-ant-test-u3', 'C:\\private\\user.txt',
    '这是一段私密对话正文', '这是会话标题', 'https://secret.example/path', '0.19.0-secret+token'];
  let probes = 0;
  const f = await fixture(t, async () => {
    probes++;
    return {installedVersion: '0.19.0-secret+token', pluginVersion: '1.0.5+token',
      claude: {version: '2.14.0-rc.1+private', usable: true, token: secrets[2]}, secrets};
  });
  const empty = await f.data(summary);
  assert.equal(probes, 0);
  assert.deepEqual(empty.counts, {sessionsRunning: null, cleanupCleanable: null, cleanupBlocked: null});
  assert.deepEqual(empty.checks.admin_rpc, noSample);
  const {cleanupPreviewRpc} = await load('shared/cleanup-contract.ts');
  let previewCalls = 0;
  f.evidence.cleanupObserver(f.host).handle(cleanupPreviewRpc, async () => {
    previewCalls++;
    return {checkedAt: f.now(), reviewHash: 'c'.repeat(64), cleanableCount: 0, serviceRunning: true, groups: [],
      blocked: [{key: secrets[1], reason: 'SESSION_RUNNING', sessionTitle: secrets[5], canOpenSessions: true, count: 3}],
      history: [{id: 'private-run-id', backupPath: secrets[3], completedAt: f.now(), cleanedCount: 8, status: 'partial'}]};
  });
  await f.call('cleanup.preview');
  f.evidence.observeOverview({checkedAt: f.now(), plugin: {commit, raw: secrets[0]}, paseo: {version: secrets[7]},
    claude: {version: '2.14.0', usable: true, path: secrets[3]}, service: {running: true, pid: 22222},
    sessions: {running: 2, title: secrets[5], content: secrets[4]}, reasons: ['SERVICE_DOWN', secrets[2]], revision: 'private-revision'});
  f.tick(1);
  f.evidence.qualification(f.evidence.current(), Symbol(), {qualifiedAt: f.now(), hostRejection: secrets[1], version: secrets[7]});
  await f.data(compat);
  const safe = await f.data(summary), text = JSON.stringify(safe);
  assert.equal(probes, 1);
  assert.equal(previewCalls, 1);
  assert.equal(safe.plugin.version, '1.0.5');
  assert.equal(safe.plugin.commit, commit);
  assert.equal(safe.paseo.installedVersion, '0.19.0');
  assert.equal(safe.paseo.runningVersion, '0.19.0');
  assert.equal(safe.claude.version, '2.14.0');
  assert.deepEqual(safe.counts, {sessionsRunning: 2, cleanupCleanable: 0, cleanupBlocked: 3});
  assert.equal(safe.recovery.lastCleanup, 'partial');
  assert.deepEqual(safe.recentCodes, ['OTHER', 'SESSION_RUNNING', 'SERVICE_DOWN']);
  assert.ok(Buffer.byteLength(text) <= 8192);
  const forbiddenNames = ['sessionTitle', 'reviewHash', 'backupPath', '"pid":', '"id":', 'revision', 'token', 'private-run-id'];
  for (const secret of [...secrets, ...forbiddenNames]) assert.equal(text.includes(secret), false, secret);
  t.diagnostic(`summary ${Buffer.byteLength(text)} bytes with 0 matches across ${secrets.length + forbiddenNames.length} markers`);
  const {DiagnosticSummary, normalizeVersion} = await load('shared/admin-experience-contract.ts');
  assert.equal(normalizeVersion('00000.019.0-secret+token'), '0.19.0');
  for (const bad of ['0.19', '0.19.0.0.0', '0.19.65536', '0.19.0-..', '0.19.0-01', '0.19.0\n', '0.19.0-秘密']) {
    assert.equal(normalizeVersion(bad), null, bad);
  }
  assert.equal(DiagnosticSummary.safeParse({...safe, claude: {...safe.claude, apiKey: secrets[2]}}).success, false);
  assert.equal(DiagnosticSummary.safeParse({...safe, recentCodes: [secrets[2]]}).success, false);
  const oversized = {...safe, plugin: {...safe.plugin, version: '1'.repeat(9000)}};
  assert.ok(Buffer.byteLength(JSON.stringify(oversized)) > 8192);
  assert.equal(DiagnosticSummary.safeParse(oversized).success, false);
  assert.deepEqual(await f.call(summary, {data: oversized}), {ok: false, error: {code: 'TYPE', message: 'Invalid input'}});
});

function peFixture(productVersion, {malformed = false} = {}) {
  const align = value => Buffer.concat([value, Buffer.alloc((4 - value.length % 4) % 4)]);
  const node = (name, body, children = [], string = false) => {
    let result = Buffer.concat([align(Buffer.concat([Buffer.alloc(6), Buffer.from(name + '\0', 'utf16le')])), body]);
    for (const child of children) result = Buffer.concat([align(result), child]);
    result.writeUInt16LE(result.length, 0);
    result.writeUInt16LE(string ? body.length / 2 : body.length, 2);
    result.writeUInt16LE(Number(string), 4);
    return result;
  };
  const string = (name, value) => node(name, Buffer.from(value + '\0', 'utf16le'), [], true);
  const table = node('040904b0', Buffer.alloc(0), [string('FileVersion', '2.17.3.0'), string('ProductVersion', productVersion)]);
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(malformed ? 0 : 0xFEEF04BD, 0);
  fixed.writeUInt32LE((2 << 16) + 17, 8);
  fixed.writeUInt32LE(3 << 16, 12);
  const version = node('VS_VERSION_INFO', fixed, [node('StringFileInfo', Buffer.alloc(0), [table])]);
  const resource = Buffer.alloc(0x58);
  for (const [dir, name, target] of [[0, 16, 0x80000018], [24, 1, 0x80000030], [48, 0x409, 0x48]]) {
    resource.writeUInt16LE(1, dir + 14);
    resource.writeUInt32LE(name, dir + 16);
    resource.writeUInt32LE(target, dir + 20);
  }
  resource.writeUInt32LE(0x1058, 0x48);
  resource.writeUInt32LE(version.length, 0x4c);
  const section = Buffer.concat([resource, version]);
  const header = Buffer.alloc(4096), pe = 128, optional = pe + 24, sectionTable = optional + 240;
  header.write('MZ');
  header.writeUInt32LE(pe, 0x3c);
  header.write('PE\0\0', pe);
  header.writeUInt16LE(1, pe + 6);
  header.writeUInt16LE(240, pe + 20);
  header.writeUInt16LE(0x20b, optional);
  header.writeUInt32LE(16, optional + 108);
  header.writeUInt32LE(0x1000, optional + 128);
  header.writeUInt32LE(section.length, optional + 132);
  header.write('.rsrc', sectionTable);
  header.writeUInt32LE(section.length, sectionTable + 8);
  header.writeUInt32LE(0x1000, sectionTable + 12);
  header.writeUInt32LE(section.length, sectionTable + 16);
  header.writeUInt32LE(4096, sectionTable + 20);
  return Buffer.concat([header, section]);
}

test('cold and warm management and compatibility reads use zero child processes for both PE and package evidence', async t => {
  const attempts = spyChildren(t);
  const f = await fixture(t);
  const {registerAdminReadings, candidateVersion} = await load('server/admin-readings.mjs');
  registerAdminReadings(f.host, () => f.trusted, {status: async () => ({available: true})});
  const {readClaudeFileVersion} = await load('server/claude-version.mjs');
  const paseoExe = path.join(f.install, 'Paseo.exe');
  const check = async (version, installed, refresh = true) => {
    const overview = await f.call('overview');
    assert.equal(overview.claude.version, version);
    assert.equal(overview.paseo.version, installed);
    const reading = await f.data(compat, {refresh});
    assert.equal(reading.paseo.installedVersion, installed);
    assert.equal(reading.checks.claude_version.state, version ? 'pass' : 'unverified');
    assert.equal((await f.data(summary)).claude.version, version);
  };
  fs.writeFileSync(f.claudeExe, peFixture('2.17.3.0'));
  fs.writeFileSync(paseoExe, peFixture('0.18.2.0'));
  await check('2.17.3.0', '0.18.2');
  await check('2.17.3.0', '0.18.2', false);

  fs.writeFileSync(f.claudeExe, peFixture('2.17.3.0', {malformed: true}));
  fs.writeFileSync(paseoExe, Buffer.alloc(4096));
  await check(null, null);
  await check(null, null, false);
  fs.rmSync(f.claudeExe);
  fs.rmSync(paseoExe);
  await check(null, null);

  const command = path.join(f.claudeDir, 'claude.cmd');
  fs.writeFileSync(command, '@echo off');
  const manifest = path.join(f.claudeDir, 'package.json');
  write(manifest, {name: '@anthropic-ai/claude-code', version: '2.17.4'});
  f.configure(command);
  f.remember();
  assert.deepEqual(candidateVersion(command, [f.claudeDir], []), {version: '2.17.4', reason: null});
  await check('2.17.4', null);
  await check('2.17.4', null, false);
  write(manifest, {name: '@anthropic-ai/claude-code', version: '2.17.5'});
  await check('2.17.5', null);
  write(manifest, {name: '@anthropic-ai/claude-code', version: '1.2.3'});
  const old = await f.data(compat, {refresh: true});
  assert.deepEqual(old.checks.claude_version, {state: 'blocked', source: 'settings', checkedAt: f.now(), code: 'CLAUDE_UNUSABLE'});
  assert.deepEqual((await f.data(summary)).claude, {version: '1.2.3', usable: false});
  assert.deepEqual(attempts, []);
  t.diagnostic('management and compatibility child process attempts: 0');

  fs.writeFileSync(f.claudeExe, peFixture('2.17.3.0', {malformed: true}));
  assert.equal(readClaudeFileVersion(f.claudeExe), null);
  assert.equal(attempts.length, 1);
  assert.equal(path.basename(attempts[0][1]).toLowerCase(), 'powershell.exe');
});

test('rollback preview distinguishes all five states and rejects inconsistent history and unfinished transactions', async t => {
  const f = await fixture(t);
  const history = path.join(f.state, 'hot-update-history.json');
  const pointer = path.join(f.state, 'current-plugin.json');
  const row = (action, fromCommit, toCommit) => ({action, fromCommit, toCommit, at: new Date().toISOString(), ref: 'PRIVATE_REF'});
  const read = async (state, source, code, targetCommit = null) => {
    const result = await f.data(rollback);
    assert.deepEqual(result, {schemaVersion: 1, checkedAt: f.now(), currentCommit: commit, targetCommit, state, source, code});
  };
  await read('unknown', 'none', 'HISTORY_UNAVAILABLE');
  write(history, []);
  await read('unavailable', 'hot_history', 'ROLLBACK_UNAVAILABLE');
  write(pointer, {v: 1, pluginRoot: f.pluginRoot, commit});
  f.remember();
  write(history, [row('update', previousCommit, commit)]);
  await read('candidate', 'hot_history', null, previousCommit);
  write(history, [row('update', commit, previousCommit), row('rollback', previousCommit, commit)]);
  await read('already_target', 'hot_history', 'CURRENT_ALREADY_TARGET', commit);
  write(history, [row('update', commit, previousCommit)]);
  await read('unknown', 'hot_history', 'HISTORY_TARGET_MISMATCH');
  write(history, [row('update', commit, previousCommit), row('rollback', 'c'.repeat(40), commit)]);
  await read('unknown', 'hot_history', 'HISTORY_TARGET_MISMATCH');
  fs.writeFileSync(history, '{broken json}');
  await read('unknown', 'none', 'HISTORY_UNAVAILABLE');
  write(history, []);
  fs.writeFileSync(path.join(f.state, 'hot-update.lock'), '{}');
  await read('unknown', 'hot_history', 'HOT_UPDATE_LOCKED');
  fs.rmSync(path.join(f.state, 'hot-update.lock'));
  const evidence = path.join(f.root, 'offline');
  fs.mkdirSync(evidence);
  const permit = path.join(f.state, 'terminal-chat-activation.json'), transaction = path.join(evidence, 'migration-transaction.json');
  const marker = path.join(f.state, 'terminal-chat-maintenance.json');
  const reviewHash = 'c'.repeat(64);
  write(marker, {v: 1, kind: 'terminal-chat-maintenance', operation: 'update-plugin', evidence, registry: f.registry});
  write(permit, {v: 1, kind: 'terminal-chat-activation', operation: 'update-plugin', evidence,
    registry: f.registry, installPath: f.pluginRoot, commit, reviewHash, markerSha256: sha(fs.readFileSync(marker))});
  const names = ['export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited', 'snapshot-and-mark-maintenance',
    'start-management-daemon', 'update-git-plugin', 'verify-revision', 'import-settings', 'publish-projections',
    'stop-management-daemon', 'commit-activation'];
  const tx = {version: 1, operation: 'update-plugin', reviewHash, status: 'running',
    steps: names.map(name => ({name, state: 'verified', journal: name === 'commit-activation' ? {permitSha256: sha(fs.readFileSync(permit))} : {}}))};
  write(transaction, tx);
  await read('unknown', 'offline_transaction', 'HISTORY_UNAVAILABLE');
  write(transaction, {...tx, status: 'applied'});
  await read('offline_only', 'offline_transaction', null);
  write(transaction, {...tx, status: 'applied', steps: tx.steps.slice(1)});
  await read('unknown', 'offline_transaction', 'HISTORY_UNAVAILABLE');
  write(transaction, {...tx, status: 'applied'});
  write(path.join(evidence, 'migration-rollback.json'), {status: 'interrupted'});
  await read('unknown', 'offline_transaction', 'HISTORY_UNAVAILABLE');
});

test('backup preview verifies matched regular metadata and rejects traversal, links, corrupt and oversized records', async t => {
  const f = await fixture(t);
  const id = '20261130000000-abcd1234', run = path.join(f.state, 'cleanup', 'runs', id), backupDir = path.join(run, 'backup');
  fs.mkdirSync(backupDir, {recursive: true});
  const actions = [
    {class: 'CLEAR_RECEIPT_RESIDUE', root: 'registry', path: 'launch/secret.json', id: 'private-id', action: 'remove-clear-receipt',
      beforeSha256: 'd'.repeat(64), afterSha256: null, summary: {private: 'Private backup contents'}},
    {class: 'BINDINGS_REBUILD_RESIDUE', root: 'registry', path: 'bindings.json', id: 'bindings', action: 'clear-unproven-bindings',
      beforeSha256: 'c'.repeat(64), afterSha256: 'f'.repeat(64), summary: {}},
  ];
  const plan = {version: 1, actions, untouched: []};
  const reviewHash = sha(canonical(plan));
  const previewFile = path.join(backupDir, 'preview.json'), journalFile = path.join(run, 'journal.json'), metaFile = path.join(run, 'meta.json');
  const preview = {...plan, reviewHash};
  const journal = {version: 1, reviewHash, status: 'done', entries: actions.map(({path, action, beforeSha256, afterSha256}) =>
    ({path, action, beforeSha256, afterSha256, state: 'applied'}))};
  const meta = {v: 1, id, completedAt: f.now(), cleanedCount: 2, actionCount: 2, backupDir, reviewHash, mode: 'online-stopped'};
  write(previewFile, preview);
  write(journalFile, journal);
  write(metaFile, meta);
  const verified = {schemaVersion: 1, id, status: 'metadata_verified', completedAt: f.now(), outcome: 'done',
    cleanedCount: 2, updateCount: 1, deleteCount: 1, code: null};
  assert.deepEqual(await f.data(backup, {id}), verified);
  for (const unsafe of ['../outside', '%2Foutside', '..\\elsewhere', 'C:stream', 'X\n', '', 'a'.repeat(129)]) {
    assert.deepEqual(await f.call(backup, {id: unsafe}), {ok: false, error: {code: 'TYPE', message: 'Invalid input'}});
  }
  assert.equal((await f.data(backup, {id: 'missing-run'})).status, 'unavailable');
  const linkId = 'linked-run';
  fs.symlinkSync(run, path.join(path.dirname(run), linkId), 'junction');
  assert.equal((await f.data(backup, {id: linkId})).status, 'invalid');
  const backupOriginal = path.join(run, 'saved');
  fs.renameSync(backupDir, backupOriginal);
  fs.symlinkSync(backupOriginal, backupDir, 'junction');
  assert.equal((await f.data(backup, {id})).status, 'invalid');
  fs.unlinkSync(backupDir);
  fs.renameSync(backupOriginal, backupDir);
  const originalMeta = fs.readFileSync(metaFile);
  for (const changed of [{...meta, id: 'wrong-run'}, {...meta, cleanedCount: 3}, {...meta, reviewHash: 'e'.repeat(64)}]) {
    write(metaFile, changed);
    assert.equal((await f.data(backup, {id})).code, 'BACKUP_RECORD_INVALID');
  }
  fs.writeFileSync(metaFile, originalMeta);
  fs.writeFileSync(previewFile, ' '.repeat(4 * 1024 * 1024 + 1));
  assert.equal((await f.data(backup, {id})).status, 'invalid');
  write(previewFile, {...preview, actions: [{...actions[0], summary: {changed: true}}, actions[1]]});
  assert.equal((await f.data(backup, {id})).status, 'invalid');
  write(previewFile, preview);
  write(journalFile, {...journal, entries: [{...journal.entries[0], action: 'remove-orphan-ledger'}, journal.entries[1]]});
  assert.equal((await f.data(backup, {id})).status, 'invalid');

  fs.rmSync(metaFile);
  const key = ({class: kind, root, path, id}) => sha(canonical({class: kind, root, path, id}));
  write(journalFile, {...journal, status: 'applying', entries: [journal.entries[0], {...journal.entries[1], state: 'pending'}]});
  write(path.join(run, 'partial.json'), {v: 1, id, completedAt: f.now(), backupPath: backupDir.replaceAll('\\', '/') + '/.',
    cleanedKeys: [key(actions[0])], remainingKeys: [key(actions[1])]});
  assert.deepEqual(await f.data(backup, {id}), {...verified, outcome: 'partial', cleanedCount: 1});
});
