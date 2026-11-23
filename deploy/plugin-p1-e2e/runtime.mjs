import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import * as isolation from './isolated-env.mjs';
import {availablePorts, blocked, checkOrdinaryPath, classifyDaemonListeners, saveIsolationState, validateDaemonPidLock, validateSpecPaths} from './isolated-env-ext.mjs';
import {isChildProcess, isolationTree, registeredRoots, sameProcess as same} from './process-tree.mjs';
import {cleanupHandoffFile, mergeCleanupEgress, readCleanupHandoff} from './cleanup-handoff.mjs';

const cmd = process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const boundary = ['childEnv', 'createIsolatedEnv', 'configureDaemon', 'verifyDaemonConfig', 'startDaemon', 'stopDaemon', 'adoptDaemon',
  'destroyIsolatedEnv', 'cleanupRoot', 'openIsolatedEnv', 'startEgressMonitor', 'productionSnapshot', 'selectProduction', 'compareProduction'];
const pluginId = 'terminal-claude-provider';

function ps(script, env) {
  const body = Buffer.from("$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n" + script, 'utf16le');
  const result = spawnSync(cmd, ['-NoProfile', '-NonInteractive', '-EncodedCommand', body.toString('base64')],
    {env, encoding: 'utf8', timeout: 20_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024});
  if (result.status !== 0) throw blocked('BLOCKED', 'Windows ownership boundary failed');
  return JSON.parse(result.stdout);
}

export function processSnapshot(env = process.env, scopedPorts = []) {
  if (!scopedPorts.every(port => Number.isInteger(port) && port > 0 && port <= 65535)) throw blocked('BLOCKED', 'invalid inventory port');
  const tcp = scopedPorts.length ? 'Get-NetTCPConnection' : 'Get-NetTCPConnection -State Listen';
  const portOwners = scopedPorts.length ? `$connections | Where-Object LocalPort -in @(${scopedPorts.join(',')}) | Select-Object -ExpandProperty OwningProcess` : '';
  return ps(String.raw`
$procs = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath,CommandLine | ForEach-Object {
  $kind = $null
  if ($_.Name -eq 'Paseo.exe') {
    $kind = if ($_.CommandLine -match '(?:^|[\s"])--type=') { 'desktop-child' }
      elseif ($_.CommandLine -match 'node-script|[@]getpaseo[\\/]cli|node-entrypoint-runner') { 'cli' }
      else { 'other' }
  }
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; createdAt = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') };
     name = $_.Name; executable = $_.ExecutablePath; command = $_.CommandLine; kind = $kind }
})
$connections = @(${tcp})
$listeners = @($connections | Where-Object State -eq 'Listen' | ForEach-Object {
  @{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess }
})
ConvertTo-Json -Compress -Depth 5 @{ processes = $procs; listeners = $listeners; samplerPid = $PID; portOwners = @(${portOwners}) }
`, env);
}

export function inventoryIdentities(pids, env = process.env) {
  if (!pids.length || !pids.every(pid => Number.isSafeInteger(pid) && pid > 0 && pid <= 0xffffffff)) {
    throw blocked('BLOCKED', 'invalid inventory identity query');
  }
  const filter = pids.map(pid => 'ProcessId = ' + pid).join(' OR ');
  return ps(`$rows = @(Get-CimInstance Win32_Process -Filter '${filter}' -Property ProcessId,CreationDate | ForEach-Object {
  @{pid = $_.ProcessId; createdAt = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') }}
})
ConvertTo-Json -InputObject $rows -Compress`, env);
}

export function lastJson(text) {
  const lines = text.trim().split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0; index--) {
    if (!lines[index].startsWith('{') && !lines[index].startsWith('[')) continue;
    try { return JSON.parse(lines.slice(index).join('\n')); } catch { continue; }
  }
  return null;
}

function killIdentity(record, env) {
  if (!Number.isSafeInteger(record?.pid) || record.pid <= 0 || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(record.createdAt)) {
    throw blocked('BLOCKED', 'invalid process identity');
  }
  return ps(`
$p = Get-Process -Id ${record.pid}
$null = $p.Handle
$current = Get-CimInstance Win32_Process -Filter 'ProcessId = ${record.pid}'
if (!$current -or $current.CreationDate.ToUniversalTime().ToString('o') -cne '${record.createdAt}') { throw 'process identity changed' }
$p.Kill()
if (!$p.WaitForExit(5000)) { throw 'process stayed alive' }
ConvertTo-Json -Compress @{ pid = $p.Id; killed = $true }
`, env);
}

function absent(file) {
  if (fs.lstatSync(file, {throwIfNoEntry: false})) throw blocked('BLOCKED', `unexpected path ${file}`);
}

function readOptional(file) {
  checkOrdinaryPath(file);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : null;
}

