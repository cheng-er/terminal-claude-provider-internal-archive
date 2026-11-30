import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire, registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const stageDir = path.join(repoRoot, 'stage/terminal-chat');
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const modules = new Map(['@getpaseo/plugin', 'zod'].map(key => [key, pathToFileURL(require.resolve(key)).href]));
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (modules.has(specifier)) return {url: modules.get(specifier), shortCircuit: true};
    try {
      return next(specifier, context);
    } catch (error) {
      if (specifier.startsWith('.') && !path.extname(specifier)) return next(specifier + '.ts', context);
      throw error;
    }
  },
});

const trustedPathMod = await import(pathToFileURL(path.join(stageDir, 'server/trusted-path.mjs')).href);
const managedContractMod = await import(pathToFileURL(path.join(stageDir, 'managed-contract.mjs')).href);
const adminReadingsMod = await import(pathToFileURL(path.join(stageDir, 'server/admin-readings.mjs')).href);
const hostSettingsMod = await import(pathToFileURL(path.join(stageDir, 'server/host-settings.ts')).href);
const adminContractMod = await import(pathToFileURL(path.join(stageDir, 'shared/admin-contract.ts')).href);
hooks.deregister();

const {assertNoReparsePoint, checkAttributes} = trustedPathMod;
const {MODEL_MANIFEST_ENTRY, readAsarFile, loadInstalledClaudeManifest} = managedContractMod;
const {candidateVersion, collectOverview, productVersionFromVersionInfo, readPaseoInstallVersion} = adminReadingsMod;
const {registerHostSettings} = hostSettingsMod;
const {TESTED_PASEO_VERSIONS} = adminContractMod;

function tempRoot(t, prefix) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  return root;
}

const pad4 = buffer => Buffer.concat([buffer, Buffer.alloc((4 - buffer.length % 4) % 4)]);

function versionNode(key, {value = Buffer.alloc(0), valueLength = value.length, type = 0, children = [], extraTail = Buffer.alloc(0)} = {}) {
  let node = pad4(Buffer.concat([Buffer.alloc(6), Buffer.from(key + '\0', 'utf16le')]));
  node = Buffer.concat([node, value]);
  for (const child of children) node = Buffer.concat([pad4(node), child]);
  if (extraTail.length) node = Buffer.concat([pad4(node), extraTail]);
  node.writeUInt16LE(node.length, 0);
  node.writeUInt16LE(valueLength, 2);
  node.writeUInt16LE(type, 4);
  return node;
}

function versionString(key, text) {
  return versionNode(key, {value: Buffer.from(text + '\0', 'utf16le'), valueLength: text.length + 1, type: 1});
}

function makeVersionInfo(tables, {signature = 0xFEEF04BD, rootTail = Buffer.alloc(0), stringFileInfoTail = Buffer.alloc(0)} = {}) {
  const fixed = Buffer.alloc(52);
  fixed.writeUInt32LE(signature, 0);
  fixed.writeUInt32LE(0x10000, 4);
  const stringFileInfo = versionNode('StringFileInfo', {type: 1, children: tables, extraTail: stringFileInfoTail});
  return versionNode('VS_VERSION_INFO', {value: fixed, children: [stringFileInfo], extraTail: rootTail});
}

function fakeExecutable(info, {magic = 0x20b} = {}) {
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
  directory.writeUInt32LE(16, 16);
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
  head.writeUInt32LE(address, counts + 4 + 16);
  head.writeUInt32LE(section.length, counts + 4 + 20);
  const table = optional + optionalSize;
  head.write('.rsrc', table, 'latin1');
  head.writeUInt32LE(section.length, table + 8);
  head.writeUInt32LE(address, table + 12);
  head.writeUInt32LE(section.length, table + 16);
  head.writeUInt32LE(4096, table + 20);
  return Buffer.concat([head, section]);
}

function buildAsar(files) {
  const root = {files: {}}, chunks = [];
  let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const parts = name.replace(/^\/+/, '').split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      node.files[parts[i]] ??= {files: {}};
      node = node.files[parts[i]];
    }
    node.files[parts.at(-1)] = {
      size: bytes.length,
      offset: String(offset),
      integrity: {algorithm: 'SHA256', hash: createHash('sha256').update(bytes).digest('hex')},
    };
    chunks.push(bytes);
    offset += bytes.length;
  }
  const json = Buffer.from(JSON.stringify(root));
  const jsonBytes = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 0x20)]);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(jsonBytes.length + 8, 4);
  header.writeUInt32LE(jsonBytes.length + 4, 8);
  header.writeUInt32LE(jsonBytes.length, 12);
  return Buffer.concat([header, jsonBytes, ...chunks]);
}

