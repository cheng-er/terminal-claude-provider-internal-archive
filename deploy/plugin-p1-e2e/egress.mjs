import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {isIP} from 'node:net';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {node, powershell, allowedExecutables, gitDirectories, gitHelpers, openssl, pathNode, paseoRoot} from './windows-runtime.mjs';
import {classifyDaemonListeners, protectedPorts} from './isolated-env-ext.mjs';
import {compareCreationTimes, isChildProcess, isolationTree, processName, processParents, registeredRoots,
  sameProcess, systemProcess} from './process-tree.mjs';

export const identity = item => item.pid + '@' + item.createdAt;

export function isLoopback(address) {
  return address === '::1' || (isIP(address) === 4 && address.startsWith('127.'));
}

function inside(entry, candidate) {
  const rel = path.win32.relative(entry, candidate);
  return rel && rel !== '..' && !rel.startsWith('..\\') && !path.win32.isAbsolute(rel);
}

export function isAllowedExecutable(file, allowed = allowedExecutables) {
  if (typeof file !== 'string' || !path.win32.isAbsolute(file)) return false;
  const candidate = path.win32.normalize(file);
  const basename = path.win32.basename(candidate).toLowerCase();
  if (basename === 'openssl.exe') return candidate.toLowerCase() === openssl.toLowerCase();
  if (/^(agy|claude|codex|opencode|copilot|kimi|pi|omp)(\.[^.]+)?$/i.test(basename)) return false;
  return allowed.some(entry => entry.toLowerCase().endsWith('.exe') ? path.win32.relative(entry, candidate) === '' : inside(entry, candidate));
}

export function inspectEgress(sample, tree, allowed = allowedExecutables, previousCandidates = []) {
  const byPid = new Map(tree.map(item => [item.pid, item]));
  const networkOwners = new Map([...previousCandidates, ...tree].map(item => [item.pid, item]));
  const tcp = sample.tcp.filter(row => networkOwners.has(row.pid));
  const listeners = tcp.filter(row => row.state === 2);
  const violations = [];
  const admittedHelpers = [];
  const unreadable = [];
  const all = new Map((sample.processes ?? tree).map(item => [item.pid, item]));
  function helperParent(item, seen = new Set()) {
    const file = item.executable;
    if (!file || !inside(gitHelpers, file) || !/\.exe$/i.test(file) || /^openssl\.exe$/i.test(path.win32.basename(file))) return null;
    const parent = byPid.get(item.parent);
    const parentFile = parent?.executable;
    if (!isChildProcess(item, parent) || seen.has(parent.pid) ||
      !parentFile || !/^(git|sh|bash)\.exe$/i.test(path.win32.basename(parentFile))) return null;
    seen.add(item.pid);
    return gitDirectories.some(dir => inside(dir, parentFile)) || helperParent(parent, seen) ? parent : null;
  }
  for (const item of tree) {
    const candidate = item.executable && path.win32.normalize(item.executable);
    if (!item.createdAt || !candidate) {
      unreadable.push({process: item, parent: all.get(item.parent) ?? null, lastSeenAt: sample.at});
      continue;
    }
    if (isAllowedExecutable(candidate, allowed)) continue;
    const parent = helperParent(item);
    if (parent) admittedHelpers.push({process: item, parent});
    else {
      const [, ...ancestors] = processParents(item, all);
      violations.push({kind: 'executable', process: item, parent: ancestors[0] ?? null, ancestors});
    }
  }
  for (const row of tcp) {
    if (row.state === 2 && (!['127.0.0.1', '::1'].includes(row.localAddress) || protectedPorts.includes(row.localPort))) {
      violations.push({kind: 'listener', process: networkOwners.get(row.pid), tcp: row});
    }
    if (row.remoteAddress && !isLoopback(row.remoteAddress)) {
      violations.push({kind: 'remote', process: networkOwners.get(row.pid), tcp: row});
    }
  }
  return {at: sample.at, processes: tree, tcp, listeners, violations, gitHelpers: admittedHelpers, unreadable};
}

function processNotFound(process) {
  return process.failedQuery === 'OpenProcess' && [87, 1168].includes(process.nativeError);
}

function wasReplaced(previous, current) {
  if (!current?.createdAt) return false;
  return previous.process.createdAt ? current.createdAt > previous.process.createdAt : Date.parse(current.createdAt) > previous.lastSeenAt;
}

