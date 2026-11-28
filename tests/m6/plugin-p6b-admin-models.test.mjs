import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire, registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const product = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const modules = new Map(['@getpaseo/plugin', 'zod'].map(key => [key, pathToFileURL(require.resolve(key)).href]));
registerHooks({resolve(key, context, next) {
  if (modules.has(key)) return {url: modules.get(key), shortCircuit: true};
  try {
    return next(key, context);
  } catch (error) {
    if (key.startsWith('.') && !path.extname(key)) return next(key + '.ts', context);
    throw error;
  }
}});
const load = file => import(new URL(file, product));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const commit = 'c0ffee1'.repeat(6).slice(0, 40);

function tempRoot(t, name) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), name)));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

function treeHash(root) {
  const hash = createHash('sha256');
  for (const name of fs.readdirSync(root, {recursive: true}).sort()) {
    const file = path.join(root, name);
    const stat = fs.lstatSync(file);
    hash.update(JSON.stringify([name, stat.size, stat.mtimeMs]));
    if (stat.isFile()) hash.update(fs.readFileSync(file));
  }
  return hash.digest('hex');
}

function fakeExecutable(version) {
  const head = Buffer.alloc(4096);
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(0x80, 0x3c);
  head.write('PE\0\0', 0x80, 'latin1');
  head.writeUInt16LE(1, 0x80 + 6);
  head.writeUInt16LE(0, 0x80 + 20);
  const section = 0x80 + 24;
  head.write('.rsrc', section, 'latin1');
  const resources = Buffer.concat([
    Buffer.alloc(40),
    Buffer.from('FileVersion\0', 'utf16le'), Buffer.alloc(2), Buffer.from('9.9.9.9\0', 'utf16le'),
    Buffer.alloc(6),
    Buffer.from('ProductVersion\0', 'utf16le'), Buffer.alloc(2), Buffer.from(version + '\0', 'utf16le'),
    Buffer.alloc(64),
  ]);
  head.writeUInt32LE(resources.length, section + 16);
  head.writeUInt32LE(4096, section + 20);
  return Buffer.concat([head, resources]);
}

