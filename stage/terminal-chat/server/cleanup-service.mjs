import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {registerAction, registerReadModel} from './diagnostic-outlet.ts';
import {
  cleanupApplyRpc, cleanupPreviewDataSchema, cleanupPreviewRpc, cleanupSchemas,
} from '../shared/cleanup-contract.ts';
import {readCleanupHistory} from './cleanup-history.mjs';

const PREVIEW_TTL_MS = 10000;
const WORKER_TIMEOUT_MS = 30000;
const WORKER_EXIT_TIMEOUT_MS = 2000;

function ordinaryFile(file, options) {
  const resolved = path.resolve(file);
  if (fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) throw new TypeError();
  const stat = fs.lstatSync(resolved, options);
  if (stat.isSymbolicLink() || !stat.isFile() || Number(stat.nlink) !== 1) throw new TypeError();
  return stat;
}

function readRecord(file) {
  const before = ordinaryFile(file);
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (before.ino !== stat.ino || before.dev !== stat.dev || stat.nlink !== 1) throw new TypeError();
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

function ordinaryDirectory(directory) {
  try {
    const resolved = path.resolve(directory);
    for (let at = resolved; ; at = path.dirname(at)) {
      const stat = fs.lstatSync(at);
      if (stat.isSymbolicLink()) return false;
      if (at === resolved && !stat.isDirectory()) return false;
      const parent = path.dirname(at);
      if (parent === at) break;
    }
    return fs.realpathSync.native(resolved).toLowerCase() === resolved.toLowerCase();
  } catch {
    return false;
  }
}

function inside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function resolveCleanupContext(resolveRuntime) {
  let trusted;
  try { trusted = resolveRuntime(); } catch { return null; }
  if (!trusted || !Array.isArray(trusted.protectedRoots)) return null;
  const stateRoot = trusted.protectedRoots[2];
  if (typeof stateRoot !== 'string' || !path.isAbsolute(stateRoot)) return null;
  let activation;
  try { activation = readRecord(path.join(stateRoot, 'terminal-chat-activation.json')); } catch { return null; }
  if (!activation || activation.v !== 1 || activation.kind !== 'terminal-chat-activation') return null;
  if (typeof activation.registry !== 'string' || !path.isAbsolute(activation.registry)) return null;
  if (path.relative(activation.registry, trusted.registry) !== '') return null;
  if (!ordinaryDirectory(trusted.registry)) return null;
  if (typeof activation.home !== 'string' || !path.isAbsolute(activation.home)) return null;
  const agentsRoot = path.join(activation.home, 'agents');
  if (!ordinaryDirectory(agentsRoot)) return null;
  const cleanupRoot = path.join(stateRoot, 'cleanup');
  if (inside(trusted.registry, cleanupRoot) || inside(agentsRoot, cleanupRoot) ||
      inside(cleanupRoot, trusted.registry) || inside(cleanupRoot, agentsRoot)) return null;
  return {trusted, stateRoot, agentsRoot};
}

function releaseWorkerLocks(pid, registry, stateRoot) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  const targets = [path.join(registry, 'coordinator.lock')];
  if (stateRoot) targets.push(path.join(stateRoot, 'cleanup', 'cleanup.lock'));
  for (const file of targets) {
    try {
      const before = ordinaryFile(file, {bigint:true});
      const matches = stat => stat.dev === before.dev && stat.ino === before.ino &&
        stat.mtimeNs === before.mtimeNs && stat.size === before.size && stat.isFile() && stat.nlink === 1n;
      const fd = fs.openSync(file, 'r');
      let row;
      try {
        if (!matches(fs.fstatSync(fd, {bigint:true}))) continue;
        row = JSON.parse(fs.readFileSync(fd, 'utf8'));
      } finally {
        fs.closeSync(fd);
      }
      if (row?.tool === 'plugin-cleanup' && row.pid === pid && typeof row.token === 'string' && row.token &&
          matches(ordinaryFile(file, {bigint:true}))) fs.unlinkSync(file);
    } catch {}
  }
}