test('M4-1 trusted-path: single transient change retries and succeeds; persistent change or null snapshot fails closed with TRUSTED_ROOTS_LINK', t => {
  const file = 'C:\\m4-tp-unit\\dir\\runtime.json';

  const storeRecover = new Map();
  let tick = 0;
  let checks = 0;
  const statRecover = entry => {
    if (entry.toLowerCase().endsWith('runtime.json') && tick === 1) {
      return {dev: 1n, ino: 2n, mtimeNs: 20n, ctimeNs: 20n};
    }
    return {dev: 1n, ino: 2n, mtimeNs: 10n, ctimeNs: 10n};
  };
  assertNoReparsePoint(file, {
    store: storeRecover,
    stat: statRecover,
    check: () => {
      checks++;
      if (checks === 1) tick = 1;
    },
  });
  assert.equal(checks, 2);
  assert.ok(storeRecover.size > 0);
  assertNoReparsePoint(file, {store: storeRecover, stat: statRecover, check: () => { checks++; }});
  assert.equal(checks, 2);

  const storeAlwaysChanging = new Map();
  let seq = 0n;
  let alwaysChecks = 0;
  assert.throws(() => assertNoReparsePoint(file, {
    store: storeAlwaysChanging,
    stat: () => ({dev: 1n, ino: 10n, mtimeNs: ++seq, ctimeNs: seq}),
    check: () => { alwaysChecks++; },
  }), /TRUSTED_ROOTS_LINK/);
  assert.equal(alwaysChecks, 3);
  assert.equal(storeAlwaysChanging.size, 0);

  const storeMissing = new Map();
  assert.throws(() => assertNoReparsePoint(file, {
    store: storeMissing,
    stat: () => null,
    check: () => {},
  }), /TRUSTED_ROOTS_LINK/);
  assert.equal(storeMissing.size, 0);

  if (process.platform === 'win32') {
    const runsBase = path.resolve(repoRoot, '../runs/v104-hardening');
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(runsBase, '.tmp-m4-tp-')));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const targetDir = path.join(root, 'target');
    const juncDir = path.join(root, 'junc');
    fs.mkdirSync(targetDir);
    fs.writeFileSync(path.join(targetDir, 'cfg.json'), '{}');
    fs.symlinkSync(targetDir, juncDir, 'junction');
    assertNoReparsePoint(path.join(targetDir, 'cfg.json'), {store: new Map()});
    assert.throws(() => assertNoReparsePoint(path.join(juncDir, 'cfg.json'), {store: new Map()}), /TRUSTED_ROOTS_LINK/);

    const lstatSpy = t.mock.method(fs, 'lstatSync');
    const statSpy = t.mock.method(fs, 'statSync');
    assertNoReparsePoint(path.join(targetDir, 'cfg.json'), {store: new Map()});
    assert.ok(lstatSpy.mock.callCount() > 0, 'defaultStat must call lstatSync');
    assert.equal(statSpy.mock.callCount(), 0, 'defaultStat must not call statSync');
  }
});

