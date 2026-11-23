import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomInt} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {cmd, evidenceDirectory, powershell, paseoRoot, verifyPinnedOpenSsl, windowsEnv} from './windows-runtime.mjs';
import {assertEgress, identity, readEgress, readEgressAlert, startEgress, stopEgress} from './egress.mjs';
import {availablePorts, inRoot, protectedPorts, saveIsolationState, validateDaemonPidLock} from './isolated-env-ext.mjs';
import {isChildProcess, isolationTree, processParents, registeredRoots, sameProcess} from './process-tree.mjs';

const base = path.resolve('D:/CCSwitch/tmp');
const paseo = path.join(paseoRoot, 'resources/bin/paseo.cmd');
const egressGuards = new WeakMap();

export function validateRoot(input) {
  assert.equal(process.platform, 'win32');
  assert(typeof input === 'string' && input.length > 0 && /^[A-Za-z]:[\\/]/.test(input), 'Expected an absolute root path');
  const root = path.resolve(input);
  assert.equal(path.dirname(root).toLowerCase(), base.toLowerCase());
  assert.match(path.basename(root), /^e2e[123]-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i);
  for (const dir of [base, root, path.join(root, 'home')]) {
    const stat = fs.lstatSync(dir, {throwIfNoEntry: false});
    if (!stat) continue;
    assert(stat.isDirectory() && !stat.isSymbolicLink(), dir);
    assert.equal(fs.realpathSync.native(dir).toLowerCase(), dir.toLowerCase());
  }
  return root;
}

