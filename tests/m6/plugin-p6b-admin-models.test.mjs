import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire, registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';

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

const pad4 = buffer => Buffer.concat([buffer, Buffer.alloc((4 - buffer.length % 4) % 4)]);

function versionNode(key, {value = Buffer.alloc(0), valueLength = value.length, type = 0, children = []} = {}) {
  let node = pad4(Buffer.concat([Buffer.alloc(6), Buffer.from(key + '\0', 'utf16le')]));
  node = Buffer.concat([node, value]);
  for (const child of children) node = Buffer.concat([pad4(node), child]);
  node.writeUInt16LE(node.length, 0);
  node.writeUInt16LE(valueLength, 2);
  node.writeUInt16LE(type, 4);
  return node;
}

function versionString(key, text) {
  return versionNode(key, {value: Buffer.from(text + '\0', 'utf16le'), valueLength: text.length + 1, type: 1});
}

function versionInfo(version, {signature = 0xFEEF04BD, productKey = 'ProductVersion'} = {}) {
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(signature, 0);
  fixed.writeUInt32LE(0x10000, 4);
  const table = versionNode('040904b0', {type: 1, children: [versionString('FileVersion', '9.9.9.9'), versionString(productKey, version)]});
  return versionNode('VS_VERSION_INFO', {value: fixed, children: [versionNode('StringFileInfo', {type: 1, children: [table]})]});
}

function fakeExecutable(version, {magic = 0x20b, resourceType = 16, info = versionInfo(version), resourceDirectory = true} = {}) {
  const head = Buffer.alloc(4096);
  const pe = 0x80, optional = pe + 24, optionalSize = magic === 0x10b ? 224 : 240;
  head.write('MZ', 0, 'latin1');
  head.writeUInt32LE(pe, 0x3c);
  head.write('PE\0\0', pe, 'latin1');
  head.writeUInt16LE(magic === 0x10b ? 0x14c : 0x8664, pe + 4);
  head.writeUInt16LE(1, pe + 6);
  head.writeUInt16LE(optionalSize, pe + 20);
  head.writeUInt16LE(magic, optional);
  const counts = optional + (magic === 0x10b ? 92 : 108);
  head.writeUInt32LE(16, counts);
  const address = 0x1000;
  const directory = Buffer.alloc(0x58);
  directory.writeUInt16LE(1, 14);
  directory.writeUInt32LE(resourceType, 16);
  directory.writeUInt32LE((0x80000000 | 0x18) >>> 0, 20);
  directory.writeUInt16LE(1, 0x18 + 14);
  directory.writeUInt32LE(1, 0x18 + 16);
  directory.writeUInt32LE((0x80000000 | 0x30) >>> 0, 0x18 + 20);
  directory.writeUInt16LE(1, 0x30 + 14);
  directory.writeUInt32LE(0x409, 0x30 + 16);
  directory.writeUInt32LE(0x48, 0x30 + 20);
  directory.writeUInt32LE(address + 0x58, 0x48);
  directory.writeUInt32LE(info.length, 0x48 + 4);
  const section = pad4(Buffer.concat([directory, info]));
  if (resourceDirectory) {
    head.writeUInt32LE(address, counts + 4 + 16);
    head.writeUInt32LE(section.length, counts + 4 + 20);
  }
  const table = optional + optionalSize;
  head.write('.rsrc', table, 'latin1');
  head.writeUInt32LE(section.length, table + 8);
  head.writeUInt32LE(address, table + 12);
  head.writeUInt32LE(section.length, table + 16);
  head.writeUInt32LE(4096, table + 20);
  return Buffer.concat([head, section]);
}