export function settleUnreadable(sample, unreadable, pending, {excluded = [], inspected = []} = {}) {
  const present = new Map((sample?.processes ?? []).map(item => [item.pid, item]));
  const exited = [];
  const violations = [];
  const next = new Map();
  const handled = new Set();
  const resolved = new Map([...excluded, ...inspected.filter(row => row.executable)].map(row => [row.pid, row]));
  const exitedAs = (record, reason) => exited.push({...record, kind: 'exited-before-inspect', reason});
  const conflict = record => violations.push({...record, kind: 'coverage-gap', reason: 'conflicting-creation-time'});
  for (const [pid, previous] of pending) {
    if (!sample) {
      violations.push({...previous, kind: 'coverage-gap', reason: 'next-snapshot-missing'});
      continue;
    }
    const current = present.get(pid);
    if (current?.creationTimeConflict) {
      conflict({...previous, process: current, lastSeenAt: sample.at});
      handled.add(pid);
    } else if (sameProcess(current, resolved.get(pid))) continue;
    else if (wasReplaced(previous, current)) exitedAs(previous, 'pid-reused');
    else if (!current) exitedAs(previous, 'absent-in-next-snapshot');
    else if (processNotFound(current)) {
      exitedAs({...previous, process: current, lastSeenAt: sample.at}, 'process-not-found');
      handled.add(pid);
    } else {
      violations.push({...previous, kind: 'coverage-gap', reason: 'still-present', observedAgain: current});
      handled.add(pid);
    }
  }
  for (const record of unreadable) {
    const pid = record.process.pid;
    if (handled.has(pid)) continue;
    if (record.process.creationTimeConflict) conflict(record);
    else if (processNotFound(record.process)) exitedAs(record, 'process-not-found');
    else next.set(pid, record);
  }
  return {pending: next, exited, violations};
}

export function sampleCoverage(milliseconds, at) {
  if (milliseconds <= 3000) return [];
  return [{kind: milliseconds <= 10000 ? 'coverage-warning' : 'sample-gap', milliseconds, at}];
}

function parseIncident(source, bytes, input, stopping, error) {
  return {source, bytes, head: input.slice(0, 200), tail: input.slice(-200), stopping, message: error.message};
}

