import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const stageDir = path.join(repoRoot, 'stage/terminal-chat');
const fixtureBase = fs.existsSync('D:\\CCSwitch\\tmp') ? 'D:\\CCSwitch\\tmp' : os.tmpdir();
const {stagePlugin} = await import(pathToFileURL(path.join(stageDir, 'tools/stage-plugin.mjs')).href);
const {writeTrustedRootsLocator} = await import(pathToFileURL(path.join(repoRoot, 'deploy/write-trusted-roots.mjs')).href);

const deps = createRequire(path.join(repoRoot, 'deploy/plugin-p1/package.json'));
const externalApis = new Map([
  '@getpaseo/plugin',
  '@getpaseo/plugin/server/acp',
  '@getpaseo/plugin/server/provider',
  'zod',
].map(key => [key, pathToFileURL(deps.resolve(key)).href]));

const realCp = createRequire(import.meta.url)('node:child_process');
let spawnSyncObserver = null;
const cpWrapperSource = `
import {createRequire} from 'node:module';
const cp = createRequire(${JSON.stringify(import.meta.url)})('node:child_process');
export const spawnSync = (...args) => globalThis.__hsSpawnSyncObserver ? globalThis.__hsSpawnSyncObserver(cp.spawnSync, ...args) : cp.spawnSync(...args);
export const spawn = cp.spawn;
export const execFile = cp.execFile;
export const execFileSync = cp.execFileSync;
export const exec = cp.exec;
export const execSync = cp.execSync;
export const fork = cp.fork;
export default new Proxy(cp, {
  get(target, prop, receiver) {
    if (prop === 'spawnSync') return spawnSync;
    return Reflect.get(target, prop, receiver);
  },
});
`;

globalThis.__hsSpawnSyncObserver = (orig, ...args) => {
  if (spawnSyncObserver) return spawnSyncObserver(orig, ...args);
  return orig(...args);
};

let caseSeq = 0;
let activeLocatorFile = null;
let overrideTrustedRuntime = null;

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (externalApis.has(specifier)) {
      return {url: externalApis.get(specifier), shortCircuit: true};
    }
    if (specifier === 'node:child_process' && context.parentURL?.includes('trusted-path.mjs')) {
      return {url: 'hs-cp:///node-child-process', shortCircuit: true};
    }
    if (context.parentURL?.startsWith('file:')) {
      const parentUrl = new URL(context.parentURL);
      const search = parentUrl.search;
      if (specifier === './server/host-settings') {
        return {url: 'data:text/javascript,export%20function%20registerHostSettings()%7B%7D', shortCircuit: true};
      }
      if (specifier === './server/trusted-bootstrap') {
        if (overrideTrustedRuntime && search.includes('override=1')) {
          return {
            url: `data:text/javascript,${encodeURIComponent(
              `export const runtime={protectedRoots:[]};export const resolveTrustedRuntime=()=>globalThis.__hsOverrideTrustedRuntime();`,
            )}`,
            shortCircuit: true,
          };
        }
        return {
          url: pathToFileURL(path.join(stageDir, 'server/trusted-bootstrap.ts')).href + search,
          shortCircuit: true,
        };
      }
      if (specifier === './trusted-roots-location') {
        return {
          url: `data:text/javascript,${encodeURIComponent(
            `export const description = ${JSON.stringify(activeLocatorFile)};`,
          )}`,
          shortCircuit: true,
        };
      }
      if (specifier === '../shared/settings-contract') {
        return {
          url: pathToFileURL(path.join(stageDir, 'shared/settings-contract.ts')).href,
          shortCircuit: true,
        };
      }
      if (specifier === './trusted-path.mjs' && search) {
        return {
          url: pathToFileURL(path.join(stageDir, 'server/trusted-path.mjs')).href + search,
          shortCircuit: true,
        };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'hs-cp:///node-child-process') {
      return {format: 'module', source: cpWrapperSource, shortCircuit: true};
    }
    return next(url, context);
  },
});