function rawStringExecutable(version) {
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
  assert.deepEqual([...TESTED_PASEO_VERSIONS], ['0.16.2', '0.17.4', '0.18.0', '0.18.2']);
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

test('只认合法 PE 可选头、三层 RT_VERSION 资源目录与 VS_VERSIONINFO；畸形文件一律判为读不到版本', async t => {
  const {readPaseoInstallVersion} = await load('server/admin-readings.mjs');
  const root = tempRoot(t, 'p6b-pe-');
  const probe = (name, bytes) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'Paseo.exe'), bytes);
    return readPaseoInstallVersion(dir);
  };
  assert.equal(probe('pe32plus', fakeExecutable('0.18.0.0')), '0.18.0');
  assert.equal(probe('pe32', fakeExecutable('0.18.0.0', {magic: 0x10b})), '0.18.0');
  assert.equal(probe('raw-string', rawStringExecutable('0.18.0.0')), null);
  assert.equal(probe('bad-magic', fakeExecutable('0.18.0.0', {magic: 0x30b})), null);
  assert.equal(probe('no-resource-directory', fakeExecutable('0.18.0.0', {resourceDirectory: false})), null);
  assert.equal(probe('not-rt-version', fakeExecutable('0.18.0.0', {resourceType: 6})), null);
  assert.equal(probe('bad-signature', fakeExecutable('0.18.0.0', {info: versionInfo('0.18.0.0', {signature: 0xDEADBEEF})})), null);
  assert.equal(probe('no-product', fakeExecutable('0.18.0.0', {info: versionInfo('0.18.0.0', {productKey: 'ProductName'})})), null);
  const truncated = versionInfo('0.18.0.0');
  truncated.writeUInt16LE(truncated.length + 64, 0);
  assert.equal(probe('overrun', fakeExecutable('0.18.0.0', {info: truncated})), null);

  const f = overviewFixture(t);
  fs.writeFileSync(path.join(f.install, 'Paseo.exe'), rawStringExecutable('0.18.0.0'));
  const view = await readOverview(f.trusted);
  assert.deepEqual(view.paseo, {version: null, tested: false});
  assert.notEqual(view.status, 'ok');
});

function withResourceSize(bytes, size) {
  const optional = bytes.readUInt32LE(0x3c) + 24;
  bytes.writeUInt32LE(size, optional + 108 + 4 + 2 * 8 + 4);
  return bytes;
}

function withProductValueLength(length) {
  const info = versionInfo('0.18.0.0');
  const key = info.indexOf(Buffer.from('ProductVersion\0', 'utf16le'));
  info.writeUInt16LE(length, key - 4);
  return fakeExecutable('0.18.0.0', {info});
}

test('资源目录只按声明长度遍历，ProductVersion 只按声明字数取值，越界一律读不到版本', async t => {
  const {readPaseoInstallVersion} = await load('server/admin-readings.mjs');
  const root = tempRoot(t, 'p6b-pe-bounds-');
  const probe = (name, bytes) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'Paseo.exe'), bytes);
    return readPaseoInstallVersion(dir);
  };
  const full = fakeExecutable('0.18.0.0');
  const declared = full.readUInt32LE(full.readUInt32LE(0x3c) + 24 + 108 + 4 + 2 * 8 + 4);
  assert.equal(probe('declared-full', withResourceSize(Buffer.from(full), declared)), '0.18.0');
  for (const size of [8, 16, 0x18, 0x30 + 16, 0x48 + 8, 0x58, declared - 8]) {
    assert.equal(probe('declared-' + size, withResourceSize(fakeExecutable('0.18.0.0'), size)), null, String(size));
  }
  const text = '0.18.0.0'.length + 1;
  assert.equal(probe('value-exact', withProductValueLength(text)), '0.18.0');
  assert.equal(probe('value-zero', withProductValueLength(0)), null);
  assert.equal(probe('value-overflow', withProductValueLength(0x7fff)), null);
  assert.equal(probe('value-short', withProductValueLength(4)), null);

  for (const bytes of [withResourceSize(fakeExecutable('0.18.0.0'), 8), withProductValueLength(0x7fff)]) {
    const f = overviewFixture(t);
    fs.writeFileSync(path.join(f.install, 'Paseo.exe'), bytes);
    const before = treeHash(f.root);
    const view = await readOverview(f.trusted);
    assert.equal(treeHash(f.root), before);
    assert.deepEqual(view.paseo, {version: null, tested: false});
    assert.notEqual(view.status, 'ok');
  }
});

const snapshotRoot = path.resolve(fileURLToPath(new URL('../../../runs/p3-6/snapshot', import.meta.url)));
test('隔离只读快照里的真实 Paseo.exe 仍按版本资源读出 0.18.0', {skip: !fs.existsSync(path.join(snapshotRoot, 'Paseo.exe'))}, async () => {
  const {readPaseoInstallVersion} = await load('server/admin-readings.mjs');
  const file = path.join(snapshotRoot, 'Paseo.exe');
  const before = fs.statSync(file);
  assert.equal(readPaseoInstallVersion(snapshotRoot), '0.18.0');
  const after = fs.statSync(file);
  assert.deepEqual([after.size, after.mtimeMs, after.ctimeMs], [before.size, before.mtimeMs, before.ctimeMs]);
});

