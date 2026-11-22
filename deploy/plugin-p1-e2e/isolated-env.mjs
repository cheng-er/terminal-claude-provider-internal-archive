import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {randomInt} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {cmd, powershell, paseoRoot, windowsEnv} from './windows-runtime.mjs';
import {assertEgress, identity, lineage, readEgress, readEgressAlert, startEgress, stopEgress} from './egress.mjs';

const base = path.resolve('D:/CCSwitch/tmp');
const paseo = path.join(paseoRoot, 'resources/bin/paseo.cmd');
const protectedPorts = [6767, 16868, 18468, 18470, 19468, 19660, 19662];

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
  const pending = file + '.pending';
  fs.writeFileSync(pending, JSON.stringify(state, null, 2), {flag: 'wx'});
  fs.renameSync(pending, file);
}

function ps(script) {
  const encoded = Buffer.from("$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n" + script, 'utf16le');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded.toString('base64')],
    {encoding: 'utf8', windowsHide: true, timeout: 20000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

function windowsSnapshot(includeNames = false) {
  const fields = includeNames ? ',Name' : '';
  const details = includeNames ? '; name = $_.Name' : '';
  const classifyPaseo = includeNames ? String.raw`
$paseo = @(Get-CimInstance Win32_Process -Filter "Name LIKE '%Paseo%'" -Property ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath,CommandLine | ForEach-Object {
  $line = $_.CommandLine
  if (-not $line -or -not $_.CreationDate) { throw "Paseo classification unavailable for PID $($_.ProcessId)" }
  $kind = if ($line -match '(?:^|[\s"])--type=') { 'desktop-child' }
    elseif ($line -match '(?:^|[\s"])--test(?:[=\s"]|$)') { 'test' }
    elseif ($line -match '[\\/]resources[\\/]bin[\\/]' -and $line -match '[@]getpaseo[\\/]cli[\\/]dist[\\/]index\.js') { 'cli' }
    else { 'other' }
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; createdAt = $_.CreationDate.ToUniversalTime().ToString('o'); name = $_.Name; executable = $_.ExecutablePath; kind = $kind }
})
$processes = @($processes | Where-Object name -NotMatch 'paseo') + $paseo
` : '';
  return ps(`
$listeners = @(Get-NetTCPConnection -State Listen | ForEach-Object {
  @{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess }
})
$processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate${fields} | ForEach-Object {
  $createdAt = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') }
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; createdAt = $createdAt${details} }
})
${classifyPaseo}
ConvertTo-Json -Compress @{ listeners = $listeners; processes = $processes; samplerPid = $PID } -Depth 4
`);
}

function processIdentity({pid, createdAt}) {
  return pid + '@' + createdAt;
}

export function selectProduction(snapshot, excluded = [], protectedBefore) {
  const isolated = new Set(excluded.map(processIdentity));
  const processes = snapshot.processes.filter(item => !isolated.has(processIdentity(item)));
  const owners = new Map(processes.map(item => [item.pid, item]));
  const excludedPids = new Set(snapshot.processes.filter(item => isolated.has(processIdentity(item))).map(item => item.pid));
  function sorted(rows) {
    return rows.sort((a, b) => a.pid - b.pid || JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  const listeners = snapshot.listeners.filter(row => !excludedPids.has(row.pid)).map(({address, port, pid}) => {
    const owner = owners.get(pid);
    assert(owner?.createdAt, `Creation time unavailable for TCP listener ${address}:${port} PID ${pid}`);
    return {address, port, pid, createdAt: owner.createdAt};
  });
  const listenerPids = new Set(listeners.map(row => row.pid));
  const candidates = new Map();
  function protect(item) {
    if (item.pid === snapshot.samplerPid && !listenerPids.has(item.pid)) return;
    assert(item.createdAt, `Creation time unavailable for protected PID ${item.pid}`);
    candidates.set(processIdentity(item), item);
  }
  function liveParent(child) {
    const parent = owners.get(child.parent);
    return parent?.createdAt && parent.createdAt <= child.createdAt && parent.pid !== child.pid ? parent : null;
  }
  for (const pid of listenerPids) {
    const owner = owners.get(pid);
    protect(owner);
    const ancestors = new Set([owner.pid]);
    let child = owner;
    while (!/^explorer\.exe$/i.test(child.name)) {
      const parent = liveParent(child);
      if (!parent || ancestors.has(parent.pid)) break;
      ancestors.add(parent.pid);
      protect(parent);
      child = parent;
    }
  }
  for (const item of processes) {
    if (item.kind !== 'desktop-child') continue;
    const parent = liveParent(item);
    if (parent?.kind === 'other' && /^paseo\.exe$/i.test(parent.name)) {
      protect(parent);
      protect(item);
    }
  }
  const protectedRows = protectedBefore
    ? protectedBefore.flatMap(record => {
      const current = owners.get(record.pid);
      return current && current.createdAt === record.createdAt ? [current] : [];
    })
    : [...candidates.values()];
  const protectedIds = new Set(protectedRows.map(processIdentity));
  const observed = processes.filter(item => item.pid !== snapshot.samplerPid && !protectedIds.has(processIdentity(item)));
  function describe({name, pid, createdAt, executable, kind}) {
    return {name, pid, createdAt, ...(executable ? {executable} : {}), ...(kind ? {kind} : {})};
  }
  return {
    listeners: sorted(listeners),
    protectedProcesses: sorted(protectedRows.map(describe)),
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
  if (differences.listeners.removed.length || differences.listeners.added.length || differences.protectedProcesses.missing.length) {
    throw Object.assign(new Error('Non-isolated TCP listeners changed or a protected process identity disappeared'), {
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
    child.once('exit', () => { exitedAt = Date.now(); });
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        const tree = spawnedTree(windowsSnapshot(), {pid: child.pid, spawnedAt, exitedAt});
        const receipt = readJson(stateFile(env));
        const watched = readEgressAlert(env);
        const permitted = watched && args[0] === 'daemon' && args[1] === 'start'
          ? tree.filter(item => item.pid === child.pid)
          : tree;
        assertNoProtected(permitted, receipt);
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
      resolve({status, stdout, stderr, json, timedOut});
    });
    if (child.pid) launched?.(child.pid, spawnedAt);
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

export function createIsolatedEnv({root: input, excludePorts = [], production}) {
  const root = validateRoot(input);
  const occupied = new Set(windowsSnapshot().listeners.map(row => row.port).concat(excludePorts));
  const free = Array.from({length: 10000}, (_, index) => 20000 + index).filter(port => !occupied.has(port));
  assert(free.length > 0, 'No free E2E1 TCP port');
  const env = envFor(root, free[randomInt(free.length)]);
  env.production = production ?? productionSnapshot();
  fs.mkdirSync(root);
  fs.mkdirSync(env.home);
  const profile = childEnv(env).HOME;
  fs.writeFileSync(path.join(profile, '.gitconfig'), '[protocol]\n\tallow = never\n[protocol "file"]\n\tallow = always\n[core]\n\tautocrlf = false\n', {flag: 'wx'});
  return env;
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
  return lineage(snapshot.processes, [ancestor]);
}

export function spawnedTree(snapshot, receipt) {
  if (!receipt.pid) return [];
  const eligible = snapshot.processes.filter(row => Date.parse(row.createdAt) >= receipt.spawnedAt);
  const launcher = snapshot.processes.find(row => row.pid === receipt.pid);
  if (launcher && !receipt.exitedAt) {
    assert(eligible.includes(launcher) && (!receipt.createdAt || launcher.createdAt === receipt.createdAt), 'Launcher identity changed');
    return lineage(eligible, [launcher]);
  }
  const roots = eligible.filter(row => row.parent === receipt.pid && (!receipt.exitedAt || Date.parse(row.createdAt) <= receipt.exitedAt));
  if (launcher) assert(roots.every(item => item.createdAt < launcher.createdAt), 'Launcher PID was reused');
  return lineage(eligible, roots);
}

function assertNoProtected(tree, state) {
  const protectedIds = new Set((state?.protectedIdentities ?? []).map(identity));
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
  const chain = [];
  let child = owner;
  while (child.parent > 0) {
    const parent = snapshot.processes.find(item => item.pid === child.parent);
    if (!parent || parent.createdAt > child.createdAt || chain.includes(parent.pid)) {
      return {chain, result: '父链不可得'};
    }
    chain.push(parent.pid);
    if ((parent.pid === state.launcherPid && Date.parse(parent.createdAt) >= state.requestedAt)
      || (parent.pid === state.node.pid && parent.createdAt === state.node.createdAt)) {
      return {chain, result: 'matched'};
    }
    child = parent;
  }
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

async function graceful(env) {
  const lock = lockFor(env);
  const snapshot = windowsSnapshot();
  assert(lockTargetsEnv(env, lock, snapshot), 'Cannot issue stop against an unverified endpoint');
  const state = readJson(stateFile(env));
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
  assertEgress(env);
  let emergencyStop;
  const timer = setInterval(() => {
    if (emergencyStop) return;
    try {
      assertEgress(env);
    } catch {
      try {
        if (lockFor(env)?.listen === endpoint(env)) {
          emergencyStop = graceful(env).then(
            result => env.observe?.({egressStop: result.status}),
            error => env.observe?.({egressStopError: error.message}),
          );
        }
      } catch (error) {
        env.observe?.({egressStopError: error.message});
      }
    }
  }, 100);
  try {
    const value = await operation();
    if (emergencyStop) await emergencyStop;
    assertEgress(env);
    return value;
  } finally {
    clearInterval(timer);
    if (emergencyStop) await emergencyStop;
  }
}

async function block(env, error) {
  const blocked = new Error('Isolation ownership check failed: ' + error.message, {cause: error});
  blocked.code = 'BLOCKED';
  try {
    if (lockFor(env)) {
      const result = await graceful(env);
      env.observe?.({blockedStopStatus: result.status});
    }
  } catch (stopError) {
    env.observe?.({blockedStopError: stopError.message});
  }
  throw blocked;
}

export async function configureDaemon(env) {
  assert(!lockFor(env), 'An isolated daemon lock still exists');
  const providers = Object.fromEntries([
    'claude', 'codex', 'copilot', 'opencode', 'pi', 'omp', 'antigravity', 'fx', 'hoplite', 'muse',
  ].map(id => [id, {enabled: false}]));
  const config = [
    ['daemon.listen', endpoint(env)], ['daemon.relay.enabled', false],
    ['daemon.usage.enabled', false], ['features.dictation.enabled', false],
    ['features.voiceMode.enabled', false], ['agents.resumeOnStartup', false],
    ['agents.providers', providers], ['pluginsEnabled', true],
  ];
  for (const [key, value] of config) {
    const argument = typeof value === 'string' ? value : JSON.stringify(value);
    requireJson(await env.cli(['daemon', 'config', 'set', key, argument, '--json']), key);
    const readBack = requireJson(await env.cli(['daemon', 'config', 'get', key, '--json']), key);
    assert.deepEqual(readBack.value, value, key);
  }
}

export async function startDaemon(env) {
  const previous = readJson(stateFile(env));
  assert(!lockFor(env), 'An isolated daemon lock still exists');
  if (previous) {
    assert(previous.stopped === true && previous.tree, 'Previous isolated daemon stop is unconfirmed');
    await waitGone(previous.tree);
  }
  await configureDaemon(env);
  const snapshot = windowsSnapshot();
  assert(!snapshot.listeners.some(row => row.port === env.port), 'Isolation port became occupied');
  const production = env.production ?? productionSnapshot();
  const protectedIdentities = [...new Map([...production.listeners, ...production.protectedProcesses].map(row => [
    identity(row), {pid: row.pid, createdAt: row.createdAt},
  ])).values()];
  await startEgress(env, childEnv(env));
  const state = {root: env.root, home: env.home, port: env.port, protectedIdentities,
    node: snapshot.processes.find(item => item.pid === process.pid), requestedAt: Date.now()};
  assert(state.node, 'Cannot read smoke process creation time');
  saveState(env, state);
  try {
    const result = await monitored(env, () => invoke(env, ['daemon', 'start', '--timeout', '45', '--json'], {
      timeoutMs: 55000,
      launched(pid, spawnedAt) {
        state.launcherPid = pid;
        state.launcherSpawnedAt = spawnedAt;
        saveState(env, state);
      },
    }));
    state.start = requireJson(result, 'daemon start');
    saveState(env, state);
    const {pid, createdAt, listen, tree} = await monitored(env, () => verify(env, state));
    saveState(env, {...state, pid, createdAt, listen, tree});
    assertEgress(env);
    return {pid, createdAt, listen};
  } catch (error) {
    if (error.code === 'EGRESS_BLOCKED' || readEgressAlert(env)) {
      throw Object.assign(error, {code: 'EGRESS_BLOCKED'});
    }
    return block(env, error);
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
    const tracked = readEgress(env).samples.filter(row => row.at >= state.requestedAt).flatMap(row => row.processes ?? []);
    const unreaped = state.stopped ? [] : spawnedTree(snapshot, {pid: state.launcherPid, spawnedAt: state.launcherSpawnedAt ?? state.requestedAt});
    assert(!unreaped.length, 'Startup launcher or its descendants are still live');
    const tree = [...new Map([...(state.tree ?? []), ...tracked].map(item => [identity(item), item])).values()];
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
      state.tree = fresh.tree;
      saveState(env, state);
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
  if (env.egress.violations.length) throw Object.assign(new Error('Isolation egress violation'), {code: 'EGRESS_BLOCKED'});
}

function archiveEgress(env) {
  const log = path.join(env.home, 'daemon.log');
  let daemonLog = null;
  if (fs.existsSync(log)) {
    const stat = fs.lstatSync(log);
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, log);
    const evidenceDirectory = path.resolve(import.meta.dirname, '../../../runs/e2e1');
    fs.mkdirSync(evidenceDirectory, {recursive: true});
    daemonLog = path.join(evidenceDirectory, path.basename(env.root) + '-daemon.log');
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
    if (env.egress.violations.length) throw Object.assign(new Error('Isolation egress violation'), {code: 'EGRESS_BLOCKED'});
    return;
  }
  assert.equal(state.root, root);
  assert.equal(state.home, home);
  const env = envFor(root, validatePort(state.port));
  env.observe = observe;
  await destroyIsolatedEnv(env);
}