async function loadTrustedPath(tag) {
  return import(pathToFileURL(path.join(stageDir, 'server/trusted-path.mjs')).href + `?unit=${tag}`);
}

async function until(fn, label) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const found = fn();
    if (found) return found;
    await delay(20);
  }
  assert.fail(label);
}

async function createProviderFixture(t, {available = true, runtimeSubdir = null, customRuntimeOverride = null, coldCache = false} = {}) {
  const id = ++caseSeq;
  const root = await fsp.mkdtemp(path.join(fixtureBase, 'hs-cache-'));
  const plugin = path.join(root, 'plugin');
  const registryParent = runtimeSubdir ? path.join(root, runtimeSubdir) : root;
  const registry = path.join(registryParent, 'registry');
  const stateRoot = path.join(root, 'state');
  const certRoot = path.join(root, 'cert');
  const privateRoot = path.join(root, 'private');
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  const bridgeScript = path.join(root, 'fixture-bridge.mjs');

  await fsp.mkdir(registry, {recursive:true});
  await fsp.writeFile(bridgeScript, `
    import readline from 'node:readline';
    const send = row => console.log(JSON.stringify({jsonrpc: '2.0', ...row}));
    const rl = readline.createInterface({input: process.stdin});
    rl.on('line', line => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') {
        send({id: m.id, result: {protocolVersion: 1, agentCapabilities: {loadSession: true, promptCapabilities: {image: true}}}});
      } else if (m.method === 'session/new') {
        send({id: m.id, result: {sessionId: 'native-' + m.id}});
      } else if (m.method === 'session/close') {
        send({id: m.id, result: {}});
      }
    });
  `);

  stagePlugin(stageDir, plugin);
  const runtimeBody = JSON.stringify({
    hiddenTerminal: true,
    managedEnabled: true,
    url: 'ws://127.0.0.1:9',
    registry,
    nativeMcpPrivateRoot: privateRoot,
  });
  await fsp.writeFile(runtimeFile, runtimeBody);
  await writeTrustedRootsLocator(plugin, runtimeFile, {stateRoot, certificateRoot: certRoot});
  const locatorPath = path.join(registry, 'terminal-chat-protected-roots.json');
  if (!available) await fsp.unlink(runtimeFile);

  activeLocatorFile = locatorPath;
  overrideTrustedRuntime = customRuntimeOverride;
  globalThis.__hsOverrideTrustedRuntime = customRuntimeOverride;
  const query = `?case=${id}${customRuntimeOverride ? '&override=1' : ''}`;
  const {default: contribute} = await import(pathToFileURL(path.join(stageDir, 'index.server.ts')).href + query);

  let provider;
  contribute({registerProvider(value) { provider = value; }});
  assert.ok(provider);

  const connection = await provider.connect({
    versions: [1],
    capabilities: ['permission', 'session.configure', 'session.persistence'],
    launch: {command: process.execPath, args: [bridgeScript], env: {...process.env, NODE_OPTIONS: ''}},
  });
  const events = [];
  connection.onEvent(event => events.push(event));

  t.after(async () => {
    spawnSyncObserver = null;
    overrideTrustedRuntime = null;
    delete globalThis.__hsOverrideTrustedRuntime;
    await connection.close();
    await fsp.rm(root, {recursive: true, force: true});
  });

  let psCount = 0;
  spawnSyncObserver = (orig, command, args, options) => {
    if (typeof command === 'string' && /powershell\.exe$/i.test(command)) psCount++;
    return orig(command, args, options);
  };
  if (coldCache) {
    const tp = await import(pathToFileURL(path.join(stageDir, 'server/trusted-path.mjs')).href + `?case=${id}`);
    tp.resetTrustedPathCache?.();
    psCount = 0;
  }

  return {
    root,
    plugin,
    registry,
    registryParent,
    runtimeFile,
    runtimeBody,
    locatorPath,
    provider,
    connection,
    events,
    getPsCount: () => psCount,
    resetPsCount: () => { psCount = 0; },
    async open(requestId, sessionId) {
      await connection.send({
        type: 'session.open',
        requestId,
        sessionId,
        history: 'skip',
        config: {cwd: root, persist: true, mcpServers: {}, settings: {}, env: {}},
      });
    },
    opened: sessionId => until(() => events.find(e => e.type === 'session.ready' && e.sessionId === sessionId), `session ${sessionId} not ready`),
    failed: requestId => until(() => events.find(e => e.type === 'request.failed' && e.requestId === requestId), `request ${requestId} did not fail`),
  };
}