test('版本探测缓存随文件内容替换失效：同大小同修改时间但 ctime 变化时重新读取', async t => {
  const {readPaseoInstallVersion} = await load('server/admin-readings.mjs');
  const root = tempRoot(t, 'p6b-pe-cache-');
  const file = path.join(root, 'Paseo.exe');
  const first = fakeExecutable('0.18.0.0');
  fs.writeFileSync(file, first);
  fs.utimesSync(file, 1700000000, 1700000000);
  const stat = fs.statSync(file);
  assert.equal(readPaseoInstallVersion(root), '0.18.0');
  const second = fakeExecutable('0.18.1.0');
  assert.equal(second.length, first.length);
  await new Promise(resolve => setTimeout(resolve, 20));
  fs.writeFileSync(file, second);
  fs.utimesSync(file, 1700000000, 1700000000);
  const after = fs.statSync(file);
  assert.equal(after.mtimeMs, stat.mtimeMs);
  assert.equal(after.size, stat.size);
  assert.equal(after.ino, stat.ino);
  assert.notEqual(after.ctimeMs, stat.ctimeMs);
  assert.equal(readPaseoInstallVersion(root), '0.18.1');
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

test('M1 存储无效或读取异常时，有效运行文件也不能证明设置已对齐', async t => {
  const {registerHostSettings} = await load('server/host-settings.ts');
  for (const read of [async () => ({status: 'invalid', revision: 'r'}), async () => {throw Error('read failed');}]) {
    const f = settingsFixture(t, {hiddenTerminal: false}, {});
    registerHostSettings({...f.server, registerSettings: () => ({read})},
      {protectedRoots: [f.root], resolveRuntime: () => ({runtimeFile: f.runtimeFile})});
    const data = await f.handlers.get('settings.runtime.diagnostics')({}, {});
    assert.equal(data.pending.status, 'invalid');
    assert.equal(data.active.status, 'unknown');
  }
});

test('M1 用户安装的 Paseo 可作展示候选，受保护根目录中的候选仍被滤掉', async t => {
  const {paseoInstallRootCandidates, registerHostSettings} = await load('server/host-settings.ts');
  const f = settingsFixture(t, {}, {});
  const root = path.join(f.root, 'Programs', 'Paseo');
  const candidates = paseoInstallRootCandidates({env: {LOCALAPPDATA: f.root}, execPath: process.execPath,
    exists: file => file === path.join(root, 'Paseo.exe')});
  assert.deepEqual(candidates.map(item => item.value), [root]);
  registerHostSettings(f.server, {protectedRoots: [f.root], probeCandidates: () => candidates});
  assert.deepEqual((await f.handlers.get('settings.runtime.candidates')({}, {})).candidates, []);
});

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
  const {result} = await diagnose(t, {hiddenTerminal: false}, {});
  assert.equal(result.active.status, 'applied');
  assert.equal(result.active.hiddenTerminal, false);
});

test('M1 静态设置的诊断和保存文案说明需要通过部署工具应用', async t => {
  const {result} = await diagnose(t, {hiddenTerminal: true, hookPort: 41000}, {hiddenTerminal: false, hookPort: 41001});
  assert.equal(result.active.status, 'unapplied');
  assert.deepEqual(result.active.changedFields, ['hookPort', 'hiddenTerminal']);
  assert.match(result.active.reason, /部署工具重新应用/);
  const unapplied = result.diagnostics.find(item => item.code === 'settings.unapplied');
  assert.equal(unapplied.hint, result.active.reason);
  const {describeSaveResult, resetRuntimeSettings} = await load('shared/settings-contract.ts');
  const saved = {status: 'saved', revision: 'r', values: {}};
  assert.ok(describeSaveResult(saved).message.includes(result.active.reason));
  assert.match((await resetRuntimeSettings({reset: async () => saved}, 'old')).message, /已清空宿主保存的自定义设置.*沿用运行配置/);
  assert.doesNotMatch(JSON.stringify(result), /维护窗口|维护工具|回环|新开或重启终端时生效/);
});

