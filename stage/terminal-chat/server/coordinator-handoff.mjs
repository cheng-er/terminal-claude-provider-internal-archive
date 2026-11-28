import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {writeUpgradeRecord} from './upgrade-record.mjs';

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
  const file = path.join(registry, 'stop-request.json');
  const request = {token: old.token, reason: 'plugin-upgrade', nextPluginRoot: pluginRoot, requestedAt: new Date().toISOString()};
  const existing = await stopRecord(file);
  if (!existing) await writeUpgradeRecord(file, request);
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
    if (!existing && JSON.stringify(await stopRecord(file)) === JSON.stringify(request)) await fs.unlink(file);
  }
  signal?.throwIfAborted();
  if (Date.now() >= deadline) return timeout;
  const launched = await new Promise(resolve => {
    execFile(nodePath, [path.join(pluginRoot, 'managed-boot.mjs'), registry, url, runtimeFile, '--terminal-chat-direct-mcp'],
      {timeout: Math.max(1, deadline - Date.now()), signal, windowsHide: true,
        env: {...process.env, TERMINAL_CHAT_HOT_STATE_ROOT: stateRoot,
          TERMINAL_CHAT_HANDOFF_DEAD_TOKEN: deadToken}}, error => resolve(!error));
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