export function createRuntime({deadline, adapter = isolation}) {
  const missing = boundary.filter(name => typeof adapter[name] !== 'function');
  if (missing.length) throw blocked('E2E_ISOLATION_NOT_READY', missing.join(', '));
  const states = new WeakMap();
  const statePath = env => path.join(env.root, 'env-state.json');
  const envState = env => readOptional(statePath(env));
  const pidLock = env => readOptional(path.join(env.home, 'paseo.pid'));
  const snapshot = env => processSnapshot(adapter.childEnv(env));
  const readConfig = env => readOptional(path.join(env.home, 'config.json'));
  const protect = env => states.get(env);

  function updateState(env, update) {
    const previous = envState(env);
    if (!previous || previous.root !== env.root || previous.home !== env.home || previous.port !== env.port) {
      throw blocked('BLOCKED', 'missing or mismatched isolation state');
    }
    const next = update(previous);
    if (isDeepStrictEqual(previous, next)) return;
    const file = statePath(env);
    saveIsolationState(file, file + '.driver-pending', next);
  }

  function updateDrivers(env, update) {
    updateState(env, previous => ({...previous, drivers: update(previous.drivers ?? [])}));
  }

  function deadlineMs() {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw blocked('E2E_TIMEOUT', '60 minute cap');
    return remaining;
  }

  function quick(env, current = snapshot(env)) {
    const lock = pidLock(env);
    const registered = envState(env);
    const owner = current.processes.find(row => row.pid === lock?.pid);
    const record = [registered, ...(registered?.adopted ?? [])].find(row => same(row, owner));
    const rollback = /^e2e3-/i.test(path.basename(env.root));
    const tree = record ? isolationTree(current.processes, [owner], registered.preexistingProcesses, {rollback}) : [];
    const listenerEvidence = classifyDaemonListeners(current.listeners, tree, env, {expectedReserved: registered?.expectedReserved});
    if (listenerEvidence.violations.length) {
      throw Object.assign(blocked('BLOCKED', 'isolated or reserved listener changed'), {evidence: listenerEvidence.violations});
    }
    const unsafeChild = tree.find(item => /^(?:claude|agy)(?:\.exe)?$/i.test(item.name ?? '') ||
      /[\\/](?:bridge|coordinator)\.mjs(?:["\s]|$)/i.test(item.command ?? ''));
    if (unsafeChild) throw blocked('BLOCKED', 'unexpected provider process in isolation tree');
    const baseline = protect(env).baseline;
    const live = adapter.selectProduction(current, tree, baseline.protectedProcesses);
    const diffs = adapter.compareProduction(baseline, live);
    absent(path.join(env.root, 'profile/.paseo'));
    absent(path.join(env.root, 'no-claude/claude.exe'));
    protect(env).monitor.assertClean();
    return {live, diffs, additionalListeners: listenerEvidence.additional};
  }

  function driverContext(env) {
    const state = protect(env);
    const recorded = envState(env);
    const baseline = state.baseline;
    const productionRoots = baseline.protectedProcesses.filter(row => row.protection?.some(reason =>
      reason === 'listener-owner' || reason === 'desktop-main'));
    return {root: env.root, production: [...baseline.protectedProcesses, ...baseline.observedProcesses],
      productionRoots, preexisting: recorded?.preexistingProcesses, runIdentities: [state.runner, ...registeredRoots(recorded)],
      adopted: recorded?.adopted ?? [], runStartedAt: env.runStartedAt,
      ports: [env.port, ...(env.reserved ?? [])]};
  }

  async function runChild(env, file, argv, {driver = false, drill = false, track = true, onCheckpoint, cwd = env.root, childEnv: providedEnv} = {}) {
    const allowedMs = Math.min(300_000, deadlineMs());
    const childEnv = providedEnv ?? adapter.childEnv(env);
    const inspectChild = driver || drill || track || fs.existsSync(env.root);
    const census = () => processSnapshot(childEnv);
    const spawnedAt = Date.now();
    const stdio = driver ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['ignore', 'pipe', 'pipe'];
    const child = spawn(file, argv, {cwd, env: childEnv, windowsHide: true, stdio});
    const ready = driver ? new Promise(resolve => child.once('message', resolve)) : null;
    const audit = [];
    const dropped = [];
    const inventorySummary = [];
    let result;
    let checkpoint;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let identity;
    let expectedCut = false;
    let sequence = Promise.resolve();
    let rejectBoundary;
    const boundaryFailure = new Promise((_, reject) => { rejectBoundary = reject; });
    boundaryFailure.catch(() => {});
    const reader = createInterface({input: child.stdout, crlfDelay: Infinity});
    reader.on('line', line => {
      stdout += line + '\n';
      if (!driver && !drill) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.audit) audit.push(event.audit);
      if (event.dropped) dropped.push(event.dropped);
      if (event.inventorySummary) inventorySummary.push(event.inventorySummary);
      if (event.result) result = event.result;
      if (event.checkpoint) {
        checkpoint = event.checkpoint;
        sequence = sequence.then(async () => {
          if (!onCheckpoint || !identity) throw blocked('BLOCKED', 'unexpected or unidentified checkpoint');
          await onCheckpoint(checkpoint, identity, audit);
          const before = census();
          if (!before.processes.some(row => same(row, identity))) throw blocked('BLOCKED', 'driver identity changed');
          killIdentity(identity, childEnv);
          const exitedIdentity = {...identity, exitedAt: Date.now()};
          for (const end = Date.now() + 10_000; !drill;) {
            const current = census();
            if (!current.processes.some(row => isChildProcess(row, exitedIdentity))) break;
            if (Date.now() >= end) throw blocked('BLOCKED', 'driver descendants remained after checkpoint');
            await delay(150);
          }
          expectedCut = true;
        });
        sequence.catch(rejectBoundary);
      }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr += chunk; });
    const exited = new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    exited.catch(() => {});
    const timeout = setTimeout(() => {
      timedOut = true;
      rejectBoundary(blocked('E2E_TIMEOUT', String(identity?.pid ?? 'unknown PID')));
    }, allowedMs);
    try {
      if (child.pid && inspectChild) identity = census().processes.find(row => row.pid === child.pid &&
        isChildProcess(row, protect(env).runner) && Date.parse(row.createdAt) >= spawnedAt);
      if (driver && !identity?.createdAt) throw blocked('BLOCKED', 'cannot register driver identity');
      if (track && identity?.createdAt) updateDrivers(env, rows => [...rows, {pid: identity.pid, createdAt: identity.createdAt}]);
      if (driver) {
        if (await Promise.race([ready, exited.then(() => null), boundaryFailure]) !== 'ready') {
          throw blocked('BLOCKED', 'driver exited before registration handshake');
        }
        await new Promise((resolve, reject) => child.send('registered', error => error ? reject(error) : resolve()));
      }
      const status = await Promise.race([exited, boundaryFailure]);
      await sequence;
      if (timedOut) throw blocked('E2E_TIMEOUT', String(identity?.pid ?? 'unknown PID'));
      const json = driver ? result?.json ?? null : lastJson(stdout) ?? lastJson(stderr);
      return {status: expectedCut ? null : status, code: result?.code ?? json?.error?.code ?? json?.code ?? null,
        json, checkpoint, audit, dropped, inventorySummary, stdout: driver ? undefined : stdout, stderr};
    } catch (error) {
      if (identity && census().processes.some(row => same(row, identity))) killIdentity(identity, childEnv);
      throw error;
    } finally {
      clearTimeout(timeout);
      if (child.connected) child.disconnect();
      if (track && identity && !census().processes.some(row => same(row, identity))) {
        updateDrivers(env, rows => rows.filter(row => !same(row, identity)));
      }
    }
  }

  async function attach(env, baseline) {
    env.runtime = runtime;
    const runner = snapshot(env).processes.find(row => row.pid === process.pid);
    if (!runner?.createdAt) throw blocked('BLOCKED', 'runner process identity unavailable');
    updateState(env, previous => registeredRoots(previous).some(row => same(row, runner)) ? previous :
      {...previous, runners: [...(previous.runners ?? []), {pid: runner.pid, createdAt: runner.createdAt}]});
    const monitor = await adapter.startEgressMonitor(env);
    if (typeof monitor?.assertClean !== 'function' || typeof monitor?.stop !== 'function') throw blocked('E2E_ISOLATION_NOT_READY', 'egress monitor');
    states.set(env, {baseline, runner, monitor});
    return env;
  }

  function beginCleanupHandoff(env) {
    const {monitor} = protect(env);
    monitor.assertClean();
    const prior = monitor.snapshot();
    return {prior, requestedAt: Date.now()};
  }

  async function finish(env, handoff) {
    const {baseline, monitor} = protect(env);
    let egress;
    if (handoff) {
      await monitor.releaseGuard();
      egress = mergeCleanupEgress(env.root, handoff.prior, readCleanupHandoff(cleanupHandoffFile(env.root)), handoff);
    } else egress = await monitor.stop();
    const live = adapter.productionSnapshot([], baseline.protectedProcesses);
    let diffs;
    try {
      diffs = adapter.compareProduction(baseline, live);
    } catch (error) {
      error.cleanupEvidence = {baseline, live, diffs: error.differences, egress};
      throw error;
    }
    const evidence = {baseline, live, diffs, egress};
    const processes = [...live.protectedProcesses, ...live.observedProcesses];
    if (handoff?.identities?.some(record => processes.some(row => same(row, record)))) {
      throw Object.assign(blocked('BLOCKED', 'recorded process remains after cleanup'), {evidence});
    }
    if (!egress?.samples?.length || !Array.isArray(egress.violations) ||
        egress.violations.length || egress.coverage?.some(row => row.kind === 'sample-gap')) {
      throw Object.assign(blocked('BLOCKED', 'egress verification failed'), {evidence});
    }
    return evidence;
  }

  const runtime = {
    async create(root) {
      deadlineMs();
      const runStartedAt = Date.now();
      const baseline = adapter.productionSnapshot();
      const choices = availablePorts(baseline.listeners);
      if (choices.length < 3) throw blocked('BLOCKED', 'not enough loopback ports');
      const env = await adapter.createIsolatedEnv({root, reservePorts: 2, production: baseline, runStartedAt});
      if (env.reserved?.length !== 2 || new Set([env.port, ...env.reserved]).size !== 3 ||
        ![env.port, ...env.reserved].every(port => choices.includes(port))) throw blocked('BLOCKED', 'unsafe port reservation');
      return attach(env, baseline);
    },
    async attach(root, baseline) { return attach(await adapter.openIsolatedEnv(root), baseline); },
    baseline: env => protect(env).baseline,
    configure: env => adapter.configureDaemon(env),
    async startDaemon(env, opts) {
      const daemon = await adapter.startDaemon(env, opts);
      quick(env);
      return daemon;
    },
    stopDaemon: env => adapter.stopDaemon(env),
    async inspectDaemon(env) {
      const status = await env.cli(['daemon', 'status', '--json'], {timeoutMs: Math.min(90_000, deadlineMs())});
      if (status.status !== 0 || !['running', 'stopped'].includes(status.json?.localDaemon)) throw blocked('BLOCKED', 'unusable daemon status');
      if (status.json.localDaemon === 'stopped') return {state: 'stopped', status: status.json, plugin: null};
      const list = await env.cli(['plugin', 'ls', '--json'], {timeoutMs: Math.min(90_000, deadlineMs())});
      if (list.status !== 0 || !Array.isArray(list.json)) throw blocked('E2E_PLUGIN_LIST');
      const matches = list.json.filter(row => row.id === pluginId);
      if (matches.length > 1) throw blocked('E2E_PLUGIN_LIST', 'duplicate plugin');
      return {state: 'running', status: status.json, plugin: matches[0] ?? null};
    },
    async preProduct(env, spec, {rehearsal = false} = {}) {
      deadlineMs();
      validateSpecPaths(env, spec, {rehearsal, checkPath: checkOrdinaryPath});
      const state = envState(env);
      const current = snapshot(env);
      validateDaemonPidLock(env, pidLock(env), current.processes, [state, ...(state?.adopted ?? [])].filter(Boolean));
      const config = readConfig(env);
      if (config?.daemon?.listen !== `127.0.0.1:${env.port}` || config.daemon.relay?.enabled !== false) throw blocked('BLOCKED', 'isolated config drift');
      adapter.verifyDaemonConfig(env);
      quick(env, current);
    },
    async afterProduct(env, since, audit = []) {
      const current = snapshot(env);
      if (current.listeners.some(row => row.port === env.port)) {
        const start = audit.findLast(row => row.daemonStart)?.daemonStart;
        await adapter.adoptDaemon(env, {since, start});
      } else {
        const state = envState(env);
        const lock = pidLock(env);
        validateDaemonPidLock(env, lock, current.processes, [state, ...(state?.adopted ?? [])].filter(Boolean));
        if (state?.pid && !state.stopped) {
          if ([state, ...(state.tree ?? [])].some(record => current.processes.some(row => same(row, record)))) {
            throw blocked('BLOCKED', 'daemon process still alive without its listener');
          }
          updateState(env, old => ({...old, stopped: true}));
        }
      }
      return quick(env);
    },
    driverContext, runChild, quick, beginCleanupHandoff, finish,
    childEnv: env => adapter.childEnv(env),
    state: envState,
    assertGone(records, childEnv) {
      const current = processSnapshot(childEnv);
      if (records.some(record => current.processes.some(row => same(row, record)))) throw blocked('BLOCKED', 'recorded process remains');
    },
    async destroy(env, copyLog) {
      const log = path.join(env.home, 'daemon.log');
      let cleanupError;
      try {
        checkOrdinaryPath(log);
        const drivers = envState(env)?.drivers ?? [];
        if (fs.existsSync(log)) copyLog(log);
        if (drivers.length > 0) {
          await adapter.cleanupRoot(env.root, event => {
            if (event.egress) env.egress = event.egress;
          });
        } else await adapter.destroyIsolatedEnv(env);
      } catch (error) {
        cleanupError = error;
      }
      const evidence = await finish(env);
      if (cleanupError) throw Object.assign(cleanupError, {evidence});
      return evidence;
    },
  };
  return runtime;
}