test('first open runs PowerShell 3 times and second open with unchanged roots runs 0 times', async t => {
  const f = await createProviderFixture(t, {coldCache: true});
  await f.open('open-1', 'sid-1');
  await f.opened('sid-1');
  assert.equal(f.getPsCount(), 3);

  f.resetPsCount();
  await f.open('open-2', 'sid-2');
  await f.opened('sid-2');
  assert.equal(f.getPsCount(), 0);
});

test('icacls ACL change on cached directory updates ctimeNs and triggers PowerShell re-check', async t => {
  const f = await createProviderFixture(t, {coldCache: true});
  await f.open('open-1', 'sid-1');
  await f.opened('sid-1');
  assert.equal(f.getPsCount(), 3);

  f.resetPsCount();
  const before = fs.statSync(f.registry, {bigint: true});
  execFileSync('icacls', [f.registry, '/grant', `${process.env.USERNAME}:R`], {stdio: 'ignore', windowsHide: true});
  const after = fs.statSync(f.registry, {bigint: true});
  assert.equal(after.dev, before.dev);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.notEqual(after.ctimeNs, before.ctimeNs);

  await f.open('open-2', 'sid-2');
  await f.opened('sid-2');
  assert.ok(f.getPsCount() > 0, 'expected PowerShell re-check after ACL change');
});

test('mtime change on cached directory triggers PowerShell re-check', async t => {
  const f = await createProviderFixture(t);
  await f.open('open-1', 'sid-1');
  await f.opened('sid-1');
  f.resetPsCount();

  const tempFile = path.join(f.registry, 'touch.tmp');
  await delay(30);
  await fsp.writeFile(tempFile, 'x');
  await fsp.unlink(tempFile);

  await f.open('open-2', 'sid-2');
  await f.opened('sid-2');
  assert.ok(f.getPsCount() > 0, 'expected PowerShell re-check after mtime change');
});

test('replacing directory with same-name new directory (changed ino) triggers re-check', async t => {
  const f = await createProviderFixture(t, {runtimeSubdir: 'sub'});
  await f.open('open-1', 'sid-1');
  await f.opened('sid-1');
  f.resetPsCount();

  const before = fs.statSync(f.registryParent, {bigint: true});
  const savedLocator = await fsp.readFile(f.locatorPath);
  await fsp.rm(f.registryParent, {recursive: true, force: true});
  await fsp.mkdir(f.registry, {recursive: true});
  await fsp.writeFile(f.runtimeFile, f.runtimeBody);
  await fsp.writeFile(f.locatorPath, savedLocator);
  const after = fs.statSync(f.registryParent, {bigint: true});
  assert.notEqual(after.ino, before.ino);

  await f.open('open-2', 'sid-2');
  await f.opened('sid-2');
  assert.ok(f.getPsCount() > 0, 'expected PowerShell re-check after directory replacement');
});

test('ino-only change invalidates trusted-path cache even when dev, mtimeNs and ctimeNs are identical', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('ino-only');
  let currentIno = 100n;
  let checks = 0;
  const store = new Map();
  const stat = () => ({dev: 1n, ino: currentIno, mtimeNs: 200n, ctimeNs: 300n});
  const check = () => { checks++; };

  assertNoReparsePoint('C:\\hs-ino-only\\dir\\file.json', {check, stat, store});
  assert.equal(checks, 1);
  assertNoReparsePoint('C:\\hs-ino-only\\dir\\file.json', {check, stat, store});
  assert.equal(checks, 1);

  currentIno = 101n;
  assertNoReparsePoint('C:\\hs-ino-only\\dir\\file.json', {check, stat, store});
  assert.equal(checks, 2);
});

