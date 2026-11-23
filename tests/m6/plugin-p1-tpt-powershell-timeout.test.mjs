import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';

const repoRoot = path.resolve(import.meta.dirname, '../..');
const stageDir = path.join(repoRoot, 'stage/terminal-chat');
const trustedPathFile = path.join(stageDir, 'server/trusted-path.mjs');

const cpWrapperSource = `
import {createRequire} from 'node:module';
const cp = createRequire(${JSON.stringify(import.meta.url)})('node:child_process');
export const spawnSync = (...args) => globalThis.__tptSpawnSyncObserver ? globalThis.__tptSpawnSyncObserver(cp.spawnSync, ...args) : cp.spawnSync(...args);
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

globalThis.__tptSpawnSyncObserver = null;

registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'node:child_process' && context.parentURL?.includes('trusted-path.mjs')) {
      return {url: 'tpt-cp:///node-child-process', shortCircuit: true};
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === 'tpt-cp:///node-child-process') {
      return {format: 'module', source: cpWrapperSource, shortCircuit: true};
    }
    return next(url, context);
  },
});

const snapshot = () => ({dev: 1n, ino: 100n, mtimeNs: 200n, ctimeNs: 300n});

const calls = [];

function installScripted(results) {
  calls.length = 0;
  const queue = [...results];
  globalThis.__tptSpawnSyncObserver = (orig, command, args, options) => {
    calls.push({command, args, options});
    if (!queue.length) throw Error('UNEXPECTED_SPAWN');
    return queue.shift();
  };
}

const timeoutResult = () => ({status: null, signal: 'SIGTERM', error: Object.assign(Error('timed out'), {code: 'ETIMEDOUT'})});

async function loadTrustedPath(tag) {
  return import(pathToFileURL(trustedPathFile).href + `?unit=${tag}-${randomUUID()}`);
}

const timeouts = () => calls.map(call => call.options.timeout);

test('T1 first PowerShell timeout then status 0 retries with 5000 then 10000 ms', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t1');
  installScripted([timeoutResult(), {status: 0}]);
  try {
    assertNoReparsePoint('C:\\tpt-t1\\dir\\file.json', {stat: snapshot, store: new Map()});
    assert.equal(calls.length, 2);
    assert.deepEqual(timeouts(), [5000, 10000]);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});

test('T2 three PowerShell timeouts report TRUSTED_ROOTS_LINK after 5000, 10000, 20000 ms', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t2');
  installScripted([timeoutResult(), timeoutResult(), timeoutResult()]);
  try {
    assert.throws(
      () => assertNoReparsePoint('C:\\tpt-t2\\dir\\file.json', {stat: snapshot, store: new Map()}),
      /TRUSTED_ROOTS_LINK/,
    );
    assert.equal(calls.length, 3);
    assert.deepEqual(timeouts(), [5000, 10000, 20000]);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});

test('T3 status 1 without timeout reports TRUSTED_ROOTS_LINK after a single spawn', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t3');
  installScripted([{status: 1}]);
  try {
    assert.throws(
      () => assertNoReparsePoint('C:\\tpt-t3\\dir\\file.json', {stat: snapshot, store: new Map()}),
      /TRUSTED_ROOTS_LINK/,
    );
    assert.equal(calls.length, 1);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});

test('T4 status 0 passes after a single spawn', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t4');
  installScripted([{status: 0}]);
  try {
    assertNoReparsePoint('C:\\tpt-t4\\dir\\file.json', {stat: snapshot, store: new Map()});
    assert.equal(calls.length, 1);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});

test('T5 spawn failure with ENOENT reports TRUSTED_ROOTS_LINK after a single spawn', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t5');
  installScripted([{status: null, error: Object.assign(Error('not found'), {code: 'ENOENT'})}]);
  try {
    assert.throws(
      () => assertNoReparsePoint('C:\\tpt-t5\\dir\\file.json', {stat: snapshot, store: new Map()}),
      /TRUSTED_ROOTS_LINK/,
    );
    assert.equal(calls.length, 1);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});

test('T6 first PowerShell timeout then status 1 reports TRUSTED_ROOTS_LINK after two spawns', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t6');
  installScripted([timeoutResult(), {status: 1}]);
  try {
    assert.throws(
      () => assertNoReparsePoint('C:\\tpt-t6\\dir\\file.json', {stat: snapshot, store: new Map()}),
      /TRUSTED_ROOTS_LINK/,
    );
    assert.equal(calls.length, 2);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});

test('T7 real PowerShell passes a plain temp directory and rejects a junction to it', async t => {
  const {assertNoReparsePoint} = await loadTrustedPath('t7');
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-real-'));
  const target = path.join(base, 'target');
  const link = path.join(base, 'link');
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, 'junction');
  t.after(() => {
    try {
      fs.unlinkSync(link);
    } catch {}
    fs.rmSync(base, {recursive: true, force: true});
  });
  globalThis.__tptSpawnSyncObserver = null;
  assertNoReparsePoint(target);
  assert.throws(() => assertNoReparsePoint(link), /TRUSTED_ROOTS_LINK/);
});

test('T8 unchanged repeat check after a retried success spawns no more PowerShell', async () => {
  const {assertNoReparsePoint} = await loadTrustedPath('t8');
  installScripted([timeoutResult(), {status: 0}]);
  try {
    const store = new Map();
    const file = 'C:\\tpt-t8\\dir\\file.json';
    assertNoReparsePoint(file, {stat: snapshot, store});
    assert.equal(calls.length, 2);
    assertNoReparsePoint(file, {stat: snapshot, store});
    assert.equal(calls.length, 2);
  } finally {
    globalThis.__tptSpawnSyncObserver = null;
  }
});
