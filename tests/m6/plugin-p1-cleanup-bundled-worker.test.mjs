import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import vm from 'node:vm';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const stageDir = path.join(repoRoot, 'stage', 'terminal-chat');
const requireFromPlugin = createRequire(path.join(repoRoot, 'deploy', 'plugin-p1', 'package.json'));
const ts = requireFromPlugin('typescript');
const zod = requireFromPlugin('zod');
const paseoPlugin = requireFromPlugin('@getpaseo/plugin');

const packageUrls = new Map(['zod', '@getpaseo/plugin'].map(name => [name, pathToFileURL(requireFromPlugin.resolve(name)).href]));
registerHooks({
  resolve(spec, context, next) {
    if (packageUrls.has(spec)) return {url: packageUrls.get(spec), shortCircuit: true};
    return next(spec, context);
  },
});

const cleanupContract = await import('../../stage/terminal-chat/shared/cleanup-contract.ts');
const cleanupHistory = await import('../../stage/terminal-chat/server/cleanup-history.mjs');
const diagnosticOutlet = await import('../../stage/terminal-chat/server/diagnostic-outlet.ts');

function loadBundledCleanupService() {
  const source = fs.readFileSync(path.join(stageDir, 'server', 'cleanup-service.mjs'), 'utf8');
  const rewritten = source.replace(/\bimport\.meta\b/g, '({})');
  const compiled = ts.transpileModule(rewritten, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true},
  }).outputText;
  const mod = {exports: {}};
  const deps = {
    'node:fs': fs,
    'node:path': path,
    'node:child_process': requireFromPlugin('node:child_process'),
    './diagnostic-outlet.ts': diagnosticOutlet,
    '../shared/cleanup-contract.ts': cleanupContract,
    './cleanup-history.mjs': cleanupHistory,
    zod,
    '@getpaseo/plugin': paseoPlugin,
  };
  const fn = vm.runInThisContext('(function(exports,require,module){' + compiled + '\n})');
  fn(mod.exports, name => {
    assert.ok(Object.hasOwn(deps, name), 'Unexpected require in bundled cleanup-service: ' + name);
    return deps[name];
  }, mod);
  return mod.exports;
}

function makeFixture(t, {pluginRoot = stageDir, includeHome = true} = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-bundled-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const stateRoot = path.join(root, 'state');
  const registry = path.join(stateRoot, 'registry');
  const privateRoot = path.join(stateRoot, 'private');
  const home = path.join(root, 'home');
  const agents = path.join(home, 'agents');
  for (const dir of [registry, privateRoot, path.join(registry, 'intents'), agents]) {
    fs.mkdirSync(dir, {recursive: true});
  }
  fs.writeFileSync(path.join(registry, 'bindings.json'), JSON.stringify({v: 1, bindings: {}}) + '\n');
  fs.writeFileSync(path.join(registry, 'intents', 'stale-bundled.json'), '{}\n');
  const activation = {
    v: 1,
    kind: 'terminal-chat-activation',
    registry,
    installPath: pluginRoot,
    ...(includeHome ? {home} : {}),
  };
  fs.writeFileSync(path.join(stateRoot, 'terminal-chat-activation.json'), JSON.stringify(activation) + '\n');
  return {
    root,
    home,
    registry,
    stateRoot,
    trusted: {pluginRoot, registry, protectedRoots: [privateRoot, registry, stateRoot]},
  };
}

test('bundled CJS cleanup-service resolves maintenance/worker.mjs via trusted.pluginRoot for preview and apply', async t => {
  const bundled = loadBundledCleanupService();
  const fixture = makeFixture(t);
  const handlers = bundled.createCleanupHandlers({resolveRuntime: () => fixture.trusted});
  const preview = await handlers.preview({refresh: true});
  assert.equal(preview.cleanableCount, 1);
  assert.equal(preview.groups.length, 1);
  assert.equal(preview.groups[0].kind, 'stale-intent-conflict');
  const key = preview.groups[0].items[0].key;
  const applied = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: [key]});
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.cleanedCount, 1);
  assert.equal(fs.existsSync(path.join(fixture.registry, 'intents', 'stale-bundled.json')), false);
});