test('replacing parent directory with junction re-checks and throws TRUSTED_ROOTS_LINK', async t => {
  const root = await fsp.mkdtemp(path.join(fixtureBase, 'hs-junction-'));
  const target = path.join(root, 'target');
  const sub = path.join(root, 'sub');
  const targetFile = path.join(target, 'data.json');
  const subFile = path.join(sub, 'data.json');
  await fsp.mkdir(target);
  await fsp.writeFile(targetFile, '{}');
  await delay(30);
  await fsp.mkdir(sub);
  await fsp.writeFile(subFile, '{}');

  let psCount = 0;
  spawnSyncObserver = (orig, command, args, options) => {
    if (typeof command === 'string' && /powershell\.exe$/i.test(command)) psCount++;
    return orig(command, args, options);
  };
  t.after(async () => {
    spawnSyncObserver = null;
    await fsp.rm(root, {recursive: true, force: true});
  });

  const {assertNoReparsePoint} = await loadTrustedPath('junction-direct');
  assertNoReparsePoint(subFile);
  assert.equal(psCount, 1);

  psCount = 0;
  await fsp.rm(sub, {recursive: true, force: true});
  execFileSync('cmd', ['/c', 'mklink', '/J', sub, target], {stdio: 'ignore', windowsHide: true});
  assert.throws(() => assertNoReparsePoint(subFile), /TRUSTED_ROOTS_LINK/);
  assert.equal(psCount, 1);

  const f = await createProviderFixture(t, {runtimeSubdir: 'sub'});
  await f.open('open-1', 'sid-1');
  await f.opened('sid-1');
  const juncTarget = path.join(f.root, 'junc-target');
  await delay(30);
  await fsp.mkdir(path.join(juncTarget, 'registry'), {recursive: true});
  await fsp.writeFile(path.join(juncTarget, 'registry', 'terminal-chat-runtime.json'), f.runtimeBody);
  await fsp.copyFile(f.locatorPath, path.join(juncTarget, 'registry', 'terminal-chat-protected-roots.json'));
  await fsp.rm(f.registryParent, {recursive: true, force: true});
  execFileSync('cmd', ['/c', 'mklink', '/J', f.registryParent, juncTarget], {stdio: 'ignore', windowsHide: true});
  await f.open('open-2', 'sid-2');
  const failure = await f.failed('open-2');
  assert.equal(failure.error.code, 'TRUSTED_ROOTS_UNAVAILABLE');
});

test('failed check is not cached and re-runs check on subsequent call', async t => {
  const {assertNoReparsePoint} = await loadTrustedPath('fail-nocache');
  let shouldFail = true;
  let checks = 0;
  const store = new Map();
  const stat = () => ({dev: 1n, ino: 500n, mtimeNs: 600n, ctimeNs: 700n});
  const check = () => {
    checks++;
    if (shouldFail) throw Error('TRUSTED_ROOTS_LINK');
  };

  assert.throws(() => assertNoReparsePoint('C:\\hs-fail\\file.json', {check, stat, store}), /TRUSTED_ROOTS_LINK/);
  assert.equal(checks, 1);
  assert.throws(() => assertNoReparsePoint('C:\\hs-fail\\file.json', {check, stat, store}), /TRUSTED_ROOTS_LINK/);
  assert.equal(checks, 2);

  shouldFail = false;
  assertNoReparsePoint('C:\\hs-fail\\file.json', {check, stat, store});
  assert.equal(checks, 3);
  assertNoReparsePoint('C:\\hs-fail\\file.json', {check, stat, store});
  assert.equal(checks, 3);
});

test('status() reports TRUSTED_ROOTS_UNAVAILABLE when resolveTrustedRuntime returns null', async t => {
  const f = await createProviderFixture(t, {available: false});
  assert.equal(typeof f.provider.status, 'function');
  const status = await f.provider.status({});
  assert.deepEqual(status, {
    available: false,
    diagnostic: '受信运行目录不可用（TRUSTED_ROOTS_UNAVAILABLE）',
  });
});