function parseSamplerFrame(bytes, eof, isStopping) {
  const line = bytes.toString('utf8');
  let sample;
  try {
    sample = JSON.parse(line);
    if (!Number.isFinite(sample?.at) || !Number.isFinite(sample.startedAt) ||
        !Array.isArray(sample.processes) || !Array.isArray(sample.tcp)) {
      throw new Error('Invalid sampler frame shape');
    }
  } catch (error) {
    const stopping = isStopping();
    const incident = parseIncident('sampler-stdout', bytes.length, line, stopping, error);
    const position = / in JSON at position (\d+) \(line/.exec(error.message);
    const incomplete = line.trimStart().startsWith('{') && error instanceof SyntaxError &&
      (error.message === 'Unexpected end of JSON input' || Number(position?.[1]) === line.length);
    if (eof && stopping && incomplete) return {coverage: {kind: 'sampler-stop-tail'}, incident};
    throw Object.assign(error, {incidents: [incident]});
  }
  return {sample};
}

export async function* samplerFrames(input, isStopping) {
  let stoppingAtEof = false;
  const captureStop = () => { stoppingAtEof = isStopping(); };
  input.once('end', captureStop);
  let remaining = Buffer.alloc(0);
  try {
    for await (const chunk of input) {
      const bytes = remaining.length ? Buffer.concat([remaining, chunk]) : chunk;
      let start = 0;
      for (let end; (end = bytes.indexOf(10, start)) !== -1; start = end + 1) {
        const lineEnd = end > start && bytes[end - 1] === 13 ? end - 1 : end;
        yield parseSamplerFrame(bytes.subarray(start, lineEnd), false, isStopping);
      }
      remaining = bytes.subarray(start);
    }
    if (remaining.length) yield parseSamplerFrame(remaining, true, () => stoppingAtEof);
  } finally {
    input.off('end', captureStop);
  }
}

export async function readMonitorState(read, isStopping, wait = delay) {
  const incidents = [];
  let deadline;
  let retries = 0;
  for (;;) {
    const bytes = read();
    const input = bytes.toString('utf8');
    try {
      const state = JSON.parse(input);
      if (!state || typeof state !== 'object' || Array.isArray(state)) throw new SyntaxError('Invalid isolation state shape');
      return {state, retries, incidents};
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      incidents.push(parseIncident('env-state.json', Buffer.byteLength(bytes), input, isStopping(), error));
      deadline ??= performance.now() + 1000;
      if (retries === 5 || performance.now() >= deadline) throw Object.assign(error, {retries, incidents});
      await wait(Math.min(160, deadline - performance.now()));
      if (performance.now() >= deadline) throw Object.assign(error, {retries, incidents});
      retries++;
    }
  }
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

function readSamples(env, live = false) {
  try {
    const source = fs.readFileSync(location(env, 'samples.jsonl'), 'utf8');
    const complete = live ? source.slice(0, source.lastIndexOf('\n') + 1) : source;
    return complete.trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return [];
  }
}

export function sampledIdentities(env) {
  const known = new Map();
  for (const sample of readSamples(env, true)) for (const row of sample.processes ?? []) {
    if (row.createdAt) known.set(identity(row), {pid: row.pid, createdAt: row.createdAt});
  }
  return [...known.values()];
}

export function readEgress(env, {live = false} = {}) {
  const samples = readSamples(env, live);
  const violations = samples.flatMap(sample => sample.violations);
  const coverage = samples.flatMap(sample => sample.coverage ?? []);
  const incidents = samples.flatMap(sample => (sample.incidents ?? []).map(incident => ({
    at: sample.at, stateReadRetries: sample.stateReadRetries, ...incident,
  })));
  const identityExclusions = samples.flatMap(sample => (sample.identityExclusions ?? []).map(row => ({at: sample.at, ...row})));
  const helpers = [...new Map(samples.flatMap(sample => sample.gitHelpers ?? []).map(row => [identity(row.process), row])).values()];
  const exitedBeforeInspect = samples.flatMap(sample => sample.exitedBeforeInspect ?? []);
  const listenerKey = row => JSON.stringify([row.address, row.port, row.pid, row.createdAt, row.exe]);
  const additionalListeners = new Map();
  for (const sample of samples) for (const row of sample.additionalListeners ?? []) {
    const key = listenerKey(row);
    if (!additionalListeners.has(key)) additionalListeners.set(key, {...row, firstSeenAt: sample.at, lastSeenAt: sample.at});
    else additionalListeners.get(key).lastSeenAt = sample.at;
  }
  for (const sample of samples) {
    const owners = new Map((sample.processes ?? []).map(row => [row.pid, row]));
    for (const row of sample.listeners ?? []) {
      const owner = owners.get(row.pid);
      const key = listenerKey({address: row.localAddress, port: row.localPort, pid: row.pid, createdAt: owner?.createdAt, exe: owner?.executable});
      const observed = additionalListeners.get(key);
      if (observed) {
        observed.firstSeenAt = Math.min(observed.firstSeenAt, sample.at);
        observed.lastSeenAt = Math.max(observed.lastSeenAt, sample.at);
      }
    }
  }
  const alert = readIfPresent(location(env, 'alert.json'));
  if (alert?.kind === 'sample-gap') {
    if (!coverage.some(row => row.kind === 'sample-gap')) coverage.push(alert);
  } else if (alert && !violations.length) violations.push(alert);
  return {samples, violations, coverage, incidents, identityExclusions, gitHelpers: helpers, exitedBeforeInspect, exitedBeforeInspectCount: exitedBeforeInspect.length,
    additionalListeners: [...additionalListeners.values()]};
}

export function readEgressAlert(env) {
  return readIfPresent(location(env, 'alert.json'));
}

export function assertEgress(env) {
  const alert = readEgressAlert(env);
  const journal = fs.statSync(location(env, 'samples.jsonl'), {throwIfNoEntry: false});
  if (alert || (!journal || Date.now() - journal.mtimeMs > 10000)) {
    const violation = alert ?? {kind: 'sample-gap', at: Date.now(), milliseconds: journal ? Date.now() - journal.mtimeMs : null};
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

const sourceNumber = {'open-process': 1, cim: 2, baseline: 3};
const baselineFirst = ['baseline', 'cim', 'open-process'];
const openProcessFirst = [...baselineFirst].reverse();

export function resolveProcessTimes(sample, state, previous, {rollback = false} = {}) {
  const cim = new Map((sample.cim ?? []).map(row => [row.pid, row]));
  const baseline = new Map((state?.preexistingProcesses ?? []).map(row => [row.pid, row]));
  const order = rollback ? openProcessFirst : baselineFirst;
  const next = new Map();
  const processes = sample.processes.map(item => {
    const native = sameProcess(item, item) ? item : null;
    if ((item.executable && native) || processNotFound(item) || systemProcess(item)) return item;
    const name = processName(item);
    if (!name) return item;
    const live = cim.get(item.pid);
    const startup = baseline.get(item.pid);
    const sources = {baseline: processName(startup) === name ? startup : null, cim: live, 'open-process': native};
    const proofs = order.map(source => [source, sources[source]]).filter(([, row]) => sameProcess(row, row));
    const [source, proof] = proofs[0] ?? [];
    const prior = previous.get(item.pid);
    const conflict = (live && processName(live) !== name) ||
      (proof && proofs.some(([, row]) => compareCreationTimes(row.createdAt, proof.createdAt) !== 0)) ||
      (proof && prior && processName(prior) === name && compareCreationTimes(prior.createdAt, proof.createdAt) !== 0);
    if (conflict) return {...item, createdAt: null, creationTimeConflict:
      proofs.map(([source, row]) => ({source, name: processName(row), createdAt: row.createdAt}))};
    if (!proof) return item;
    next.set(item.pid, proof);
    if (native || (sameProcess(proof, prior) && processName(prior) === name)) {
      return {...item, createdAt: proof.createdAt, creationSource: source};
    }
    return item;
  });
  return {sample: {...sample, processes}, next};
}

function subMillisecond(time) {
  return Number('0.' + (time.match(/\.\d{3}(\d+)Z$/)?.[1] ?? '0'));
}

export function keepTree(sample, state, seen, excluded = [], pending = new Map(), {rollback = false} = {}) {
  if (!state) return [];
  const protectedIds = new Set((state.protectedIdentities ?? []).map(identity));
  const eligible = sample.processes.filter(item => !systemProcess(item) && !protectedIds.has(identity(item)));
  const roots = registeredRoots(state);
  const anchor = eligible.filter(item => item.createdAt && (seen.has(identity(item)) || roots.some(root => sameProcess(item, root))));
  const preexisting = new Map((state.preexistingProcesses ?? []).map(row => [row.pid, row]));
  const tree = isolationTree(eligible, anchor, state.preexistingProcesses, {rollback});
  for (const item of tree) seen.add(identity(item));
  const parents = new Map(tree.map(row => [row.pid, row]));
  for (const row of eligible) {
    const name = processName(row);
    if (parents.has(row.pid) || !row.createdAt || !name) continue;
    const prior = pending.get(row.pid);
    const parent = parents.get(row.parent) ??
      (prior?.parent?.pid === row.parent && sameProcess(prior.parent, prior.parent) &&
        processName(prior.process) === name ? prior.parent : null);
    const older = parent && compareCreationTimes(row.createdAt, parent.createdAt) < 0;
    const existed = rollback && sameProcess(row, preexisting.get(row.pid)) && (parent || anchor.includes(row));
    if (!older && !existed) continue;
    const source = row.creationSource ?? 'open-process';
    const differenceMs = parent ? Date.parse(parent.createdAt) - Date.parse(row.createdAt) +
      subMillisecond(parent.createdAt) - subMillisecond(row.createdAt) : null;
    excluded.push({pid: row.pid, name, exe: row.executable ?? row.snapshotName ?? row.name,
      createdAt: row.createdAt, source, sourceNumber: sourceNumber[source],
      parentPid: parent?.pid ?? null, parentCreatedAt: parent?.createdAt ?? null,
      differenceMs: differenceMs === null ? null : Number(differenceMs.toFixed(4)),
      reason: older ? 'parent-created-later' : 'preexisting'});
  }
  const inaccessible = eligible.filter(row => !row.createdAt && parents.has(row.parent));
  return [...tree, ...inaccessible];
}

export function scopedSupervisor(scope, state, lock) {
  if (!state || lock?.listen !== `127.0.0.1:${state.port}`) return null;
  const owner = scope.find(row => row.pid === lock.pid);
  const executable = owner?.executable && path.win32.normalize(owner.executable).toLowerCase();
  return owner?.createdAt && executable === path.win32.join(paseoRoot, 'Paseo.exe').toLowerCase() ? owner : null;
}

async function monitor(env) {
  const stop = location(env, 'stop');
  const ready = location(env, 'ready.json');
  const journal = location(env, 'samples.jsonl');
  const alert = location(env, 'alert.json');
  const done = location(env, 'done.json');
  const rollback = /^e2e3-/i.test(path.basename(env.root));
  const isStopping = () => fs.existsSync(stop);
  const readState = () => fs.readFileSync(path.join(env.root, 'env-state.json'));
  let lastAt;
  let stderr = '';
  const seen = new Set();
  const loggedExclusions = new Set();
  let pending = new Map();
  let previousTimes = new Map();
  function record(result) {
    fs.appendFileSync(journal, JSON.stringify(result) + '\n', 'utf8');
    const first = result.violations[0] ?? result.coverage?.find(row => row.kind === 'sample-gap');
    if (first && !fs.existsSync(alert)) {
      try {
        write(alert, first);
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
    }
  }
  function recordFailure(error) {
    record({at: Date.now(), violations: [{kind: 'sampler-error', message: error.message}],
      incidents: error.incidents, stateReadRetries: error.retries});
  }
  let runCreatedAt;
  try {
    const {state, retries, incidents} = await readMonitorState(readState, isStopping);
    assert(sameProcess(state.node, state.node), 'Initial isolation runner identity unavailable');
    runCreatedAt = state.node.createdAt;
    if (incidents.length) record({at: Date.now(), violations: [], incidents, stateReadRetries: retries});
  } catch (error) {
    recordFailure(error);
    write(done, {status: null});
    return;
  }
  const sampler = spawn(powershell, [
    '-NoProfile', '-NonInteractive', '-File', path.join(import.meta.dirname, 'egress-sampler.ps1'), stop, runCreatedAt,
  ], {cwd: env.root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
  sampler.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const closed = new Promise(resolve => {
    sampler.once('error', error => { stderr += error.message; resolve(null); });
    sampler.once('close', resolve);
  });
  try {
    for await (const {sample: raw, incident, coverage} of samplerFrames(sampler.stdout, isStopping)) {
      if (incident) {
        record({at: Date.now(), violations: [], coverage: [coverage], incidents: [incident]});
        continue;
      }
      const {state, retries, incidents} = await readMonitorState(readState, isStopping);
      const {sample, next} = resolveProcessTimes(raw, state, previousTimes, {rollback});
      previousTimes = next;
      let lock;
      if (state && (!state.stopped || state.drivers?.length)) {
        try {
          lock = readIfPresent(path.join(env.home, 'paseo.pid'));
        } catch (error) {
          if (!(error instanceof SyntaxError)) throw error;
        }
      }
      const present = new Map(sample.processes.map(row => [row.pid, row]));
      const excluded = [];
      const scope = keepTree(sample, state, seen, excluded, pending, {rollback});
      const foreign = new Set(excluded.map(identity));
      const previousCandidates = [...pending.values()].flatMap(record => {
        const current = present.get(record.process.pid);
        return wasReplaced(record, current) || (current && foreign.has(identity(current))) ? [] : [current ?? record.process];
      });
      const result = inspectEgress(sample, scope,
        [...allowedExecutables, pathNode(env.root), ...(state?.nodePath ? [state.nodePath] : [])], previousCandidates);
      const supervisor = scopedSupervisor(scope, state, lock);
      if (supervisor) {
        const tree = isolationTree(sample.processes, [supervisor], state.preexistingProcesses, {rollback});
        const listeners = sample.tcp.filter(row => row.state === 2).map(row => ({address: row.localAddress, port: row.localPort, pid: row.pid}));
        const listenerEvidence = classifyDaemonListeners(listeners, tree, state, {
          expectedReserved: state.expectedReserved, candidatePids: result.processes.map(row => row.pid),
        });
        result.additionalListeners = listenerEvidence.additional;
        result.violations.push(...listenerEvidence.violations.map(row => ({kind: 'scoped-listener', ...row})));
      }
      const settled = settleUnreadable(sample, result.unreadable, pending, {excluded, inspected: rollback ? scope : []});
      pending = settled.pending;
      result.violations.push(...settled.violations);
      result.exitedBeforeInspect = settled.exited;
      const newExclusions = excluded.filter(row => {
        const key = [identity(row), row.parentPid, row.parentCreatedAt, row.source, row.reason].join('/');
        if (loggedExclusions.has(key)) return false;
        loggedExclusions.add(key);
        return true;
      });
      if (newExclusions.length) result.identityExclusions = newExclusions;
      result.coverage = sampleCoverage(Math.max(lastAt ? sample.at - lastAt : 0, sample.at - sample.startedAt), sample.at);
      if (incidents.length) {
        result.incidents = incidents;
        result.stateReadRetries = retries;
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
    recordFailure(error);
    if (!isStopping()) fs.writeFileSync(stop, '', {flag: 'wx'});
  }
  const status = await closed;
  if (pending.size) record({at: Date.now(), violations: settleUnreadable(null, [], pending).violations});
  if (status !== 0 || !fs.existsSync(stop)) {
    record({at: Date.now(), violations: [{kind: 'sampler-exit', status, stderr}]});
  }
  write(done, {status});
}

if (process.argv[2] === '--monitor' && process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = process.argv[3];
  await monitor({root, home: path.join(root, 'home')});
}
