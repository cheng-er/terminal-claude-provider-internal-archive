import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {writeUpgradeRecord} from './upgrade-record.mjs';

function isHostExecutable(file) {
  return typeof file === 'string' && /^paseo(?:\.exe)?$/i.test(path.basename(file));
}

function usableNodeExecutable(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || isHostExecutable(file)) return null;
  try {
    const resolved = path.resolve(file);
    const stat = fsSync.lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    if (fsSync.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) return null;
    return resolved;
  } catch {
    return null;
  }
}

function configuredProviderCommand(paseoHome) {
  if (typeof paseoHome !== 'string' || !path.isAbsolute(paseoHome)) return null;
  try {
    const file = path.resolve(paseoHome, 'config.json');
    const stat = fsSync.lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return null;
    if (fsSync.realpathSync.native(file).toLowerCase() !== file.toLowerCase()) return null;
    const parsed = JSON.parse(fsSync.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const command = parsed?.agents?.providers?.['terminal-claude']?.command;
    return Array.isArray(command) && typeof command[0] === 'string' ? command[0] : null;
  } catch {
    return null;
  }
}

export function resolveCoordinatorNodePath(nodePath, oldImage, {
  paseoHome = process.env.PASEO_HOME || path.join(os.homedir(), '.paseo'),
  env = process.env,
  fallbackCandidates,
} = {}) {
  if (typeof nodePath === 'string' && nodePath && !isHostExecutable(nodePath)) return nodePath;
  const defaults = fallbackCandidates ?? (process.platform === 'win32'
    ? [
        env.ProgramFiles && path.join(env.ProgramFiles, 'nodejs', 'node.exe'),
        'C:\\Program Files\\nodejs\\node.exe',
        env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'nodejs', 'node.exe'),
      ]
    : ['/usr/local/bin/node', '/usr/bin/node']);
  for (const candidate of [configuredProviderCommand(paseoHome), oldImage, ...defaults]) {
    const usable = usableNodeExecutable(candidate);
    if (usable) return usable;
  }
  return null;
}

function alive(owner) {
  try {process.kill(owner.pid, 0); return true;} catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function stopRecord(file) {
  try {return JSON.parse(await fs.readFile(file, 'utf8'));} catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

export async function handoffCoordinatorIfNeeded({registry, stateRoot, pluginRoot, pluginCommit,
  runtimeFile, url, nodePath, timeoutMs = 15000, signal}) {
  const deadline = Date.now() + timeoutMs;
  const lock = path.join(registry, 'coordinator.lock');
  async function readLease() {
    const until = Math.min(deadline, Date.now() + 250);
    for (;;) {
      try {
        const lease = await stopRecord(lock);
        if (lease && (!Number.isSafeInteger(lease.pid) || lease.pid < 1 || typeof lease.token !== 'string' || !lease.token)) {
          throw SyntaxError('Incomplete coordinator lease');
        }
        return lease;
      } catch (error) {
        if (!(error instanceof SyntaxError) || Date.now() >= until) throw error;
        await wait(10, undefined, {signal});
      }
    }
  }
  const old = await readLease();
  if (!old || !alive(old)) return {status: 'none'};
  const current = lease => lease?.directMcpReady && lease.pluginRoot === pluginRoot && lease.pluginCommit === pluginCommit;
  if (current(old)) return {status: 'current'};
  if (old.protocolVersion !== undefined && old.protocolVersion !== 1) {
    return {status: 'incompatible', code: 'COORDINATOR_PROTOCOL_INCOMPATIBLE'};
  }
  const timeout = {status: 'timeout', code: 'COORDINATOR_HANDOFF_TIMEOUT'};
  if (old.tool === 'plugin-cleanup') return timeout;
  const bootNode = resolveCoordinatorNodePath(nodePath, old.image);
  if (!bootNode) return timeout;
  const file = path.join(registry, 'stop-request.json');
  const request = {token: old.token, reason: 'plugin-upgrade', nextPluginRoot: pluginRoot, requestedAt: new Date().toISOString()};
  let existing = null;
  try {
    existing = await stopRecord(file);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const sameToken = existing !== null && typeof existing === 'object' && existing.token === old.token;
  if (!sameToken) await writeUpgradeRecord(file, request);
  let deadToken;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const lease = await readLease();
      if (current(lease) && alive(lease)) return {status: 'handed-off'};
      if (!lease) break;
      if (lease.token === old.token && !alive(lease)) {
        deadToken = lease.token;
        break;
      }
      if (Date.now() >= deadline) return timeout;
      await wait(40, undefined, {signal});
    }
  } finally {
    if (!sameToken) {
      try {
        if (JSON.stringify(await stopRecord(file)) === JSON.stringify(request)) await fs.unlink(file);
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
      }
    }
  }
  signal?.throwIfAborted();
  if (Date.now() >= deadline) return timeout;
  const bootEnv = {...process.env, TERMINAL_CHAT_HOT_STATE_ROOT: stateRoot, TERMINAL_CHAT_HANDOFF_DEAD_TOKEN: deadToken};
  delete bootEnv.ELECTRON_RUN_AS_NODE;
  const launched = await new Promise(resolve => {
    execFile(bootNode, [path.join(pluginRoot, 'managed-boot.mjs'), registry, url, runtimeFile, '--terminal-chat-direct-mcp'],
      {timeout: Math.max(1, deadline - Date.now()), signal, windowsHide: true, env: bootEnv}, error => resolve(!error));
  });
  if (!launched) return timeout;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const lease = await readLease();
    if (current(lease) && alive(lease)) return {status: 'handed-off'};
    await wait(40, undefined, {signal});
  }
  return timeout;
}