test('status() reports readable error with fixed code when runtimeFile is unreadable or invalid JSON without leaking paths', async t => {
  const runtimeSecret = 'SECRET_TOKEN_SHOULD_NOT_LEAK';
  let custom = null;
  const f = await createProviderFixture(t, {customRuntimeOverride: () => custom});
  custom = {
    pluginRoot: f.plugin,
    runtimeFile: f.runtimeFile,
    registry: f.registry,
    protectedRoots: [],
  };

  await fsp.writeFile(f.runtimeFile, `{invalid ${runtimeSecret}`);
  const badJson = await f.provider.status({});
  assert.equal(badJson.available, false);
  assert.match(badJson.diagnostic, /[A-Z0-9_]{4,}/);
  assert.ok(!badJson.diagnostic.includes(f.runtimeFile));
  assert.ok(!badJson.diagnostic.includes(runtimeSecret));

  await fsp.unlink(f.runtimeFile);
  const missing = await f.provider.status({});
  assert.equal(missing.available, false);
  assert.match(missing.diagnostic, /[A-Z0-9_]{4,}/);
  assert.ok(!missing.diagnostic.includes(f.runtimeFile));
});

test('status() reports missing registry directory with fixed code and no full path', async t => {
  let custom = null;
  const f = await createProviderFixture(t, {customRuntimeOverride: () => custom});
  const missingRegistry = path.join(f.root, 'missing-registry');
  custom = {
    pluginRoot: f.plugin,
    runtimeFile: f.runtimeFile,
    registry: missingRegistry,
    protectedRoots: [],
  };

  const status = await f.provider.status({});
  assert.equal(status.available, false);
  assert.match(status.diagnostic, /[A-Z0-9_]{4,}/);
  assert.ok(!status.diagnostic.includes(missingRegistry));
  assert.ok(!status.diagnostic.includes(f.root));
});

test('status() checks required connect/session.open artifacts under pluginRoot without full path in diagnostic', async t => {
  const f = await createProviderFixture(t);
  const bridgeFile = path.join(f.plugin, 'bridge.mjs');
  const savedBridge = await fsp.readFile(bridgeFile);
  await fsp.unlink(bridgeFile);
  const noBridge = await f.provider.status({});
  assert.equal(noBridge.available, false);
  assert.ok(!noBridge.diagnostic.includes(f.plugin));
  assert.ok(!noBridge.diagnostic.includes(bridgeFile));
  await fsp.writeFile(bridgeFile, savedBridge);

  const bootFile = path.join(f.plugin, 'managed-boot.mjs');
  const savedBoot = await fsp.readFile(bootFile);
  await fsp.unlink(bootFile);
  const noBoot = await f.provider.status({});
  assert.equal(noBoot.available, false);
  assert.ok(!noBoot.diagnostic.includes(f.plugin));
  await fsp.writeFile(bootFile, savedBoot);

  const manifestFile = path.join(f.plugin, 'sdk/manifest.json');
  const savedManifest = await fsp.readFile(manifestFile);
  await fsp.unlink(manifestFile);
  await fsp.mkdir(manifestFile);
  const dirManifest = await f.provider.status({});
  assert.equal(dirManifest.available, false);
  assert.ok(!dirManifest.diagnostic.includes(f.plugin));
  await fsp.rm(manifestFile, {recursive: true, force: true});
  await fsp.writeFile(manifestFile, savedManifest);
});

test('status() returns available true when healthy and second status() triggers 0 PowerShell processes', async t => {
  const f = await createProviderFixture(t, {coldCache: true});
  const s1 = await f.provider.status({});
  assert.equal(s1.available, true);
  assert.equal(s1.diagnostic, '就绪');
  assert.equal(f.getPsCount(), 3);

  f.resetPsCount();
  const s2 = await f.provider.status({});
  assert.deepEqual(s2, {available: true, diagnostic: '就绪'});
  assert.equal(f.getPsCount(), 0);
});