function readJson(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return null;
  assert(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, file);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function stateFile(env) {
  return path.join(validateRoot(env.root), 'env-state.json');
}

function saveState(env, state) {
  const file = stateFile(env);
  saveIsolationState(file, file + '.pending', state);
}

function ps(script, env) {
  const encoded = Buffer.from("$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n" + script, 'utf16le');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded.toString('base64')],
    {env, encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

function windowsSnapshot(includeNames = false) {
  const fields = includeNames ? ',ExecutablePath,CommandLine' : '';
  const details = includeNames ? '; executable = $_.ExecutablePath; command = $_.CommandLine' : '';
  return ps(`
$listeners = @(Get-NetTCPConnection -State Listen | ForEach-Object {
  @{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess }
})
$processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name${fields} | ForEach-Object {
  $createdAt = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') }
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; createdAt = $createdAt; name = $_.Name${details} }
})
ConvertTo-Json -Compress @{ listeners = $listeners; processes = $processes; samplerPid = $PID } -Depth 4
`);
}

function processIdentity({pid, createdAt}) {
  return pid + '@' + createdAt;
}

function paseoKind(item) {
  if (!inRoot(paseoRoot, item?.executable)) return null;
  if (!item.command) return item.kind ?? 'other';
  if (/(?:^|[\s"])--test(?:[=\s"]|$)/i.test(item.command)) return 'test';
  if (/(?:^|[\s"])--type=/i.test(item.command)) return 'desktop-child';
  if (/[\\/]resources[\\/]bin[\\/]|@getpaseo[\\/]cli[\\/]dist[\\/]index\.js/i.test(item.command)) return 'cli';
  return 'other';
}

function installedPaseo(item) {
  return inRoot(paseoRoot, item?.executable);
}

export function selectProduction(snapshot, excluded = [], protectedBefore) {
  const isolated = new Set(excluded.map(processIdentity));
  const processes = snapshot.processes.filter(item => !isolated.has(processIdentity(item)));
  const owners = new Map(processes.map(item => [item.pid, item]));
  const excludedPids = new Set(snapshot.processes.filter(item => isolated.has(processIdentity(item))).map(item => item.pid));
  function sorted(rows) {
    return rows.sort((a, b) => a.pid - b.pid || JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  const isolatedProtectedListeners = snapshot.listeners.filter(row => excludedPids.has(row.pid) && protectedPorts.includes(row.port));
  const listeners = snapshot.listeners.filter(row => !excludedPids.has(row.pid)).map(({address, port, pid}) => {
    const owner = owners.get(pid);
    if (protectedPorts.includes(port) || installedPaseo(owner)) {
      assert(owner?.createdAt, `Creation time unavailable for protected TCP listener ${address}:${port} PID ${pid}`);
    }
    return {address, port, pid, createdAt: owner?.createdAt ?? null};
  });
  const candidates = new Map();
  function protect(item, reason) {
    assert(item.createdAt, `Creation time unavailable for protected PID ${item.pid}`);
    const id = processIdentity(item);
    if (!candidates.has(id)) candidates.set(id, {item, reasons: new Set()});
    candidates.get(id).reasons.add(reason);
  }
  function liveParent(child) {
    const parent = owners.get(child.parent);
    return isChildProcess(child, parent) ? parent : null;
  }
  for (const row of listeners) {
    const owner = owners.get(row.pid);
    if (protectedPorts.includes(row.port) || installedPaseo(owner)) protect(owner, 'listener-owner');
  }
  const desktopExe = path.win32.join(paseoRoot, 'Paseo.exe').toLowerCase();
  for (const item of processes) {
    if (paseoKind(item) !== 'desktop-child') continue;
    const parent = liveParent(item);
    if (parent?.executable && path.win32.normalize(parent.executable).toLowerCase() === desktopExe && paseoKind(parent) === 'other') {
      protect(parent, 'desktop-main');
      protect(item, 'desktop-child');
    }
  }
  for (const {item} of [...candidates.values()]) {
    const visited = new Set([item.pid]);
    let child = item;
    while (!/^explorer\.exe$/i.test(child.name)) {
      const parent = liveParent(child);
      if (!parent || visited.has(parent.pid)) break;
      visited.add(parent.pid);
      protect(parent, 'ancestor');
      child = parent;
    }
  }
  const protectedRows = protectedBefore
    ? protectedBefore.flatMap(record => {
      const current = owners.get(record.pid);
      return current && current.createdAt === record.createdAt ? [{...describe(current), protection: record.protection}] : [];
    })
    : [...candidates.values()].map(({item, reasons}) => ({...describe(item), protection: [...reasons]}));
  const protectedIds = new Set(protectedRows.map(processIdentity));
  const observed = processes.filter(item => item.pid !== snapshot.samplerPid && !protectedIds.has(processIdentity(item)));
  function describe(item) {
    const {name, pid, createdAt, executable} = item;
    const kind = paseoKind(item);
    return {name, pid, createdAt, ...(executable ? {executable} : {}), ...(kind ? {kind} : {})};
  }
  return {
    listeners: sorted(listeners),
    isolatedProtectedListeners: sorted(isolatedProtectedListeners),
    protectedProcesses: sorted(protectedRows),
    observedProcesses: sorted(observed.map(describe)),
  };
}

export function productionSnapshot(excluded = [], protectedBefore) {
  return selectProduction(windowsSnapshot(true), excluded, protectedBefore);
}

export function compareProduction(before, after) {
  function subtract(left, right) {
    const remaining = right.map(row => JSON.stringify(row));
    return left.filter(row => {
      const index = remaining.indexOf(JSON.stringify(row));
      if (index === -1) return true;
      remaining.splice(index, 1);
      return false;
    });
  }
  const afterProtected = new Set(after.protectedProcesses.map(processIdentity));
  const differences = {
    listeners: {removed: subtract(before.listeners, after.listeners), added: subtract(after.listeners, before.listeners)},
    protectedProcesses: {missing: before.protectedProcesses.filter(item => !afterProtected.has(processIdentity(item)))},
    observedProcesses: {removed: subtract(before.observedProcesses, after.observedProcesses), added: subtract(after.observedProcesses, before.observedProcesses)},
  };
  const paseoOwners = new Set(before.protectedProcesses.filter(installedPaseo).map(identity));
  differences.listeners.blockingRemoved = differences.listeners.removed.filter(row => protectedPorts.includes(row.port) || paseoOwners.has(identity(row)));
  differences.listeners.blockingAdded = after.isolatedProtectedListeners ?? [];
  if (differences.listeners.blockingRemoved.length || differences.listeners.blockingAdded.length || differences.protectedProcesses.missing.length) {
    throw Object.assign(new Error('Protected TCP listener or process identity changed'), {
      code: 'BLOCKED', differences, after,
    });
  }
  return differences;
}

function validatePort(port) {
  assert(Number.isInteger(port) && port >= 20000 && port <= 29999, 'Invalid isolation port');
  return port;
}

function endpoint(env) {
  return '127.0.0.1:' + validatePort(env.port);
}

export function childEnv(env) {
  return windowsEnv(validateRoot(env.root));
}

function cmdArg(arg) {
  assert(typeof arg === 'string' && !/[%!&|<>^\r\n\0]/.test(arg), 'Unsafe cmd argument');
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

async function invoke(env, args, {timeoutMs = 30000, launched} = {}) {
  assert.equal(env.home, path.join(validateRoot(env.root), 'home'));
  assert(!args.some(arg => /^(--(?:home|host)(?:=|$)|--$|--force$)/.test(arg)));
  const argv = [...args, '--home', env.home];
  const command = '"' + [paseo, ...argv].map(cmdArg).join(' ') + '"';
  const result = await new Promise((resolve, reject) => {
    const childEnvironment = childEnv(env);
    const spawnedAt = Date.now();
    const child = spawn(cmd, ['/d', '/v:off', '/s', '/c', command], {
      cwd: env.root, env: childEnvironment, windowsHide: true,
      windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let exitedAt;
    let receipt = {pid: child.pid, spawnedAt};
    child.once('exit', () => { exitedAt = Date.now(); });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        const tree = spawnedTree(windowsSnapshot(), {...receipt, exitedAt});
        const state = readJson(stateFile(env));
        const watched = readEgressAlert(env);
        const permitted = watched && args[0] === 'daemon' && args[1] === 'start'
          ? tree.filter(item => item.pid === child.pid)
          : tree;
        assertNoProtected(permitted, state);
        env.observe?.({cliTimeout: {command: [paseo, ...argv], ended: terminateOwned(env, permitted)}});
      } catch (error) {
        env.observe?.({cliTimeout: {command: [paseo, ...argv], error: error.message, ended: error.ended ?? []}});
        error.code = 'BLOCKED';
        reject(error);
      }
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', status => {
      clearTimeout(timer);
      let json = null;
      try {
        json = JSON.parse(stdout);
      } catch (error) {
        if (!(error instanceof SyntaxError)) return reject(error);
      }
      resolve({status, stdout, stderr, json, timedOut, launcherExitedAt: exitedAt});
    });
    if (child.pid) {
      const found = ps(`$item = Get-CimInstance Win32_Process -Filter 'ProcessId = ${child.pid}' -Property ProcessId,ParentProcessId,CreationDate
if ($item -and $item.CreationDate) {
  @{pid=$item.ProcessId;parent=$item.ParentProcessId;createdAt=$item.CreationDate.ToUniversalTime().ToString('o')} | ConvertTo-Json -Compress
} else { '{}' }`, childEnvironment);
      if (found.parent === process.pid && Date.parse(found.createdAt) >= spawnedAt) receipt = {...found, spawnedAt};
      launched?.(receipt);
    }
  });
  env.observe?.({command: [paseo, ...argv], ...result});
  return result;
}

function envFor(root, port) {
  const env = {root, home: path.join(root, 'home'), port};
  env.cli = (args, options) => {
    assert(!(args[0] === 'daemon' && ['start', 'run', 'restart', 'stop'].includes(args[1])),
      'Use startDaemon or stopDaemon for daemon lifecycle');
    return fs.existsSync(path.join(root, 'egress-ready.json'))
      ? monitored(env, () => invoke(env, args, options))
      : invoke(env, args, options);
  };
  return env;
}

export function createIsolatedEnv({root: input, excludePorts = [], reservePorts = 0, production, evidenceDir, runStartedAt = Date.now()}) {
  const root = validateRoot(input);
  if (fs.readdirSync(base, {withFileTypes: true}).some(item => /^e2e[^-]*-/i.test(item.name) && (item.isDirectory() || item.isSymbolicLink()))) {
    throw Object.assign(new Error('Another E2E isolation root exists'), {code: 'BLOCKED'});
  }
  const pinnedOpenSsl = verifyPinnedOpenSsl();
  const snapshot = windowsSnapshot();
  const runner = snapshot.processes.find(row => row.pid === process.pid);
  assert(runner?.createdAt, 'Cannot read isolation runner creation time');
  const free = availablePorts(snapshot.listeners, excludePorts);
  assert(Number.isSafeInteger(reservePorts) && reservePorts >= 0 && free.length > reservePorts, 'Not enough free isolation TCP ports');
  const pick = () => free.splice(randomInt(free.length), 1)[0];
  const env = envFor(root, pick());
  env.reserved = Array.from({length: reservePorts}, pick);
  env.evidenceDir = evidenceDir;
  env.runStartedAt = runStartedAt;
  env.pinnedOpenSsl = pinnedOpenSsl;
  env.production = production ?? productionSnapshot();
  fs.mkdirSync(root);
  fs.mkdirSync(env.home);
  const profile = childEnv(env).HOME;
  fs.writeFileSync(path.join(profile, '.gitconfig'), '[protocol]\n\tallow = never\n[protocol "file"]\n\tallow = always\n[core]\n\tautocrlf = false\n', {flag: 'wx'});
  const preexistingProcesses = [...env.production.protectedProcesses, ...env.production.observedProcesses]
    .filter(item => item.createdAt && !sameProcess(item, runner)).map(({pid, createdAt, name}) => ({pid, createdAt, name}));
  saveState(env, {...baseState(env, env.production), preexistingProcesses, node: runner, stopped: true, tree: [], adopted: [], drivers: []});
  return env;
}

function baseState(env, production) {
  const protectedIdentities = [...new Map([...production.listeners, ...production.protectedProcesses].map(row => [
    identity(row), {pid: row.pid, createdAt: row.createdAt},
  ])).values()];
  return {root: env.root, home: env.home, port: env.port, reserved: env.reserved, evidenceDir: env.evidenceDir,
    nodePath: fs.realpathSync(process.execPath), runStartedAt: env.runStartedAt, protectedIdentities};
}

export function openIsolatedEnv(input) {
  const root = validateRoot(input);
  const state = readJson(path.join(root, 'env-state.json'));
  assert(state && state.root === root && state.home === path.join(root, 'home'), 'Missing isolation state');
  return Object.assign(envFor(root, validatePort(state.port)), {reserved: (state.reserved ?? []).map(validatePort),
    evidenceDir: state.evidenceDir, runStartedAt: state.runStartedAt});
}

function lockFor(env) {
  return readJson(path.join(env.home, 'paseo.pid'));
}

function lockTargetsEnv(env, lock, snapshot) {
  return lock?.listen === endpoint(env)
    && Number.isSafeInteger(lock.pid) && lock.pid > 0
    && !snapshot.listeners.some(row => row.pid === lock.pid && protectedPorts.includes(row.port))
    && snapshot.listeners.some(row => row.port === env.port && row.address === '127.0.0.1');
}

function descendants(snapshot, ancestor) {
  return isolationTree(snapshot.processes, [ancestor]);
}

export function spawnedTree(snapshot, receipt) {
  if (!receipt.pid || !receipt.createdAt) return [];
  const eligible = snapshot.processes.filter(row => Date.parse(row.createdAt) >= receipt.spawnedAt);
  const launcher = snapshot.processes.find(row => row.pid === receipt.pid);
  if (sameProcess(launcher, receipt) && !receipt.exitedAt) return isolationTree(eligible, [launcher]);
  if (!receipt.exitedAt) return [];
  return isolationTree(eligible, [receipt]).slice(1);
}

function assertNoProtected(tree, state) {
  const protectedIds = new Set([...(state?.protectedIdentities ?? []), ...(state?.preexistingProcesses ?? [])].map(identity));
  assert(!tree.some(item => protectedIds.has(identity(item))), 'Isolation tree intersects a protected process');
}

function terminateOwned(env, tree) {
  if (!tree.length) return [];
  const ids = [...tree].reverse().map(({pid, createdAt}) => ({pid, createdAt}));
  const encoded = Buffer.from(JSON.stringify(ids), 'utf8').toString('base64');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-File', path.join(import.meta.dirname, 'terminate-owned.ps1'), encoded],
    {cwd: env.root, env: childEnv(env), encoding: 'utf8', windowsHide: true, timeout: 20000 + ids.length * 5000});
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  const ended = JSON.parse(result.stdout);
  if (ended.some(item => item.result === 'BLOCKED')) {
    throw Object.assign(new Error('A process handle check failed'), {code: 'BLOCKED', ended});
  }
  return ended;
}

function parentChain(snapshot, owner, state) {
  const [, ...parents] = processParents(owner, new Map(snapshot.processes.map(row => [row.pid, row])));
  const roots = registeredRoots(state);
  const index = parents.findIndex(parent => roots.some(root => sameProcess(parent, root)));
  if (index >= 0) return {chain: parents.slice(0, index + 1).map(row => row.pid), result: 'matched'};
  if ((parents.at(-1) ?? owner).parent > 0) return {chain: parents.map(row => row.pid), result: '父链不可得'};
  throw new Error('Available parent chain does not include the launcher');
}

function requireJson(result, operation) {
  assert.equal(result.status, 0, result.stderr || operation);
  assert(result.json && typeof result.json === 'object', operation + ' did not produce JSON');
  return result.json;
}

async function verify(env, state) {
  assert(state.start?.action === 'started', 'Start did not confirm a new daemon');
  const lock = lockFor(env);
  const snapshot = windowsSnapshot();
  assert(lockTargetsEnv(env, lock, snapshot), 'PID lock or loopback listener does not match the isolated endpoint');
  const status = requireJson(await invoke(env, ['daemon', 'status', '--json']), 'daemon status');
  assert.equal(status.pid, state.start.pid);
  assert.equal(lock.pid, state.start.pid);
  assert.equal(status.home.toLowerCase(), env.home.toLowerCase());
  assert.equal(status.listen, endpoint(env));
  assert.equal(state.start.listen, endpoint(env));
  assert.equal(state.start.home.toLowerCase(), env.home.toLowerCase());
  assert.equal(status.connectedDaemon, 'reachable');
  assert.equal(status.desktopManaged, false);
  const owner = snapshot.processes.find(item => item.pid === lock.pid);
  assert(owner && Date.parse(owner.createdAt) > state.requestedAt, 'Supervisor was not created after start was requested');
  if (state.createdAt) assert.equal(owner.createdAt, state.createdAt, 'Supervisor PID was reused');
  const tree = descendants(snapshot, owner);
  const listeners = snapshot.listeners.filter(row => row.port === env.port);
  assert(listeners.length > 0 && listeners.every(row => row.address === '127.0.0.1' && tree.some(item => item.pid === row.pid)),
    'The isolation port has a non-loopback or unrelated listener');
  assertNoProtected(tree, state);
  const reservedPids = snapshot.listeners.filter(row => protectedPorts.includes(row.port)).map(row => row.pid);
  assert(!tree.some(item => reservedPids.includes(item.pid)), 'Supervisor tree intersects a reserved listener');
  const ancestry = parentChain(snapshot, owner, state);
  const proof = {
    pid: owner.pid, createdAt: owner.createdAt, listen: status.listen, lock, listeners, tree, ancestry,
    startRequestedAt: new Date(state.requestedAt).toISOString(), protectedIdentities: state.protectedIdentities, reservedPids,
  };
  env.observe?.({ownership: proof});
  return proof;
}

async function graceful(env, candidate) {
  const lock = lockFor(env);
  const snapshot = windowsSnapshot();
  assert(lockTargetsEnv(env, lock, snapshot), 'Cannot issue stop against an unverified endpoint');
  const state = candidate ?? readJson(stateFile(env));
  const owner = snapshot.processes.find(row => row.pid === lock.pid);
  assert(owner?.createdAt && state && Date.parse(owner.createdAt) >= state.requestedAt, 'Isolated supervisor identity unavailable');
  if (state.start?.pid) assert.equal(owner.pid, state.start.pid);
  if (state.createdAt) assert.equal(owner.createdAt, state.createdAt);
  const tree = descendants(snapshot, owner);
  const listeners = snapshot.listeners.filter(row => row.port === env.port);
  assert(listeners.every(row => row.address === '127.0.0.1' && tree.some(item => item.pid === row.pid)), 'Stop endpoint outside the isolated tree');
  assertNoProtected(tree, state);
  return invoke(env, ['daemon', 'stop', '--json', '--timeout', '15'], {timeoutMs: 25000});
}

async function monitored(env, operation) {
  armEgress(env);
  assertEgress(env);
  const value = await operation();
  await egressGuards.get(env)?.stopping;
  assertEgress(env);
  return value;
}

function armEgress(env) {
  if (egressGuards.has(env)) return;
  const guard = {};
  guard.timer = setInterval(() => {
    if (guard.stopping) return;
    try {
      assertEgress(env);
    } catch {
      try {
        if (lockFor(env)?.listen === endpoint(env)) {
          guard.stopping = graceful(env).then(
            result => env.observe?.({egressStop: result.status}),
            error => env.observe?.({egressStopError: error.message}),
          );
        }
      } catch (error) {
        env.observe?.({egressStopError: error.message});
      }
    }
  }, 100);
  guard.timer.unref();
  egressGuards.set(env, guard);
}

async function disarmEgress(env) {
  const guard = egressGuards.get(env);
  if (!guard) return;
  clearInterval(guard.timer);
  egressGuards.delete(env);
  await guard.stopping;
}

export async function startEgressMonitor(env) {
  await startEgress(env, childEnv(env));
  armEgress(env);
  return {
    assertClean: () => assertEgress(env),
    snapshot: () => readEgress(env, {live: true}),
    releaseGuard: () => disarmEgress(env),
    async stop() {
      await disarmEgress(env);
      if (env.egress) return env.egress;
      await waitGone(await stopEgress(env));
      return readEgress(env);
    },
  };
}

async function block(env, error, candidate) {
  const blocked = new Error('Isolation ownership check failed: ' + error.message, {cause: error});
  blocked.code = 'BLOCKED';
  try {
    if (lockFor(env)) {
      const result = await graceful(env, candidate);
      env.observe?.({blockedStopStatus: result.status});
    }
  } catch (stopError) {
    env.observe?.({blockedStopError: stopError.message});
  }
  throw blocked;
}

function requiredDaemonConfig(env) {
  const providers = Object.fromEntries([
    'claude', 'codex', 'copilot', 'opencode', 'pi', 'omp', 'antigravity', 'fx', 'hoplite', 'muse',
  ].map(id => [id, {enabled: false}]));
  return [
    ['daemon.listen', endpoint(env)], ['daemon.relay.enabled', false],
    ['daemon.usage.enabled', false], ['features.dictation.enabled', false],
    ['features.voiceMode.enabled', false], ['agents.resumeOnStartup', false],
    ['agents.providers', providers], ['pluginsEnabled', true],
  ];
}

export function verifyDaemonConfig(env) {
  const config = readJson(path.join(env.home, 'config.json'));
  for (const [key, expected] of requiredDaemonConfig(env)) {
    const value = key.split('.').reduce((at, part) => at?.[part], config);
    if (key === 'agents.providers') {
      for (const [id, rule] of Object.entries(expected)) assert.deepEqual(value?.[id]?.enabled, rule.enabled, id);
    } else assert.deepEqual(value, expected, key);
  }
  return config;
}

export async function configureDaemon(env) {
  assert(!lockFor(env), 'An isolated daemon lock still exists');
  for (const [key, value] of requiredDaemonConfig(env)) {
    const argument = typeof value === 'string' ? value : JSON.stringify(value);
    requireJson(await env.cli(['daemon', 'config', 'set', key, argument, '--json']), key);
    const readBack = requireJson(await env.cli(['daemon', 'config', 'get', key, '--json']), key);
    assert.deepEqual(readBack.value, value, key);
  }
  return verifyDaemonConfig(env);
}

export async function startDaemon(env, {configure = true, expectedReserved = []} = {}) {
  const previous = readJson(stateFile(env));
  const lock = lockFor(env);
  if (lock) {
    validateDaemonPidLock(env, lock, windowsSnapshot().processes, [previous, ...(previous?.adopted ?? [])].filter(Boolean));
    throw Object.assign(new Error('An isolated daemon lock still exists'), {code: 'BLOCKED'});
  }
  if (previous) {
    assert(previous.stopped === true && previous.tree, 'Previous isolated daemon stop is unconfirmed');
    await waitGone(previous.tree);
  }
  if (configure) await configureDaemon(env);
  else verifyDaemonConfig(env);
  const snapshot = windowsSnapshot();
  assert(!snapshot.listeners.some(row => [env.port, ...(env.reserved ?? [])].includes(row.port)), 'Isolation port became occupied');
  const production = env.production ?? productionSnapshot();
  await startEgressMonitor(env);
  const state = {...baseState(env, production), preexistingProcesses: previous?.preexistingProcesses ?? [],
    adopted: previous?.adopted ?? [], drivers: previous?.drivers ?? [],
    runners: previous?.runners ?? [],
    node: snapshot.processes.find(item => item.pid === process.pid), requestedAt: Date.now()};
  if (expectedReserved.length) state.expectedReserved = expectedReserved;
  assert(state.node, 'Cannot read smoke process creation time');
  saveState(env, state);
  try {
    const result = await monitored(env, () => invoke(env, ['daemon', 'start', '--timeout', '45', '--json'], {
      timeoutMs: 55000,
      launched(receipt) {
        state.launcherPid = receipt.pid;
        state.launcherSpawnedAt = receipt.spawnedAt;
        state.launcherCreatedAt = receipt.createdAt;
        saveState(env, state);
      },
    }));
    state.start = requireJson(result, 'daemon start');
    state.launcherExitedAt = result.launcherExitedAt;
    saveState(env, state);
    const {pid, createdAt, listen, tree} = await monitored(env, () => verify(env, state));
    saveState(env, {...state, pid, createdAt, listen, tree, stopped: false});
    assertEgress(env);
    return {pid, createdAt, listen};
  } catch (error) {
    if (error.code === 'EGRESS_BLOCKED' || readEgressAlert(env)) {
      throw Object.assign(error, {code: 'EGRESS_BLOCKED'});
    }
    return block(env, error);
  }
}

export async function daemonState(env) {
  const result = requireJson(await env.cli(['daemon', 'status', '--json'], {timeoutMs: 90000}), 'daemon status');
  assert(['running', 'stopped'].includes(result.localDaemon), 'Unrecognized daemon state');
  return result.localDaemon;
}

export async function adoptDaemon(env, {since, start}) {
  const prior = readJson(stateFile(env));
  const current = windowsSnapshot();
  const lock = lockFor(env);
  const owner = current.processes.find(row => row.pid === lock?.pid);
  const established = owner && prior?.pid === owner.pid && owner.createdAt === prior.createdAt && prior.stopped !== true;
  const trial = established ? prior : {...prior, root: env.root, home: env.home, port: env.port, requestedAt: since,
    node: current.processes.find(item => item.pid === process.pid), start, launcherPid: undefined, launcherSpawnedAt: undefined,
    launcherCreatedAt: undefined, launcherExitedAt: undefined,
    pid: undefined, createdAt: undefined, stopped: false};
  try {
    assert(prior && owner && Number.isFinite(trial.requestedAt), 'Daemon adoption identity missing');
    verifyDaemonConfig(env);
    const {pid, createdAt, listen, tree} = await verify(env, trial);
    if (!established) {
      const adopted = [...(prior.adopted ?? []), {pid, createdAt, listen}];
      saveState(env, {...trial, pid, createdAt, listen, tree, adopted});
    }
    assertEgress(env);
    return {pid, createdAt, listen};
  } catch (error) {
    if (!established && !start) return block(env, error);
    return block(env, error, trial);
  }
}

export function liveBaseline() {
  const sample = productionSnapshot();
  return {listeners: sample.listeners, protected: sample.protectedProcesses, processes: sample.observedProcesses};
}

export function quickLiveCheck(baseline, excluded = []) {
  const before = {listeners: baseline.listeners, protectedProcesses: baseline.protected, observedProcesses: baseline.processes};
  try {
    return {equal: true, diffs: compareProduction(before, productionSnapshot(excluded, baseline.protected))};
  } catch (error) {
    if (error.code !== 'BLOCKED') throw error;
    return {equal: false, diffs: error.differences};
  }
}

function matchingProcess(snapshot, record) {
  return snapshot.processes.some(item => item.pid === record.pid && item.createdAt === record.createdAt);
}

async function waitGone(tree) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const snapshot = windowsSnapshot();
    if (!tree.some(old => matchingProcess(snapshot, old))) return;
    await delay(250);
  }
  throw new Error('An isolated daemon process is still present');
}

export async function stopDaemon(env) {
  const state = readJson(stateFile(env));
  if (!state && !lockFor(env)) return;
  if (!lockFor(env) && state) {
    const snapshot = windowsSnapshot();
    assert(!snapshot.listeners.some(row => row.port === env.port), 'Isolated port still has a listener');
    const launcher = {pid: state.launcherPid, createdAt: state.launcherCreatedAt,
      spawnedAt: state.launcherSpawnedAt ?? state.requestedAt, exitedAt: state.launcherExitedAt};
    const tracked = new Map([state, launcher, ...(state.tree ?? [])].filter(row => row.createdAt).map(row => [identity(row), row]));
    for (const sample of readEgress(env).samples) {
      if (sample.at < state.requestedAt || !sample.processes) continue;
      const roots = sample.processes.filter(row => row.createdAt && tracked.has(identity(row)));
      for (const row of isolationTree(sample.processes, roots)) tracked.set(identity(row), row);
    }
    const unreaped = state.stopped ? [] : spawnedTree(snapshot, launcher);
    assert(!unreaped.length, 'Startup launcher or its descendants are still live');
    const tree = [...tracked.values()];
    await waitGone(tree);
    if (!state.stopped) saveState(env, {...state, tree, stopped: true});
    return;
  }
  try {
    assert(state?.pid === state?.start?.pid && state?.createdAt && state?.tree, 'Missing established daemon identity');
    const proof = await verify(env, state);
    state.tree = proof.tree;
    saveState(env, state);
    const stop = await graceful(env);
    if (stop.status !== 0 && matchingProcess(windowsSnapshot(), proof)) {
      if (readEgressAlert(env)) throw Object.assign(new Error('Only graceful stop is allowed after an egress violation'), {code: 'EGRESS_BLOCKED'});
      const fresh = await verify(env, state);
      assert(Number.isSafeInteger(state.launcherPid) && Number.isFinite(state.launcherSpawnedAt), 'No spawn ancestry for forced stop');
      const fromLaunch = spawnedTree(windowsSnapshot(), {pid: state.launcherPid, createdAt: state.launcherCreatedAt,
        spawnedAt: state.launcherSpawnedAt, exitedAt: state.launcherExitedAt});
      const proven = new Set(fromLaunch.map(identity));
      assert(fresh.tree.every(row => proven.has(identity(row))), 'Daemon tree cannot be proven as a spawn descendant');
      assertNoProtected(fresh.tree, state);
      env.observe?.({forcedStop: terminateOwned(env, fresh.tree)});
    }
    await waitGone(state.tree);
    saveState(env, {...state, stopped: true});
    env.observe?.({gone: state.tree});
  } catch (error) {
    if (error.ended) env.observe?.({forcedStop: error.ended});
    if (error.code === 'EGRESS_BLOCKED') throw error;
    return block(env, error);
  }
}

export async function destroyIsolatedEnv(env) {
  const root = validateRoot(env.root);
  assert.equal(env.home, path.join(root, 'home'));
  if (!fs.existsSync(root)) return;
  await disarmEgress(env);
  try {
    if (readEgressAlert(env) && lockFor(env)) {
      const stop = await graceful(env);
      assert.equal(stop.status, 0, stop.stderr);
    }
    await stopDaemon(env);
    await waitGone(await stopEgress(env));
  } finally {
    archiveEgress(env);
  }
  fs.rmSync(validateRoot(root), {recursive: true, maxRetries: 3});
  assertArchivedEgress(env);
}

function assertArchivedEgress(env) {
  if (env.egress.violations.length || env.egress.coverage.some(row => row.kind === 'sample-gap')) {
    throw Object.assign(new Error('Isolation egress violation or coverage gap'), {code: 'EGRESS_BLOCKED'});
  }
}

function archiveEgress(env) {
  const log = path.join(env.home, 'daemon.log');
  let daemonLog = null;
  if (fs.existsSync(log)) {
    const stat = fs.lstatSync(log);
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, log);
    const directory = evidenceDirectory(env.root, env.evidenceDir);
    fs.mkdirSync(directory, {recursive: true});
    daemonLog = path.join(directory, path.basename(env.root) + '-daemon.log');
    fs.copyFileSync(log, daemonLog);
  }
  env.egress = readEgress(env);
  env.observe?.({egress: env.egress, daemonLog});
}

export async function cleanupRoot(input, observe) {
  const root = validateRoot(input);
  if (!fs.existsSync(root)) return;
  const state = readJson(path.join(root, 'env-state.json'));
  const home = path.join(root, 'home');
  if (!state) {
    assert(!fs.existsSync(path.join(home, 'paseo.pid')), 'Missing ownership state for a PID lock');
    const env = {root, home, observe};
    await waitGone(await stopEgress(env));
    archiveEgress(env);
    fs.rmSync(validateRoot(root), {recursive: true, maxRetries: 3});
    assertArchivedEgress(env);
    return;
  }
  assert.equal(state.root, root);
  assert.equal(state.home, home);
  const env = openIsolatedEnv(root);
  env.observe = observe;
  if (state.drivers?.length) {
    const snapshot = windowsSnapshot();
    const live = state.drivers.filter(record => matchingProcess(snapshot, record));
    assertNoProtected(live, state);
    env.observe?.({driversEnded: terminateOwned(env, live)});
    await waitGone(live);
    saveState(env, {...state, drivers: []});
  }
  await destroyIsolatedEnv(env);
}