test('M4-1b trusted-path: sibling write in ancestor dir during check passes without false positive, while replacing ancestor with Junction fails closed', {skip: process.platform !== 'win32'}, t => {
  const root = tempRoot(t, 'm4-tp-anc-');
  const ancestor = path.join(root, 'ancestor');
  const leaf = path.join(ancestor, 'leaf');
  const cfg = path.join(leaf, 'cfg.json');
  fs.mkdirSync(leaf, {recursive: true});
  fs.writeFileSync(cfg, '{}');

  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const realPsCheck = resolved => {
    const res = spawnSync(ps, ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', checkAttributes], {
      input: resolved, stdio: ['pipe', 'ignore', 'ignore'], timeout: 10000, windowsHide: true,
    });
    if (res.status !== 0) throw Error('TRUSTED_ROOTS_LINK');
  };

  const siblingStore = new Map();
  let siblingChecks = 0;
  const siblingFile = path.join(ancestor, 'sibling.tmp');
  const beforeAnc = fs.lstatSync(ancestor, {bigint: true});
  assertNoReparsePoint(cfg, {
    store: siblingStore,
    check: resolved => {
      siblingChecks++;
      realPsCheck(resolved);
      fs.writeFileSync(siblingFile, 'mutated');
    },
  });
  const afterAnc = fs.lstatSync(ancestor, {bigint: true});
  assert.notEqual(afterAnc.mtimeNs, beforeAnc.mtimeNs);
  assert.equal(siblingChecks, 1);
  assert.ok(siblingStore.size > 0);
  assertNoReparsePoint(cfg, {store: siblingStore, check: () => { siblingChecks++; }});
  assert.equal(siblingChecks, 1);

  const swapTarget = path.join(root, 'swap-target');
  const victim = path.join(root, 'victim');
  const victimLeaf = path.join(victim, 'leaf');
  const victimCfg = path.join(victimLeaf, 'cfg.json');
  fs.mkdirSync(path.join(swapTarget, 'leaf'), {recursive: true});
  fs.writeFileSync(path.join(swapTarget, 'leaf', 'cfg.json'), '{}');
  fs.mkdirSync(victimLeaf, {recursive: true});
  fs.writeFileSync(victimCfg, '{}');

  const victimStore = new Map();
  let junctionChecks = 0;
  assert.throws(() => assertNoReparsePoint(victimCfg, {
    store: victimStore,
    check: resolved => {
      junctionChecks++;
      realPsCheck(resolved);
      fs.rmSync(victim, {recursive: true, force: true});
      fs.symlinkSync(swapTarget, victim, 'junction');
    },
  }), /TRUSTED_ROOTS_LINK/);
  assert.equal(junctionChecks, 1);
  assert.equal(victimStore.size, 0);
});

test('M4-2 managed-contract: readAsarFile handles short reads, rejects premature EOF, enforces FD/noAsar guard, and forwards execPath/env', t => {
  const root = tempRoot(t, 'm4-asar-');
  const install = path.join(root, 'Paseo');
  const resources = path.join(install, 'resources');
  fs.mkdirSync(resources, {recursive: true});
  const asarFile = path.join(resources, 'app.asar');
  const manifestSource = 'export function getClaudeManifestModels(){return [{provider:"claude",id:"claude-sonnet-4",label:"Sonnet",description:"d",defaultThinkingOptionId:"high",thinkingOptions:[{id:"high",label:"High"}]}];}';
  fs.writeFileSync(asarFile, buildAsar({
    [MODEL_MANIFEST_ENTRY]: manifestSource,
    '/package.json': JSON.stringify({version: '0.18.2'}),
  }));

  const origReadSync = fs.readSync;
  const origLstatSync = fs.lstatSync;
  const origOpenSync = fs.openSync;
  const observedNoAsar = [];

  t.mock.method(fs, 'lstatSync', function (target, ...rest) {
    if (typeof target === 'string' && /\.asar$/i.test(target)) observedNoAsar.push(['lstat', process.noAsar]);
    return origLstatSync.call(this, target, ...rest);
  });
  t.mock.method(fs, 'openSync', function (target, ...rest) {
    if (typeof target === 'string' && /\.asar$/i.test(target)) observedNoAsar.push(['open', process.noAsar]);
    return origOpenSync.call(this, target, ...rest);
  });
  t.mock.method(fs, 'readSync', function (fd, buffer, offset, length, position) {
    observedNoAsar.push(['read', process.noAsar]);
    const chunk = Math.min(length, 5);
    return origReadSync.call(this, fd, buffer, offset, chunk, position);
  });

  delete process.noAsar;
  assert.equal('noAsar' in process, false);
  const bytes = readAsarFile(asarFile, MODEL_MANIFEST_ENTRY);
  assert.equal(bytes.toString('utf8'), manifestSource);
  assert.equal('noAsar' in process, false);
  assert.ok(observedNoAsar.length > 0 && observedNoAsar.every(([, val]) => val === true));

  process.noAsar = false;
  let readCalls = 0;
  t.mock.restoreAll();
  t.mock.method(fs, 'readSync', function (fd, buffer, offset, length, position) {
    readCalls++;
    if (readCalls === 2) return 0;
    return origReadSync.call(this, fd, buffer, offset, Math.min(length, 4), position);
  });
  assert.throws(() => readAsarFile(asarFile, MODEL_MANIFEST_ENTRY), error => error?.code === 'MODEL_CATALOG_ASAR_INVALID');
  assert.equal(process.noAsar, false);
  delete process.noAsar;
  t.mock.restoreAll();

  if (process.platform === 'win32') {
    const hardlinked = path.join(resources, 'hardlink.asar');
    fs.linkSync(asarFile, hardlinked);
    assert.throws(() => readAsarFile(hardlinked, MODEL_MANIFEST_ENTRY), error => error?.code === 'MODEL_CATALOG_ASAR_INVALID');
    fs.unlinkSync(hardlinked);
  }

  let spawned = null;
  const injectedExec = 'C:\\Trusted\\Node\\node.exe';
  const injectedEnv = {CUSTOM_PASEO_VAR: 'm4-ok'};
  const loaded = loadInstalledClaudeManifest({
    installRoot: install,
    claudeVersion: '2.1.331',
    execPath: injectedExec,
    env: injectedEnv,
    spawn(cmd, args, options) {
      spawned = {cmd, args, options};
      return {
        status: 0,
        stdout: JSON.stringify({
          ok: true,
          all: [{provider: 'claude', id: 'claude-m4', label: 'M4', description: 'M4', defaultThinkingOptionId: 'high', thinkingOptions: [{id: 'high', label: 'High'}]}],
          visible: [{provider: 'claude', id: 'claude-m4', label: 'M4', description: 'M4', defaultThinkingOptionId: 'high', thinkingOptions: [{id: 'high', label: 'High'}]}],
        }),
      };
    },
  });
  assert.equal(loaded.paseoVersion, '0.18.2');
  assert.equal(spawned.cmd, injectedExec);
  assert.equal(spawned.options.windowsHide, true);
  assert.equal(spawned.options.env.CUSTOM_PASEO_VAR, 'm4-ok');
  assert.equal(spawned.options.env.ELECTRON_RUN_AS_NODE, '1');
});

