import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {isIP} from 'node:net';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {node, powershell, allowedExecutables} from './windows-runtime.mjs';

export const identity = item => item.pid + '@' + item.createdAt;

export function isLoopback(address) {
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'));
}

export function lineage(processes, roots) {
  const tree = new Map(roots.map(item => [item.pid, item]));
  for (const parent of tree.values()) {
    for (const item of processes) {
      if (item.parent === parent.pid && item.createdAt >= parent.createdAt && !tree.has(item.pid)) tree.set(item.pid, item);
    }
  }
  return [...tree.values()];
}

export function inspectEgress(sample, tree, allowed = allowedExecutables) {
  const byPid = new Map(tree.map(item => [item.pid, item]));
  const tcp = sample.tcp.filter(row => byPid.has(row.pid));
  const listeners = tcp.filter(row => row.state === 2);
  const violations = [];
  for (const item of tree) {
    const candidate = item.executable && path.win32.normalize(item.executable);
    const permitted = candidate && allowed.some(dir => {
      const rel = path.win32.relative(dir, candidate);
      return rel && rel !== '..' && !rel.startsWith('..\\') && !path.win32.isAbsolute(rel);
    });
    if (!permitted || /^(agy|claude|codex|opencode|copilot|kimi|pi|omp)(\.[^.]+)?$/i.test(path.win32.basename(candidate ?? ''))) {
      violations.push({kind: 'executable', process: item});
    }
  }
  for (const row of tcp) {
    if (row.state === 2 && !isLoopback(row.localAddress)) {
      violations.push({kind: 'listener', process: byPid.get(row.pid), tcp: row});
    }
    if (row.remoteAddress && !isLoopback(row.remoteAddress)) {
      violations.push({kind: 'remote', process: byPid.get(row.pid), tcp: row});
    }
  }
  return {at: sample.at, processes: tree, tcp, listeners, violations};
}

function location(env, name) {
  return path.join(env.root, 'egress-' + name);
}

function json(file) {
  const data = fs.readFileSync(file, 'utf8');
  return data ? JSON.parse(data) : null;
}