function overviewFixture(t, {version = '0.18.0.0', withExe = true} = {}) {
  const root = tempRoot(t, 'p6b-overview-');
  const registry = path.join(root, 'registry');
  const state = path.join(root, 'state');
  const install = path.join(root, 'Paseo');
  const claudeDir = path.join(root, 'claude');
  for (const dir of [registry, state, install, claudeDir, path.join(registry, 'managed')]) fs.mkdirSync(dir, {recursive: true});
  if (withExe) fs.writeFileSync(path.join(install, 'Paseo.exe'), fakeExecutable(version));
  const claudePath = path.join(claudeDir, 'claude.exe');
  fs.writeFileSync(claudePath, '');
  fs.writeFileSync(path.join(claudeDir, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.0'}));
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  fs.writeFileSync(runtimeFile, JSON.stringify({registry, claudePath, claudeMinVersion: '1.0.0', paseoInstallRoot: install}));
  fs.writeFileSync(path.join(registry, 'coordinator.lock'), JSON.stringify({pid: process.pid, token: 'p6b', startedAt: new Date(Date.now() - 60000).toISOString()}));
  const trusted = {registry, runtimeFile, pluginRoot: path.join(root, 'plugin'), protectedRoots: [path.join(root, 'private'), registry, state]};
  return {root, install, runtimeFile, trusted};
}

async function readOverview(trusted, qualifications = new Map()) {
  const {registerAdminReadings} = await load('server/admin-readings.mjs');
  const handlers = new Map();
  registerAdminReadings({handle(rpc, callback) {handlers.set(rpc.name, callback);}}, () => trusted,
    {status: async () => ({available: true})}, qualifications);
  return handlers.get('overview')({}, {});
}

test('冷启动尚无会话时从 Paseo.exe 版本资源读出 0.18.0，判为已测试且整体正常，读取不改动目录', async t => {
  const {TESTED_PASEO_VERSIONS} = await load('shared/admin-contract.ts');
  assert.deepEqual([...TESTED_PASEO_VERSIONS], ['0.16.2', '0.17.4', '0.18.0']);
  const f = overviewFixture(t);
  const before = treeHash(f.root);
  const view = await readOverview(f.trusted);
  assert.deepEqual(view.paseo, {version: '0.18.0', tested: true});
  assert.deepEqual(view.reasons, []);
  assert.equal(view.status, 'ok');
  assert.equal(treeHash(f.root), before);
});

test('会话资格判定优先于安装包探测，未测试版本只提示留意', async t => {
  const f = overviewFixture(t);
  const sample = new Map([[Symbol('bridge'), {version: '0.19.0', qualifiedAt: Date.now()}]]);
  const view = await readOverview(f.trusted, sample);
  assert.deepEqual(view.paseo, {version: '0.19.0', tested: false});
  assert.equal(view.status, 'attention');
});

test('版本探测拒绝硬链接、目录联接与损坏的可执行文件，绝不读 app.asar', async t => {
  const {readPaseoInstallVersion, fallbackPaseoVersion, normalizeProductVersion, installRootCandidates} = await load('server/admin-readings.mjs');
  const f = overviewFixture(t);
  assert.equal(readPaseoInstallVersion(f.install), '0.18.0');
  assert.equal(fallbackPaseoVersion(null, path.join(f.install, 'Paseo.exe')), '0.18.0');
  assert.deepEqual(installRootCandidates(null, process.execPath), []);
  const linked = path.join(f.root, 'linked');
  fs.mkdirSync(linked);
  fs.linkSync(path.join(f.install, 'Paseo.exe'), path.join(linked, 'Paseo.exe'));
  assert.equal(readPaseoInstallVersion(linked), null);
  assert.equal(readPaseoInstallVersion(f.install), null);
  const junction = path.join(f.root, 'junction');
  fs.rmSync(path.join(linked, 'Paseo.exe'));
  fs.writeFileSync(path.join(f.root, 'Paseo.exe.tmp'), fakeExecutable('0.18.0.0'));
  fs.rmSync(path.join(f.install, 'Paseo.exe'));
  fs.renameSync(path.join(f.root, 'Paseo.exe.tmp'), path.join(f.install, 'Paseo.exe'));
  fs.symlinkSync(f.install, junction, 'junction');
  assert.equal(readPaseoInstallVersion(junction), null);
  assert.equal(readPaseoInstallVersion(f.install), '0.18.0');
  const broken = path.join(f.root, 'broken');
  fs.mkdirSync(broken);
  fs.writeFileSync(path.join(broken, 'Paseo.exe'), Buffer.concat([Buffer.from('MZ'), Buffer.alloc(5000)]));
  assert.equal(readPaseoInstallVersion(broken), null);
  assert.equal(readPaseoInstallVersion('relative\\Paseo'), null);
  assert.equal(normalizeProductVersion('0.18.0.0'), '0.18.0');
  assert.equal(normalizeProductVersion('0.18.1.2'), '0.18.1.2');
  assert.equal(normalizeProductVersion('evil <script>'), null);
  const source = fs.readFileSync(new URL('server/admin-readings.mjs', product), 'utf8');
  assert.doesNotMatch(source, /app\.asar|config\.json/);
});

function settingsFixture(t, runtime, values, revision = 'rev-1') {
  const root = tempRoot(t, 'p6b-settings-');
  const runtimeFile = path.join(root, 'terminal-chat-runtime.json');
  if (runtime !== undefined) fs.writeFileSync(runtimeFile, JSON.stringify(runtime));
  const handlers = new Map();
  const server = {
    registerSettings: () => ({read: async () => ({status: 'ready', revision, values})}),
    handle(rpc, callback) {handlers.set(rpc.name, callback);},
  };
  return {root, runtimeFile, handlers, server};
}

async function diagnose(t, runtime, values, {resolve = true} = {}) {
  const {registerHostSettings} = await load('server/host-settings.ts');
  const f = settingsFixture(t, runtime, values);
  registerHostSettings(f.server, {
    protectedRoots: [path.join(f.root, 'private'), path.join(f.root, 'registry'), path.join(f.root, 'state')],
    resolveRuntime: () => resolve ? {runtimeFile: f.runtimeFile} : null,
  });
  const before = treeHash(f.root);
  const result = await f.handlers.get('settings.runtime.diagnostics')({}, {});
  assert.equal(treeHash(f.root), before);
  return {result, f};
}

test('设置都留空或与 runtime.json 一致时真实读出已生效，未填端口不再报噪音诊断', async t => {
  const runtime = {claudePath: 'C:\\Tools\\Claude\\claude.exe', claudeMinVersion: '2.0.0', hookPort: 41000};
  for (const values of [{}, {claudePath: 'c:\\tools\\claude\\CLAUDE.EXE', hiddenTerminal: true, claudeMinVersion: '2.0.0'},
    {idleCloseTerminal: true}]) {
    const {result} = await diagnose(t, runtime, values);
    assert.equal(result.active.status, 'applied', JSON.stringify(values));
    assert.equal(result.active.revision, 'rev-1');
    assert.deepEqual(result.active.changedFields, []);
    assert.equal(result.active.hiddenTerminal, true);
    assert.equal(result.diagnostics.some(item => item.code === 'settings.unapplied' || item.code === 'settings.ports.empty'), false);
  }
});

test('确有未应用改动时返回 unapplied 并用白话说明生效时机', async t => {
  const {result} = await diagnose(t, {hiddenTerminal: true, hookPort: 41000}, {hiddenTerminal: false, hookPort: 41001});
  assert.equal(result.active.status, 'unapplied');
  assert.deepEqual(result.active.changedFields, ['hookPort', 'hiddenTerminal']);
  assert.equal(result.active.reason, '保存后，新开或重启终端时生效。');
  const unapplied = result.diagnostics.find(item => item.code === 'settings.unapplied');
  assert.equal(unapplied.hint, '保存后，新开或重启终端时生效。');
  assert.doesNotMatch(JSON.stringify(result), /维护窗口|维护工具|回环/);
});

test('runtime.json 缺失、被硬链接或受信目录不可用时只给出看不出是否生效', async t => {
  const missing = await diagnose(t, undefined, {});
  assert.equal(missing.result.active.status, 'unknown');
  const hardlinked = await diagnose(t, {hiddenTerminal: true}, {});
  fs.linkSync(hardlinked.f.runtimeFile, path.join(hardlinked.f.root, 'second.json'));
  const {registerHostSettings} = await load('server/host-settings.ts');
  const handlers = new Map();
  registerHostSettings({registerSettings: () => ({read: async () => ({status: 'ready', revision: 'r', values: {}})}),
    handle(rpc, callback) {handlers.set(rpc.name, callback);}},
  {protectedRoots: [path.join(hardlinked.f.root, 'private')], resolveRuntime: () => ({runtimeFile: hardlinked.f.runtimeFile})});
  assert.equal((await handlers.get('settings.runtime.diagnostics')({}, {})).active.status, 'unknown');
  const unresolved = await diagnose(t, {hiddenTerminal: true}, {}, {resolve: false});
  assert.equal(unresolved.result.active.status, 'unknown');
});

test('idleCloseTerminal 默认关闭并参与表单、标签与显示；设置读写边界保持只读', async () => {
  const contract = await load('shared/settings-contract.ts');
  assert.ok(contract.RUNTIME_SETTING_FIELDS.includes('idleCloseTerminal'));
  assert.equal(contract.EMPTY_RUNTIME_SETTINGS.idleCloseTerminal, null);
  assert.equal(contract.RUNTIME_SETTING_LABELS.idleCloseTerminal, '空闲 1 小时后自动关闭后台终端');
  assert.equal(contract.withRuntimeDefaults({}).idleCloseTerminal, null);
  assert.equal(contract.RuntimeSettingsSchema.parse({}).idleCloseTerminal, null);
  assert.equal(contract.displaySettingValue('idleCloseTerminal', true), '开启');
  const invalid = contract.safeParseRuntimeSettings({idleCloseTerminal: 'yes'});
  assert.equal(invalid.ok, false);
  assert.deepEqual(invalid.issues, [{field: 'idleCloseTerminal', message: '请选择开或关。'}]);
  for (const hint of Object.values(contract.RUNTIME_DIAGNOSTIC_HINTS)) assert.doesNotMatch(hint, /维护窗口|维护工具|回环/);
  const failed = await contract.saveRuntimeSettings({write: async () => {throw new Error('C:\\private\\secret.txt');}}, {}, 'r');
  assert.equal(failed.kind, 'invalid');
  assert.doesNotMatch(failed.message, /private|secret/);
  const settingsSource = fs.readFileSync(new URL('server/host-settings.ts', product), 'utf8');
  assert.doesNotMatch(settingsSource, /\b(?:writeFile|appendFile|rename|copyFile|rmSync|unlink|mkdir|truncate|symlink|utimes|chmod)\w*\s*\(/);
  const entry = fs.readFileSync(new URL('index.server.ts', product), 'utf8');
  assert.match(entry, /registerHostSettings\(server, \{protectedRoots: runtime\.protectedRoots, resolveRuntime: resolveTrustedRuntime\}\);/);
});

function versionsFixture(t) {
  const root = tempRoot(t, 'p6b-versions-');
  const registry = path.join(root, 'registry');
  const pluginRoot = path.join(root, 'plugin');
  for (const dir of [registry, pluginRoot]) fs.mkdirSync(dir);
  const trusted = {registry, pluginRoot, protectedRoots: [path.join(root, 'private'), registry, root]};
  return {root, registry, pluginRoot, trusted};
}

function cleanupRun(root, id, completedAt, cleanedCount) {
  const runDir = path.join(root, 'cleanup', 'runs', id);
  fs.mkdirSync(path.join(runDir, 'backup'), {recursive: true});
  fs.writeFileSync(path.join(runDir, 'meta.json'), JSON.stringify({v: 1, id, completedAt, cleanedCount, actionCount: cleanedCount,
    reviewHash: 'a'.repeat(64), backupDir: path.join(runDir, 'backup'), mode: 'online-stopped'}));
  return path.join(runDir, 'backup');
}

test('版本读模型实读 hot-update-history.json 与清理备份，热升级就绪时可一键退回', async t => {
  const {collectVersions} = await load('server/versions-read-model.mjs');
  const {versionsSchema} = await load('shared/versions-contract.ts');
  const f = versionsFixture(t);
  const previous = 'b'.repeat(40);
  fs.writeFileSync(path.join(f.root, 'current-plugin.json'), JSON.stringify({v: 1, pluginRoot: f.pluginRoot, commit, updatedAt: '2026-11-27T00:00:00.000Z'}));
  fs.writeFileSync(path.join(f.root, 'hot-update-history.json'), JSON.stringify([
    {at: '2026-11-25T01:00:00.000Z', action: 'update', fromCommit: previous, toCommit: commit, ref: null},
    {at: '2026-11-26T01:00:00.000Z', action: 'rollback', fromCommit: commit, toCommit: previous, ref: previous},
    {at: 'not a date', action: 'update', fromCommit: previous, toCommit: commit},
    {at: '2026-11-27T01:00:00.000Z', action: 'delete-everything', fromCommit: previous},
    {at: '2026-11-27T02:00:00.000Z', action: 'update', fromCommit: 'C:\\private\\path', toCommit: commit, extra: 'secret'},
  ]));
  const newer = cleanupRun(f.root, 'run-b', Date.UTC(2026, 10, 27), 4);
  const older = cleanupRun(f.root, 'run-a', Date.UTC(2026, 10, 20), 2);
  const before = treeHash(f.root);
  const view = collectVersions(f.trusted);
  assert.equal(treeHash(f.root), before);
  assert.deepEqual(versionsSchema.parse(view), view);
  assert.equal(view.commit.value, commit);
  assert.equal(view.hotUpgradeReady, true);
  assert.deepEqual(view.rollback, {value: 'available', reason: null});
  assert.deepEqual(view.history.value, [
    {at: Date.parse('2026-11-27T02:00:00.000Z'), action: 'update', fromCommit: null, toCommit: commit},
    {at: Date.parse('2026-11-26T01:00:00.000Z'), action: 'rollback', fromCommit: commit, toCommit: previous},
    {at: Date.parse('2026-11-25T01:00:00.000Z'), action: 'update', fromCommit: previous, toCommit: commit},
  ]);
  assert.deepEqual(view.backups.value.map(item => [item.id, item.itemCount, item.path, item.kind, item.status]), [
    ['run-b', 4, newer, 'cleanup', 'done'], ['run-a', 2, older, 'cleanup', 'done'],
  ]);
  assert.doesNotMatch(JSON.stringify(view), /secret|delete-everything/);
});

test('无历史与无备份时返回空数组而非写死不可用，损坏历史只给固定原因码', async t => {
  const {collectVersions} = await load('server/versions-read-model.mjs');
  const f = versionsFixture(t);
  const empty = collectVersions(f.trusted);
  assert.deepEqual(empty.backups, {value: [], reason: null});
  assert.deepEqual(empty.history, {value: [], reason: null});
  assert.equal(empty.hotUpgradeReady, false);
  fs.writeFileSync(path.join(f.root, 'hot-update-history.json'), '{"not":"array"}');
  assert.deepEqual(collectVersions(f.trusted).history, {value: null, reason: 'HISTORY_UNAVAILABLE'});
  fs.writeFileSync(path.join(f.root, 'hot-update-history.json'), '[]');
  fs.linkSync(path.join(f.root, 'hot-update-history.json'), path.join(f.root, 'history-copy.json'));
  assert.deepEqual(collectVersions(f.trusted).history, {value: null, reason: 'HISTORY_UNAVAILABLE'});
  fs.rmSync(path.join(f.root, 'history-copy.json'));
  const outside = tempRoot(t, 'p6b-outside-');
  fs.writeFileSync(path.join(outside, 'current-plugin.json'), JSON.stringify({v: 1, pluginRoot: f.pluginRoot, commit}));
  fs.rmSync(path.join(f.root, 'hot-update-history.json'));
  fs.symlinkSync(outside, path.join(f.root, 'linked-state'), 'junction');
  const linkedTrusted = {...f.trusted, protectedRoots: [f.trusted.protectedRoots[0], f.registry, path.join(f.root, 'linked-state')]};
  const linkedView = collectVersions(linkedTrusted);
  assert.equal(linkedView.hotUpgradeReady, false);
  assert.equal(linkedView.commit.value, null);
});

test('会话条目新增最近活动、终端可见与封闭的失败提示字段', async () => {
  const {SESSION_FAILURE_HINTS, sessionsListSchema} = await load('shared/sessions-contract.ts');
  const base = {id: 'terminal-a', title: null, cwd: null, state: 'failed', startedAt: null, agentRef: null};
  assert.equal(sessionsListSchema.safeParse({items: [{...base, lastActivityAt: 5, terminalVisible: null, failureHint: SESSION_FAILURE_HINTS[0]}], checkedAt: 1}).success, true);
  assert.equal(sessionsListSchema.safeParse({items: [base], checkedAt: 1}).success, true);
  assert.equal(sessionsListSchema.safeParse({items: [{...base, failureHint: 'Error: ENOENT C:\\Users\\me\\secret'}], checkedAt: 1}).success, false);
  assert.equal(sessionsListSchema.safeParse({items: [{...base, lastActivityAt: -1}], checkedAt: 1}).success, false);
});

test('客户端四个原生设置屏、主题令牌与禁用色板', async () => {
  const entry = fs.readFileSync(new URL('index.client.tsx', product), 'utf8');
  for (const [id, title] of [['status', '状态与会话'], ['settings', '设置'], ['cleanup', '清理与维护'], ['versions', '版本与更新']]) {
    assert.match(entry, new RegExp(`SCREEN_IDS\\.${id}, title: "${title}"`));
  }
  const icons = fs.readFileSync(new URL('client/admin-icon.ts', product), 'utf8');
  assert.match(icons, /status: "terminal-claude-status"[\s\S]*settings: "terminal-claude-settings"[\s\S]*cleanup: "terminal-claude-cleanup"[\s\S]*versions: "terminal-claude-versions"/);
  const clientDir = new URL('client/', product);
  for (const name of fs.readdirSync(clientDir)) {
    const source = fs.readFileSync(new URL(name, clientDir), 'utf8');
    assert.doesNotMatch(source, /#ecf6f0|#fff6dc|#fff0ed|#1b6340|#20744A|#e8cf92|☑|☐/i, name);
    assert.doesNotMatch(source, /维护窗口|维护工具|回环端口/, name);
  }
  const {themeTokens, isDarkTheme, parseColor} = await load('client/theme-tokens.ts');
  const light = {colors: {surface0: '#ffffff', surface1: '#f7f7f7', surface2: '#eeeeee', border: '#e5e5e5', foreground: '#111111',
    foregroundMuted: '#666666', accent: '#1f6f43', accentForeground: '#ffffff', statusSuccess: '#16a34a', statusWarning: '#d97706', statusDanger: '#dc2626'}};
  const dark = {colors: {...light.colors, surface0: '#121212', surface1: '#1b1b1b', surface2: '#242424', foreground: '#f5f5f5'}};
  assert.equal(isDarkTheme(light), false);
  assert.equal(isDarkTheme(dark), true);
  assert.deepEqual(parseColor('rgb(1, 2, 3)'), [1, 2, 3]);
  assert.equal(parseColor('var(--x)'), null);
  for (const theme of [light, dark]) {
    const tokens = themeTokens(theme);
    for (const tone of ['success', 'warning', 'danger', 'info']) {
      assert.match(tokens.tones[tone].background, /^rgba\(\d+,\d+,\d+,0\.1\d?\)$/, tone);
    }
  }
  assert.equal(themeTokens(dark).tones.success.background, 'rgba(22,163,74,0.14)');
});