test('旧配置保留的退役端口 nativeMcpHttpsPort 不参与比对，也不遮蔽当前字段的待生效差异', async t => {
  const changed = await diagnose(t, {hiddenTerminal: true, nativeMcpHttpsPort: 42000}, {nativeMcpHttpsPort: 41000, hiddenTerminal: false});
  assert.equal(changed.result.pending.status, 'ready');
  assert.equal(changed.result.active.status, 'unapplied');
  assert.deepEqual(changed.result.active.changedFields, ['hiddenTerminal']);
  assert.ok(changed.result.diagnostics.some(item => item.code === 'settings.unapplied'));
  const same = await diagnose(t, {hiddenTerminal: true}, {nativeMcpHttpsPort: 41000, hiddenTerminal: true});
  assert.equal(same.result.active.status, 'applied');
  assert.deepEqual(same.result.active.changedFields, []);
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

test('一条损坏的旧备份记录只跳过它自己，其余合法备份照常列出', async t => {
  const {collectVersions} = await load('server/versions-read-model.mjs');
  const {readCleanupHistory} = await load('server/cleanup-history.mjs');
  const f = versionsFixture(t);
  const good = cleanupRun(f.root, 'good', 100, 1);
  const reviewHash = 'a'.repeat(64);
  for (const [name, actions] of [['broken-null', [null]], ['broken-array', [[]]], ['broken-text', ['x']]]) {
    const run = path.join(f.root, 'cleanup', 'runs', name);
    fs.mkdirSync(path.join(run, 'backup'), {recursive: true});
    fs.writeFileSync(path.join(run, 'journal.json'), JSON.stringify({version: 1, reviewHash, status: 'done', entries: []}));
    fs.writeFileSync(path.join(run, 'backup', 'preview.json'), JSON.stringify({version: 1, reviewHash, actions}));
  }
  const legacy = path.join(f.root, 'cleanup', 'runs', 'legacy-ok');
  fs.mkdirSync(path.join(legacy, 'backup'), {recursive: true});
  fs.writeFileSync(path.join(legacy, 'journal.json'), JSON.stringify({version: 1, reviewHash, status: 'done', entries: []}));
  fs.writeFileSync(path.join(legacy, 'backup', 'preview.json'), JSON.stringify({version: 1, reviewHash,
    actions: [{class: 'run', path: 'runs/a.json', id: 'a'}, {class: 'run', path: 'runs/b.json', id: 'b'}]}));
  const before = treeHash(f.root);
  const {backups} = collectVersions(f.trusted);
  assert.equal(treeHash(f.root), before);
  assert.equal(backups.reason, null);
  assert.deepEqual(backups.value.map(item => item.id).sort(), ['good', 'legacy-ok']);
  assert.equal(backups.value.find(item => item.id === 'good').path, good);
  assert.equal(backups.value.find(item => item.id === 'legacy-ok').itemCount, 2);
  assert.deepEqual(readCleanupHistory(f.root).map(item => item.id).sort(), ['good', 'legacy-ok']);
});

test('回退判定看完整历史：早期一条 update 之后有 20 条以上 rollback 时仍可回退，展示仍限 20 条', async t => {
  const {collectVersions} = await load('server/versions-read-model.mjs');
  const f = versionsFixture(t);
  const previous = 'b'.repeat(40);
  fs.writeFileSync(path.join(f.root, 'current-plugin.json'), JSON.stringify({v: 1, pluginRoot: f.pluginRoot, commit}));
  const rows = [{at: new Date(0).toISOString(), action: 'update', fromCommit: previous, toCommit: commit}];
  for (let index = 1; index <= 20; index++) {
    rows.push({at: new Date(index * 1000).toISOString(), action: 'rollback', fromCommit: commit, toCommit: previous});
  }
  fs.writeFileSync(path.join(f.root, 'hot-update-history.json'), JSON.stringify(rows));
  const view = collectVersions(f.trusted);
  assert.equal(view.hotUpgradeReady, true);
  assert.equal(view.history.value.length, 20);
  assert.ok(view.history.value.every(entry => entry.action === 'rollback'));
  assert.deepEqual(view.rollback, {value: 'available', reason: null});
  fs.writeFileSync(path.join(f.root, 'hot-update-history.json'), JSON.stringify(rows.slice(1)));
  assert.deepEqual(collectVersions(f.trusted).rollback, {value: null, reason: 'ROLLBACK_UNDETERMINED'});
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
