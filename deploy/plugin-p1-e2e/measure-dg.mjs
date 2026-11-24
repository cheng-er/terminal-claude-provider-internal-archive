import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {openIsolatedEnv} from './isolated-env.mjs';
import {blocked, checkOrdinaryPath, readScopedJson, requireIsolatedProfile} from './isolated-env-ext.mjs';
import {checkoutEntry, measurementGuard} from './measure-hs.mjs';
import {inventoryIdentities, processSnapshot} from './runtime.mjs';
import {compareCreationTimes, isChildProcess, isolationTree, sameProcess} from './process-tree.mjs';

export function timingStatistics(values) {
  if (values.length === 0 || values.some(value => !Number.isFinite(value))) throw new RangeError('Invalid timing samples');
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = rank => sorted[Math.ceil(sorted.length * rank) - 1];
  return {p50: percentile(0.50), p95: percentile(0.95), max: sorted.at(-1)};
}

export function openBreakdown(pin, refused) {
  if (pin.length !== refused.length) throw new RangeError('Mismatched timing samples');
  const sum = samples => samples.reduce((total, value) => total + value, 0);
  return {pin: timingStatistics(pin), refused: timingStatistics(refused),
    estimatedHost: timingStatistics(refused.map((value, i) => value - pin[i])),
    daemonWaitFraction: sum(pin) / sum(refused), method: 'paired-sample-subtraction'};
}

const permissionReason = '宿主缺少 daemon.read 权限。';
const rejectionCode = 'DIRECT_MCP_COORDINATOR_NOT_READY';

export async function measureDgPairs(pin, open) {
  const samples = [];
  try {
    for (let index = 0; index < 10; index++) {
      const pinMs = await pin(index);
      samples.push({pinMs, refused: await open(index)});
    }
  } catch (error) {
    if (error.code !== 'BLOCKED') throw error;
    return {status: 2, ok: false, samples, error: {code: error.code, message: error.message, evidence: error.evidence}};
  }
  const ok = samples.every(({refused}) => refused.reason === permissionReason &&
    refused.reply?.error?.data?.code === rejectionCode && refused.exit.code === 0 && !refused.exit.signal);
  return {status: ok ? 0 : 3, ok, samples, breakdown: ok ?
    openBreakdown(samples.map(row => row.pinMs), samples.map(row => row.refused.durationMs)) : null};
}

export function proveScopedChild(processes, {parentPid, pid, executable, entry, token, started}) {
  const parent = processes.find(row => row.pid === parentPid);
  const child = processes.find(row => row.pid === pid);
  const args = [...(child?.command ?? '').matchAll(/"([^"]*)"|(\S+)/g)].map(match => match[1] ?? match[2]);
  const samePath = (file, expected) => path.win32.isAbsolute(file ?? '') && path.win32.relative(file, expected) === '';
  if (!sameProcess(child, child) || !isChildProcess(child, parent) || !(Date.parse(child.createdAt) >= started) ||
      !samePath(child.executable, executable) || !args.some(arg => samePath(arg, entry)) || !args.includes(token)) {
    throw blocked('BLOCKED', 'scoped child identity or command does not match the requested launch');
  }
  return {pid: child.pid, createdAt: child.createdAt, executable: child.executable, entry, token,
    parent: {pid: parent.pid, createdAt: parent.createdAt}};
}

export function proveScopedExit(identity, env) {
  const [current] = inventoryIdentities([identity.pid], env);
  if (current && !(compareCreationTimes(current.createdAt, identity.createdAt) > 0)) {
    throw Object.assign(blocked('BLOCKED', 'scoped child exit is unconfirmed'), {evidence: {identity, current}});
  }
  return {gone: true, reusedBy: current ?? null};
}

function proveDaemon(env, {processes, listeners}) {
  const state = readScopedJson(env, path.join(env.root, 'env-state.json'));
  const daemon = processes.find(row => sameProcess(row, state));
  const owners = listeners.filter(row => row.port === env.port);
  const tree = isolationTree(processes, [daemon]);
  if (state.stopped !== false || state.start?.action !== 'started' || state.start.pid !== state.pid ||
      state.listen !== '127.0.0.1:' + env.port || !daemon || !owners.length ||
      owners.some(row => row.address !== '127.0.0.1' || !tree.some(process => process.pid === row.pid))) {
    throw blocked('BLOCKED', 'DG daemon ownership or loopback listener cannot be proved');
  }
  return {pid: daemon.pid, createdAt: daemon.createdAt, listen: state.listen, owners};
}