function readIfPresent(file) {
  try {
    return json(file);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function write(file, data) {
  fs.writeFileSync(file, JSON.stringify(data), {flag: 'wx'});
}

export function readEgress(env) {
  let samples = [];
  try {
    samples = fs.readFileSync(location(env, 'samples.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const violations = samples.flatMap(sample => sample.violations);
  const alert = readIfPresent(location(env, 'alert.json'));
  if (alert && !violations.length) violations.push(alert);
  return {samples, violations};
}

export function readEgressAlert(env) {
  return readIfPresent(location(env, 'alert.json'));
}

export function assertEgress(env) {
  const alert = readEgressAlert(env);
  const journal = fs.statSync(location(env, 'samples.jsonl'), {throwIfNoEntry: false});
  if (alert || (!journal || Date.now() - journal.mtimeMs > 1000)) {
    const violation = alert ?? {kind: 'sample-gap', at: Date.now()};
    if (!alert) {
      try {
        write(location(env, 'alert.json'), violation);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
    const error = new Error(alert ? 'Isolation egress violation: ' + alert.kind : 'Isolation egress sampler is stale');
    error.code = 'EGRESS_BLOCKED';
    error.violation = violation;
    throw error;
  }
}

export async function startEgress(env, childEnvironment) {
  const ready = location(env, 'ready.json');
  const stopped = location(env, 'done.json');
  if (fs.existsSync(ready) && !fs.existsSync(stopped)) {
    assertEgress(env);
    return;
  }
  assert(!fs.existsSync(stopped), 'Egress monitor cannot be restarted for the same root');
  const monitor = spawn(node, [fileURLToPath(import.meta.url), '--monitor', env.root], {
    cwd: env.root, env: childEnvironment, windowsHide: true, detached: true, stdio: 'ignore',
  });
  const failed = new Promise((_, reject) => monitor.once('error', reject));
  failed.catch(() => {});
  if (monitor.pid) write(location(env, 'started.json'), {pid: monitor.pid});
  monitor.unref();
  await Promise.race([failed, (async () => {
    const deadline = Date.now() + 12000;
    while (!fs.existsSync(ready)) {
      if (fs.existsSync(stopped)) throw new Error('Egress sampler exited before readiness');
      if (Date.now() >= deadline) throw new Error('Egress sampler did not become ready');
      await delay(50);
    }
    assertEgress(env);
  })()]);
}

export async function stopEgress(env) {
  const ready = readIfPresent(location(env, 'ready.json'));
  if (!ready && !fs.existsSync(location(env, 'started.json'))) return [];
  const request = location(env, 'stop');
  if (!fs.existsSync(request)) fs.writeFileSync(request, '', {flag: 'wx'});
  const deadline = Date.now() + 12000;
  while (!fs.existsSync(location(env, 'done.json'))) {
    if (Date.now() >= deadline) throw new Error('Egress sampler did not stop');
    await delay(50);
  }
  return ready?.processes ?? [];
}

function keepTree(sample, state, lock, seen) {
  if (!state?.requestedAt || state.stopped) return [];
  const eligible = sample.processes.filter(item => Date.parse(item.createdAt) >= state.requestedAt);
  const anchor = eligible.filter(item => seen.has(identity(item))
    || (item.pid === state.launcherPid && (!state.launcherCreatedAt || item.createdAt === state.launcherCreatedAt))
    || (item.pid === lock?.pid && (!state.start?.pid || state.start.pid === item.pid)
      && (!state.createdAt || state.createdAt === item.createdAt)));
  const tree = lineage(eligible, anchor);
  for (const item of tree) seen.add(identity(item));
  return tree;
}

async function monitor(env) {
  const stop = location(env, 'stop');
  const ready = location(env, 'ready.json');
  const journal = location(env, 'samples.jsonl');
  const alert = location(env, 'alert.json');
  const done = location(env, 'done.json');
  const sampler = spawn(powershell, [
    '-NoProfile', '-NonInteractive', '-File', path.join(import.meta.dirname, 'egress-sampler.ps1'), stop,
  ], {cwd: env.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  let lastAt;
  let stderr = '';
  let lastStart;
  const seen = new Set();
  function record(result) {
    fs.appendFileSync(journal, JSON.stringify(result) + '\n', 'utf8');
    if (result.violations.length && !fs.existsSync(alert)) {
      try {
        write(alert, result.violations[0]);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  }
  sampler.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = new Promise(resolve => {
    sampler.once('error', error => { stderr += error.message; resolve(null); });
    sampler.once('close', resolve);
  });
  try {
    for await (const line of createInterface({input: sampler.stdout})) {
      const sample = JSON.parse(line);
      const state = readIfPresent(path.join(env.root, 'env-state.json'));
      let lock;
      if (state && !state.stopped) {
        try {
          lock = readIfPresent(path.join(env.home, 'paseo.pid'));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      if (lastStart !== state?.requestedAt) {
        lastStart = state?.requestedAt;
        seen.clear();
      }
      const result = inspectEgress(sample, keepTree(sample, state, lock, seen));
      if (state && !state.stopped && lastAt && (sample.at - lastAt > 1000 || sample.at - sample.startedAt > 1000)) {
        result.violations.push({kind: 'sample-gap', milliseconds: Math.max(sample.at - lastAt, sample.at - sample.startedAt)});
      }
      lastAt = sample.at;
      record(result);
      if (!fs.existsSync(ready)) {
        const processes = sample.processes.filter(item => [process.pid, sampler.pid].includes(item.pid));
        assert.equal(processes.length, 2, 'Egress sampler process identities unavailable');
        write(ready, {processes});
      }
    }
  } catch (error) {
    record({at: Date.now(), violations: [{kind: 'sampler-error', message: error.message}]});
    if (!fs.existsSync(stop)) fs.writeFileSync(stop, '', {flag: 'wx'});
  }
  const status = await closed;
  if (status !== 0 || !fs.existsSync(stop)) {
    record({at: Date.now(), violations: [{kind: 'sampler-exit', status, stderr}]});
  }
  write(done, {status});
}

if (process.argv[2] === '--monitor' && process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[3];
  await monitor({root, home: path.join(root, 'home')});
}
