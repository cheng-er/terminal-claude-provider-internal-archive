import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {openIsolatedEnv} from './isolated-env.mjs';
import {blocked, checkOrdinaryPath, inRoot, requireIsolatedProfile} from './isolated-env-ext.mjs';
import {captureWorldEntries, hashWorldEntries} from './snapshot.mjs';
import {inventoryIdentities, processSnapshot} from './runtime.mjs';
import {compareCreationTimes, isChildProcess, isolationTree, sameProcess} from './process-tree.mjs';
import {powershell, system32} from './windows-runtime.mjs';

const fields = ['dev', 'ino', 'mtimeNs', 'ctimeNs'];

export function cacheObservation(before, after) {
  return [...after].flatMap(([file, stat]) => {
    const old = before.get(file);
    const changed = old ? fields.filter(field => old[field] !== stat[field]) : ['uncached'];
    return changed.length ? [{path: file, changed}] : [];
  });
}

export function hitStatistics(rows) {
  const misses = rows.filter(row => row.miss).length;
  return {calls: rows.length, misses, hitRate: rows.length ? 1 - misses / rows.length : null};
}

export function checkoutEntry(env, checkout, file) {
  const pluginRoot = path.join(env.home, 'plugins/terminal-claude-provider');
  const [installation, ...pluginPath] = path.relative(pluginRoot, checkout).split(path.sep);
  if (!inRoot(pluginRoot, checkout) || !inRoot(env.root, checkout) ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(installation) ||
    pluginPath.join('/') !== 'checkout/stage/terminal-chat') {
    throw blocked('BLOCKED', 'measurement checkout outside installed plugin');
  }
  const entry = path.join(checkout, file);
  if (!inRoot(checkout, entry)) throw blocked('BLOCKED', 'measurement import outside checkout');
  checkOrdinaryPath(entry);
  return entry;
}

const conhost = path.join(system32, 'conhost.exe');

function executableMatches(row, expected) {
  return row?.name?.toLowerCase() === path.basename(expected).toLowerCase() &&
    path.win32.isAbsolute(row.executable ?? '') && path.win32.relative(expected, row.executable) === '';
}

export function checkMeasurementDescendants({processes, samplerPid}, pid, consoleHelpers) {
  const self = processes.find(row => row.pid === pid);
  if (!sameProcess(self, self)) throw blocked('BLOCKED', 'measurement process identity unavailable');
  const row = processes.find(item => item.pid === samplerPid);
  const sampler = executableMatches(row, powershell) && isChildProcess(row, self) ? row : null;
  const children = isolationTree(processes, [self]).filter(item => item.pid !== self.pid && !sameProcess(item, sampler));
  const directParents = [self.pid, sampler?.pid].filter(Boolean);
  if (processes.some(item => directParents.includes(item.parent) && !sameProcess(item, item))) {
    throw blocked('BLOCKED', 'measurement descendant identity unavailable');
  }
  const unexpected = [];
  for (const child of children) {
    const parent = isChildProcess(child, self) ? self : isChildProcess(child, sampler) ? sampler : null;
    if (!parent || !executableMatches(child, conhost)) {
      unexpected.push(child.pid);
      continue;
    }
    const {pid, createdAt, name, executable} = child;
    consoleHelpers.set(pid + '@' + createdAt, {pid, createdAt, name, executable,
      parent: {pid: parent.pid, createdAt: parent.createdAt, executable: parent.executable}});
  }
  if (unexpected.length) throw blocked('BLOCKED', 'measurement descendants remain: ' + unexpected.join(', '));
}

export function verifyMeasurementConsoles(helpers, childEnv, inspect = inventoryIdentities) {
  if (!Array.isArray(helpers)) throw blocked('BLOCKED', 'measurement console evidence unavailable');
  if (!helpers.length) return {checked: 0};
  if (helpers.some(row => !sameProcess(row, row))) throw blocked('BLOCKED', 'measurement console identity unavailable');
  const current = inspect([...new Set(helpers.map(row => row.pid))], childEnv);
  const remaining = helpers.filter(row => current.some(found => found.pid === row.pid &&
    !(compareCreationTimes(found.createdAt, row.createdAt) > 0)));
  if (remaining.length) throw Object.assign(blocked('BLOCKED', 'measurement descendants remain: ' +
    remaining.map(row => row.pid).join(', ')), {evidence: remaining});
  return {checked: helpers.length};
}

export function measurementGuard(env, consoleHelpers) {
  checkMeasurementDescendants(processSnapshot(), process.pid, consoleHelpers);
  const entries = captureWorldEntries({env});
  return hashWorldEntries(Object.fromEntries(Object.entries(entries).filter(([name]) => name.startsWith('home/agents/'))));
}

function metadata(file) {
  const rows = new Map();
  for (let next = path.resolve(file);; next = path.dirname(next)) {
    rows.set(next, fs.statSync(next, {bigint: true}));
    if (next === path.dirname(next)) return rows;
  }
}

async function measure(env, checkout, consoleHelpers) {
  const fromCheckout = file => import(pathToFileURL(checkoutEntry(env, checkout, file)).href);
  const {assertNoReparsePoint, resetTrustedPathCache} = await fromCheckout('server/trusted-path.mjs');
  if (typeof resetTrustedPathCache !== 'function') return {skip: 'HS 未合入'};
  const {description} = await fromCheckout('server/trusted-roots-location.ts');
  if (!inRoot(env.root, description)) throw blocked('BLOCKED', 'trusted roots description outside isolation');
  checkOrdinaryPath(description);
  const windows = [];
  for (const noisy of [false, true]) {
    const before = measurementGuard(env, consoleHelpers);
    const store = new Map();
    const rows = [];
    const started = performance.now();
    let nextWrite = 5_000;
    while (performance.now() - started < 60_000) {
      const at = performance.now();
      if (noisy && at - started >= nextWrite) {
        nextWrite += 5_000;
        const pending = path.join(env.home, '.e2e3-hs.pending');
        const file = path.join(env.home, '.e2e3-hs');
        fs.writeFileSync(pending, 'isolated HS sample\n', {flag: 'wx'});
        fs.renameSync(pending, file);
        fs.unlinkSync(file);
        const list = await env.cli(['plugin', 'ls', '--json'], {timeoutMs: 90_000});
        if (list.status !== 0) throw blocked('E2E_HS_PLUGIN_LIST');
      }
      const changed = cacheObservation(store, metadata(description));
      assertNoReparsePoint(description, {store});
      rows.push({miss: changed.length !== 0, changed, atMs: at - started, durationMs: performance.now() - at});
      await delay(Math.max(0, Math.min(500 - (performance.now() - at), 60_000 - (performance.now() - started))));
    }
    const after = measurementGuard(env, consoleHelpers);
    if (after !== before) throw blocked('BLOCKED', 'agents changed during HS measurement');
    windows.push({noisy, ...hitStatistics(rows), rows});
  }
  return {windows, description, ok: true};
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const consoleHelpers = new Map();
  try {
    const [root, checkout] = process.argv.slice(2);
    requireIsolatedProfile({root});
    const result = await measure(openIsolatedEnv(root), checkout, consoleHelpers);
    console.log(JSON.stringify({...result, consoleHelpers: [...consoleHelpers.values()]}));
  } catch (error) {
    console.log(JSON.stringify({error: {code: error.code, message: error.message}, consoleHelpers: [...consoleHelpers.values()]}));
    process.exitCode = 2;
  }
}