async function refusedOpen(env, entry, registry, runtimeFile) {
  const agentId = randomUUID();
  const token = '--e2e-dg=' + agentId;
  const executable = fs.realpathSync(process.execPath);
  const childEnv = {...process.env, PASEO_AGENT_ID: agentId, TERMINAL_CHAT_REGISTRY: registry,
    TERMINAL_CHAT_RUNTIME: runtimeFile, TERMINAL_CHAT_PASEO_CONFIG: path.join(env.home, 'config.json'),
    TERMINAL_CHAT_HOST_REPLY: '1'};
  const started = Date.now();
  const clock = performance.now();
  const child = spawn(executable, ['--permission', '--allow-fs-read=' + env.root, '--allow-fs-write=' + registry,
    entry, '--terminal-chat-direct-mcp', token], {cwd: env.root, env: childEnv, windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc']});
  let stderr = '';
  let reason = null;
  let reply = null;
  let identity, daemon, durationMs, exit;
  const lines = createInterface({input: child.stdout});
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.stdin.on('error', error => { stderr = (stderr + error.message).slice(-4000); });
  child.on('error', error => { stderr = (stderr + error.message).slice(-4000); });
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({code, signal})));
  const response = new Promise(resolve => lines.on('line', line => {
    try {
      const row = JSON.parse(line);
      if (row.jsonrpc === '2.0' && row.id === 'open') resolve(row);
    } catch (error) {
      stderr = (stderr + error.message).slice(-4000);
    }
  }));
  child.on('message', message => {
    if (typeof message?.hostRejection !== 'string') return;
    reason = message.hostRejection;
    child.send({received: true}, error => { if (error) stderr = (stderr + error.message).slice(-4000); });
  });
  try {
    const beforeCensus = performance.now();
    const census = processSnapshot();
    daemon = proveDaemon(env, census);
    identity = proveScopedChild(census.processes, {parentPid: process.pid, pid: child.pid, executable, entry, token, started});
    const upstream = 'http://' + daemon.listen + '/mcp/agents?callerAgentId=' + agentId;
    const request = {jsonrpc: '2.0', id: 'open', method: 'session/new',
      params: {cwd: env.root, mcpServers: [{type: 'http', name: 'paseo', url: upstream, headers: []}]}};
    const rpcStart = performance.now();
    child.stdin.write(JSON.stringify(request) + '\n');
    const timeout = new AbortController();
    try {
      reply = await Promise.race([response, closed.then(() => null), delay(7000, null, {signal: timeout.signal})]);
    } finally {
      timeout.abort();
    }
    durationMs = (beforeCensus - clock) + (performance.now() - rpcStart);
  } finally {
    child.stdin.end();
    const timeout = new AbortController();
    try {
      exit = await Promise.race([closed, delay(4000, null, {signal: timeout.signal})]);
    } finally {
      timeout.abort();
    }
    if (!exit) {
      child.kill();
      await closed;
      throw blocked('BLOCKED', 'DG bridge required forced termination');
    }
    lines.close();
  }
  return {durationMs, reason, reply, stderr, identity, daemon, exit, cleanup: proveScopedExit(identity, process.env)};
}

async function measure(env, checkout, consoleHelpers) {
  const source = checkoutEntry(env, checkout, 'server/transport.mjs');
  const entry = checkoutEntry(env, checkout, 'bridge.mjs');
  const {bridgeConnector} = await import(pathToFileURL(source).href);
  proveDaemon(env, processSnapshot());
  const registry = path.join(env.root, 'measure-dg');
  checkOrdinaryPath(registry);
  fs.mkdirSync(registry);
  const runtimeFile = path.join(registry, 'runtime.json');
  const url = 'ws://127.0.0.1:' + env.port + '/ws';
  fs.writeFileSync(runtimeFile, JSON.stringify({registry, managedEnabled: true, url, nativeMcpPrivateRoot: registry}), {flag: 'wx'});
  const guard = async sample => {
    const before = measurementGuard(env, consoleHelpers);
    const result = await sample();
    if (measurementGuard(env, consoleHelpers) !== before) throw blocked('BLOCKED', 'agents changed during DG measurement');
    return result;
  };
  return measureDgPairs(() => guard(async () => {
    const launch = {command: process.execPath, env: process.env, args: ['-e', 'process.stdin.resume()', '--']};
    const connect = bridgeConnector(launch, {}, {close() {}}, {isCapabilityProbe: () => false});
    const start = performance.now();
    try {
      await connect();
      return performance.now() - start;
    } finally {
      await connect.shutdown(true);
    }
  }), () => guard(() => refusedOpen(env, entry, registry, runtimeFile)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const consoleHelpers = new Map();
  try {
    const [root, checkout] = process.argv.slice(2);
    requireIsolatedProfile({root});
    const result = await measure(openIsolatedEnv(root), checkout, consoleHelpers);
    console.log(JSON.stringify({...result, consoleHelpers: [...consoleHelpers.values()]}));
    process.exitCode = result.status;
  } catch (error) {
    console.log(JSON.stringify({error: {code: error.code, message: error.message}, consoleHelpers: [...consoleHelpers.values()]}));
    process.exitCode = 2;
  }
}