export function spawnCleanupWorker(input, {timeoutMs = WORKER_TIMEOUT_MS, workerPath} = {}) {
  return new Promise(resolve => {
    let child;
    let timer;
    let settled = false;
    const finish = async value => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      let exited = child.exitCode !== null || child.signalCode !== null;
      if (!exited) {
        let exitTimer;
        let onExit;
        const waiting = new Promise(done => {
          onExit = () => done(true);
          child.once('exit', onExit);
          child.once('close', onExit);
          exitTimer = setTimeout(() => done(false), WORKER_EXIT_TIMEOUT_MS);
        });
        try { child.kill(); } catch {}
        exited = await waiting;
        clearTimeout(exitTimer);
        child.removeListener('exit', onExit);
        child.removeListener('close', onExit);
      }
      if (exited) {
        try { releaseWorkerLocks(child.pid, input.registry, input.stateRoot); } catch {}
      } else if (value.ok === true) {
        value = {ok:false, code:'WORKER_FAILED'};
      }
      resolve(value);
    };
    try {
      const env = process.versions.electron ? {...process.env, ELECTRON_RUN_AS_NODE: '1'} : process.env;
      if (typeof workerPath === 'string' && workerPath.length > 0) {
        child = spawn(process.execPath, [workerPath], {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          windowsHide: true,
          env,
        });
      } else if (typeof input?.pluginRoot === 'string' && path.isAbsolute(input.pluginRoot)) {
        const candidate = path.join(input.pluginRoot, 'maintenance', 'worker.mjs');
        ordinaryFile(candidate);
        child = spawn(process.execPath, [candidate], {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          windowsHide: true,
          env,
        });
      } else if (typeof import.meta.dirname === 'string' && import.meta.dirname.length > 0) {
        child = spawn(process.execPath, [path.join(import.meta.dirname, '..', 'maintenance', 'worker.mjs')], {
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
          windowsHide: true,
          env,
        });
      } else {
        throw new TypeError('WORKER_PATH_UNAVAILABLE');
      }
    } catch {
      resolve({ok: false, code: 'WORKER_FAILED'});
      return;
    }
    timer = setTimeout(() => finish({ok: false, code: 'WORKER_TIMEOUT'}), timeoutMs);
    timer.unref?.();
    child.once('message', message => finish(message && typeof message === 'object' ? message : {ok: false, code: 'WORKER_FAILED'}));
    child.on('error', () => finish({ok: false, code: 'WORKER_FAILED'}));
    child.once('exit', () => finish({ok: false, code: 'WORKER_FAILED'}));
    const {pluginRoot: _ignored, ...payload} = input ?? {};
    try {
      child.send(payload, error => { if (error) finish({ok: false, code: 'WORKER_FAILED'}); });
    } catch { finish({ok: false, code: 'WORKER_FAILED'}); }
  });
}

export function createCleanupHandlers({resolveRuntime, spawnWorker = spawnCleanupWorker, now = Date.now}) {
  let cache = null;
  let inflight = null;
  let currentKey = null;
  let generation = 0;

  function reset() {
    generation++;
    cache = null;
    inflight = null;
  }

  const context = () => {
    const resolved = resolveCleanupContext(resolveRuntime);
    const key = resolved ? [resolved.trusted.registry, resolved.agentsRoot, resolved.stateRoot].join('|').toLowerCase() : null;
    if (key !== currentKey) {
      currentKey = key;
      reset();
    }
    if (!resolved) throw new Error('CLEANUP_UNAVAILABLE');
    return {resolved, key};
  };
  const withHistory = (resolved, value) => ({
    ...value, history: readCleanupHistory(resolved.stateRoot, {registry:resolved.trusted.registry}),
  });

  async function preview(input = {}) {
    const {resolved, key} = context();
    const refresh = input?.refresh === true;
    if (!refresh && cache && cache.key === key && now() - cache.at < PREVIEW_TTL_MS) {
      return withHistory(resolved, cache.value);
    }
    if (refresh) generation++;
    if (refresh || inflight?.key !== key) {
      const started = generation;
      const promise = (async () => {
        const response = await spawnWorker({op: 'preview', pluginRoot: resolved.trusted.pluginRoot, registry: resolved.trusted.registry, agentsRoot: resolved.agentsRoot});
        if (!response?.ok || !response.preview) return null;
        if (started === generation) cache = {key, at: now(), value: response.preview};
        return response.preview;
      })().finally(() => { if (started === generation) inflight = null; });
      inflight = {key, promise};
    }
    const value = await inflight.promise;
    if (!value) throw new Error('CLEANUP_PROBE_FAILED');
    return withHistory(resolved, value);
  }

  async function apply(input) {
    const {resolved, key} = context();
    if (!cache || cache.key !== key || cache.value?.reviewHash !== input.reviewHash) {
      return {ok: false, code: 'STALE_PREVIEW'};
    }
    let response;
    try {
      response = await spawnWorker({
        op: 'apply',
        pluginRoot: resolved.trusted.pluginRoot,
        registry: resolved.trusted.registry,
        agentsRoot: resolved.agentsRoot,
        stateRoot: resolved.stateRoot,
        reviewHash: input.reviewHash,
        selectedKeys: input.selectedKeys,
        serviceRunning: cache.value.serviceRunning,
      });
    } finally {
      reset();
    }
    if (!response || typeof response !== 'object') return {ok: false, code: 'APPLY_FAILED'};
    if (response.ok === true) return response;
    if (typeof response.code === 'string' && cleanupSchemas.apply.output.safeParse(response).success) return response;
    return {ok: false, code: 'APPLY_FAILED'};
  }

  return {preview, apply, reset};
}

export function registerCleanupReadingsAndActions(host, resolveRuntime) {
  const handlers = createCleanupHandlers({resolveRuntime});
  registerReadModel(host, cleanupPreviewRpc, cleanupPreviewDataSchema, handlers.preview);
  registerAction(host, cleanupApplyRpc, cleanupSchemas.apply, handlers.apply);
  return handlers;
}