test('bundled CJS cleanup-service fails closed when trusted.pluginRoot lacks an ordinary maintenance/worker.mjs', async t => {
  const bundled = loadBundledCleanupService();
  const emptyPluginRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-missing-worker-')));
  t.after(() => fs.rmSync(emptyPluginRoot, {recursive: true, force: true}));
  const fixture = makeFixture(t, {pluginRoot: emptyPluginRoot});
  const handlers = bundled.createCleanupHandlers({resolveRuntime: () => fixture.trusted});
  await assert.rejects(handlers.preview({refresh: true}), /CLEANUP_PROBE_FAILED/);
  assert.equal(fs.existsSync(path.join(fixture.registry, 'intents', 'stale-bundled.json')), true);

  const symlinkRoot = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cleanup-link-worker-')));
  t.after(() => fs.rmSync(symlinkRoot, {recursive: true, force: true}));
  fs.mkdirSync(path.join(symlinkRoot, 'maintenance'), {recursive: true});
  let linked = false;
  try {
    fs.symlinkSync(path.join(stageDir, 'maintenance', 'worker.mjs'), path.join(symlinkRoot, 'maintenance', 'worker.mjs'), 'file');
    linked = true;
  } catch {
    fs.symlinkSync(path.join(stageDir, 'maintenance'), path.join(symlinkRoot, 'maintenance-link'), 'junction');
  }
  if (linked) {
    const linkFixture = makeFixture(t, {pluginRoot: symlinkRoot});
    const linkHandlers = bundled.createCleanupHandlers({resolveRuntime: () => linkFixture.trusted});
    await assert.rejects(linkHandlers.preview({refresh: true}), /CLEANUP_PROBE_FAILED/);
    assert.equal(fs.existsSync(path.join(linkFixture.registry, 'intents', 'stale-bundled.json')), true);
  }
});

test('bundled CJS spawnCleanupWorker fails closed without pluginRoot or workerPath', async t => {
  const bundled = loadBundledCleanupService();
  const fixture = makeFixture(t);
  const result = await bundled.spawnCleanupWorker({
    op: 'preview',
    registry: fixture.registry,
    agentsRoot: path.join(fixture.home, 'agents'),
  });
  assert.deepEqual(result, {ok: false, code: 'WORKER_FAILED'});
});

test('ui-screenshot CLI parser requires explicit host-root and out-dir and fixture includes activation.home', async t => {
  const sc1 = await import('../../deploy/plugin-p1-e2e/ui-screenshot.mjs');
  assert.equal(typeof sc1.parseCliArgs, 'function', 'ui-screenshot must export parseCliArgs');
  assert.throws(() => sc1.parseCliArgs([]), /host-root|out-dir/i);
  assert.throws(() => sc1.parseCliArgs(['--host-root', 'relative/path', '--out-dir', 'D:/tmp/out']), /absolute/i);
  const parsed = sc1.parseCliArgs(['--host-root', 'D:/tmp/paseo-copy', '--out-dir', 'D:/tmp/shots-out']);
  assert.equal(parsed.hostRoot, path.resolve('D:/tmp/paseo-copy'));
  assert.equal(parsed.outDir, path.resolve('D:/tmp/shots-out'));

  const source = fs.readFileSync(path.join(repoRoot, 'deploy', 'plugin-p1-e2e', 'ui-screenshot.mjs'), 'utf8');
  assert.equal(source.includes('C:\\\\Program Files\\\\Paseo'), false, 'ui-screenshot must not hardcode Program Files Paseo');
  assert.equal(source.includes('runs/p2-int10'), false, 'ui-screenshot must not hardcode runs/p2-int10');
});