test('M4-3 PATH canonicalization: Junction/casing candidates match consistently while outside PATH, symlinks, and protected roots fail; hardlinks remain readable', {skip: process.platform !== 'win32'}, async t => {
  const root = tempRoot(t, 'm4-path-');
  const realBin = path.join(root, 'NvmStore', 'v22.11.0');
  const juncBin = path.join(root, 'nvm-current');
  const outsideBin = path.join(root, 'outside');
  const protectedDir = path.join(root, 'ProtectedRoot');
  const protectedJunc = path.join(root, 'prot-junc');
  fs.mkdirSync(realBin, {recursive: true});
  fs.mkdirSync(outsideBin, {recursive: true});
  fs.mkdirSync(protectedDir, {recursive: true});
  fs.symlinkSync(realBin, juncBin, 'junction');
  fs.symlinkSync(protectedDir, protectedJunc, 'junction');

  const claudeExe = path.join(realBin, 'claude.exe');
  fs.writeFileSync(claudeExe, 'fixture');
  fs.writeFileSync(path.join(realBin, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.331'}));

  const hardlinked = path.join(realBin, 'claude-hard.exe');
  fs.linkSync(claudeExe, hardlinked);

  const outsideExe = path.join(outsideBin, 'claude.exe');
  fs.writeFileSync(outsideExe, 'fixture');
  fs.writeFileSync(path.join(outsideBin, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.331'}));

  const protExe = path.join(protectedDir, 'claude.exe');
  fs.writeFileSync(protExe, 'fixture');
  fs.writeFileSync(path.join(protectedDir, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.331'}));

  const symlinkCmd = path.join(realBin, 'claude.cmd');
  fs.symlinkSync(outsideExe, symlinkCmd, 'file');

  assert.equal(fs.lstatSync(claudeExe).nlink, 2);
  assert.deepEqual(candidateVersion(claudeExe, [juncBin], [protectedDir]), {version: '2.1.331', reason: null});
  assert.deepEqual(candidateVersion(hardlinked, [juncBin], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
  assert.deepEqual(candidateVersion(path.join(juncBin, 'CLAUDE.EXE'), [realBin.toUpperCase()], [protectedDir]), {version: '2.1.331', reason: null});
  assert.deepEqual(candidateVersion(outsideExe, [juncBin], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
  assert.deepEqual(candidateVersion(symlinkCmd, [juncBin], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
  assert.deepEqual(candidateVersion(protExe, [protectedJunc], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
  assert.deepEqual(candidateVersion(path.join(protectedJunc, 'claude.exe'), [protectedJunc], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});

  const handlers = new Map();
  const prevPath = process.env.PATH;
  process.env.PATH = `${juncBin};${realBin.toUpperCase()};${protectedJunc}`;
  try {
    registerHostSettings(
      {registerSettings: () => ({read: async () => ({status: 'ready', revision: 'r1', values: {}})}), handle(rpc, cb) {handlers.set(rpc.name, cb);}},
      {homeDirectory: root, protectedRoots: [protectedDir]},
    );
    const res = await handlers.get('settings.runtime.candidates')({}, {});
    const claudeCandidates = res.candidates.filter(item => item.field === 'claudePath');
    assert.deepEqual(claudeCandidates.map(item => item.value), [claudeExe]);
  } finally {
    process.env.PATH = prevPath;
  }
});

test('M4-R1 extended UNC and plain UNC behave identically in host-settings PATH/protectedRoots and admin-readings', {skip: process.platform !== 'win32'}, async t => {
  const root = tempRoot(t, 'm4-r1-unc-');
  const realBin = path.join(root, 'unc-bin');
  const protectedDir = path.join(root, 'unc-prot');
  fs.mkdirSync(realBin, {recursive: true});
  fs.mkdirSync(protectedDir, {recursive: true});

  const claudeExe = path.join(realBin, 'claude.exe');
  fs.writeFileSync(claudeExe, 'fixture');
  fs.writeFileSync(path.join(realBin, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.331'}));

  const plainUnc = String.raw`\\m4-r1-host.invalid\share\bin`;
  const extUnc = String.raw`\\?\UNC\m4-r1-host.invalid\share\bin`;
  const extPrefix = String.raw`\\?` + '\\';
  const extDrive = extPrefix + realBin;
  const extProt = extPrefix + protectedDir;
  const origRealpathNative = fs.realpathSync.native;
  const mapped = new Map([
    [plainUnc.toLowerCase(), realBin],
    [extUnc.toLowerCase(), realBin],
    [path.join(plainUnc, 'claude.exe').toLowerCase(), claudeExe],
    [path.join(extUnc, 'claude.exe').toLowerCase(), claudeExe],
  ]);
  t.mock.method(fs.realpathSync, 'native', function (target, ...rest) {
    const hit = typeof target === 'string' ? mapped.get(target.toLowerCase()) : undefined;
    return hit ?? origRealpathNative.call(this, target, ...rest);
  });

  const prevPath = process.env.PATH;
  try {
    const queryHost = async (pathVal, roots) => {
      process.env.PATH = pathVal;
      const handlers = new Map();
      const handle = registerHostSettings(
        {registerSettings: () => ({read: async () => ({status: 'ready', revision: 'r1', values: {}})}), handle(rpc, cb) {handlers.set(rpc.name, cb);}},
        {homeDirectory: root, protectedRoots: roots},
      );
      const res = await handlers.get('settings.runtime.candidates')({}, {});
      return {available: handle.available, status: res.status, claude: res.candidates.filter(c => c.field === 'claudePath').map(c => c.value)};
    };

    const fromPlain = await queryHost(plainUnc, [protectedDir]);
    const fromExtUnc = await queryHost(extUnc, [protectedDir]);
    const fromExtDrive = await queryHost(extDrive, [protectedDir]);
    const withExtProt = await queryHost(realBin, [extProt]);
    assert.deepEqual(fromPlain, {available: true, status: 'ok', claude: [claudeExe]});
    assert.deepEqual(fromExtUnc, fromPlain);
    assert.deepEqual(fromExtDrive, fromPlain);
    assert.deepEqual(withExtProt, {available: true, status: 'ok', claude: [claudeExe]});

    const protBlocked = await queryHost(realBin, [extPrefix + realBin]);
    assert.equal(protBlocked.available, true);
    assert.deepEqual(protBlocked.claude, []);

    assert.deepEqual(candidateVersion(claudeExe, [plainUnc], [protectedDir]), {version: '2.1.331', reason: null});
    assert.deepEqual(candidateVersion(claudeExe, [extUnc], [protectedDir]), {version: '2.1.331', reason: null});
    assert.deepEqual(candidateVersion(claudeExe, [extDrive], [extProt]), {version: '2.1.331', reason: null});
    assert.deepEqual(candidateVersion(claudeExe, [extUnc], [extPrefix + realBin]), {version: null, reason: 'VERSION_UNAVAILABLE'});
  } finally {
    process.env.PATH = prevPath;
  }
});

test('M4-R2 admin-readings rejects drive-root-relative \\dir and drive-relative C:dir in both entries and selected', {skip: process.platform !== 'win32'}, t => {
  const root = tempRoot(t, 'm4-r2-rel-');
  const binDir = path.join(root, 'bin');
  const protectedDir = path.join(root, 'prot');
  fs.mkdirSync(binDir, {recursive: true});
  fs.mkdirSync(protectedDir, {recursive: true});
  const claudeExe = path.join(binDir, 'claude.exe');
  fs.writeFileSync(claudeExe, 'fixture');
  fs.writeFileSync(path.join(binDir, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.331'}));

  const parsed = path.parse(binDir);
  const drive = parsed.root.slice(0, 2);
  const rootRelativeDir = '\\' + binDir.slice(parsed.root.length);
  const driveRelativeDir = drive + binDir.slice(parsed.root.length);
  const rootRelativeExe = path.join(rootRelativeDir, 'claude.exe');
  const driveRelativeExe = path.join(driveRelativeDir, 'claude.exe');

  const prevCwd = process.cwd();
  process.chdir(parsed.root);
  try {
    assert.deepEqual(candidateVersion(claudeExe, [rootRelativeDir], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
    assert.deepEqual(candidateVersion(claudeExe, [driveRelativeDir], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
    assert.deepEqual(candidateVersion(rootRelativeExe, [binDir], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
    assert.deepEqual(candidateVersion(driveRelativeExe, [binDir], [protectedDir]), {version: null, reason: 'VERSION_UNAVAILABLE'});
    assert.deepEqual(candidateVersion(claudeExe, [binDir], [protectedDir]), {version: '2.1.331', reason: null});
  } finally {
    process.chdir(prevCwd);
  }
});

test('M4-4 PE VS_VERSION_INFO: skips empty/non-semver localized StringTables, accepts 1-3 zero tail padding bytes, rejects non-zero/4+ zero/overrun', t => {
  const emptyFirst = versionNode('040704b0', {type: 1, children: [versionString('ProductVersion', '')]});
  const textFirst = versionNode('080404b0', {type: 1, children: [versionString('ProductVersion', '测试版')]});
  const validSecond = versionNode('040904b0', {type: 1, children: [versionString('ProductVersion', '0.18.2.0')]});
  const validAligned = versionNode('040904b0', {type: 1, children: [versionString('ProductVersion', '10.18.2.0')]});

  assert.equal(productVersionFromVersionInfo(makeVersionInfo([emptyFirst, validSecond])), '0.18.2');
  assert.equal(productVersionFromVersionInfo(makeVersionInfo([textFirst, validSecond])), '0.18.2');

  for (const padLen of [1, 2, 3]) {
    const paddedRoot = makeVersionInfo([validAligned], {rootTail: Buffer.alloc(padLen, 0)});
    assert.equal(productVersionFromVersionInfo(paddedRoot), '10.18.2', `rootTail=${padLen}`);
    const paddedInfo = makeVersionInfo([validAligned], {stringFileInfoTail: Buffer.alloc(padLen, 0)});
    assert.equal(productVersionFromVersionInfo(paddedInfo), '10.18.2', `stringFileInfoTail=${padLen}`);
  }

  assert.equal(productVersionFromVersionInfo(makeVersionInfo([validAligned], {rootTail: Buffer.from([0x00, 0x01])})), null);
  assert.equal(productVersionFromVersionInfo(makeVersionInfo([validAligned], {stringFileInfoTail: Buffer.from([0xff])})), null);
  assert.equal(productVersionFromVersionInfo(makeVersionInfo([validAligned], {rootTail: Buffer.alloc(4, 0)})), null);
  assert.equal(productVersionFromVersionInfo(makeVersionInfo([validAligned], {stringFileInfoTail: Buffer.alloc(4, 0)})), null);

  const unalignedNode = (key, {value = Buffer.alloc(0), valueLength = value.length, type = 0, children = [], rawTail = Buffer.alloc(0)} = {}) => {
    let node = pad4(Buffer.concat([Buffer.alloc(6), Buffer.from(key + '\0', 'utf16le')]));
    node = Buffer.concat([node, value]);
    for (const child of children) node = Buffer.concat([pad4(node), child]);
    node = Buffer.concat([node, rawTail]);
    node.writeUInt16LE(node.length, 0);
    node.writeUInt16LE(valueLength, 2);
    node.writeUInt16LE(type, 4);
    return node;
  };
  assert.equal(validSecond.length % 4, 2);
  for (let totalZero = 0; totalZero <= 6; totalZero++) {
    const tail = Buffer.alloc(totalZero, 0);
    const tableInfo = unalignedNode('StringFileInfo', {type: 1, children: [validSecond], rawTail: tail});
    const fixed = Buffer.alloc(52);
    fixed.writeUInt32LE(0xFEEF04BD, 0);
    fixed.writeUInt32LE(0x10000, 4);
    const rootBlock = unalignedNode('VS_VERSION_INFO', {value: fixed, children: [tableInfo]});
    const expected = totalZero <= 3 ? '0.18.2' : null;
    assert.equal(productVersionFromVersionInfo(rootBlock), expected, `unaligned stringFileInfo totalZero=${totalZero}`);

    const cleanSfi = unalignedNode('StringFileInfo', {type: 1, children: [validSecond]});
    assert.equal(cleanSfi.length % 4, 2);
    const rootPadded = unalignedNode('VS_VERSION_INFO', {value: fixed, children: [cleanSfi], rawTail: tail});
    assert.equal(productVersionFromVersionInfo(rootPadded), expected, `unaligned root totalZero=${totalZero}`);
  }

  const root = tempRoot(t, 'm4-pe-');
  const install = path.join(root, 'Paseo');
  fs.mkdirSync(install);
  fs.writeFileSync(path.join(install, 'Paseo.exe'), fakeExecutable(makeVersionInfo([emptyFirst, textFirst, validAligned], {rootTail: Buffer.alloc(2, 0)})));
  assert.equal(readPaseoInstallVersion(install), '10.18.2');
});

test('M4-5 Paseo 0.18.2 is in TESTED_PASEO_VERSIONS and overview marks 0.18.2 as tested and ok', t => {
  assert.equal(TESTED_PASEO_VERSIONS.includes('0.18.2'), true);
  const root = tempRoot(t, 'm4-0182-');
  const registry = path.join(root, 'registry');
  const install = path.join(root, 'Paseo');
  const claudeDir = path.join(root, 'claude');
  fs.mkdirSync(path.join(registry, 'managed'), {recursive: true});
  fs.mkdirSync(install);
  fs.mkdirSync(claudeDir);
  const claudePath = path.join(claudeDir, 'claude.exe');
  fs.writeFileSync(claudePath, 'fixture');
  fs.writeFileSync(path.join(claudeDir, 'package.json'), JSON.stringify({name: '@anthropic-ai/claude-code', version: '2.1.331'}));
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  fs.writeFileSync(runtimeFile, JSON.stringify({claudePath, claudeMinVersion: '2.1.0', paseoInstallRoot: install}));
  fs.writeFileSync(path.join(registry, 'coordinator.lock'), JSON.stringify({pid: process.pid, token: 'm4', startedAt: new Date(Date.now() - 5000).toISOString()}));
  const validTable = versionNode('040904b0', {type: 1, children: [versionString('ProductVersion', '0.18.2.0')]});
  fs.writeFileSync(path.join(install, 'Paseo.exe'), fakeExecutable(makeVersionInfo([validTable])));
  const trusted = {registry, runtimeFile, pluginRoot: path.join(root, 'plugin'), protectedRoots: [path.join(root, 'private'), registry, root]};
  const version = readPaseoInstallVersion(install);
  assert.equal(version, '0.18.2');
  const overview = collectOverview(trusted, version, true);
  assert.deepEqual(overview.paseo, {version: '0.18.2', tested: true});
  assert.deepEqual(overview.reasons, []);
  assert.equal(overview.status, 'ok');
});
