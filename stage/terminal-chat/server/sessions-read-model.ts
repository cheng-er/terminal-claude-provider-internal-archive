import fs from 'node:fs';
import path from 'node:path';
import type {PluginHandlerContext, PluginServerContext} from '@getpaseo/plugin/server';
import {SESSION_FAILURE_HINTS, sessionsListRpc, sessionsListSchema, type SessionItem} from '../shared/sessions-contract.ts';
import {registerReadModel} from './diagnostic-outlet.ts';

export type ResolveSessionsRuntime = () => {registry: string} | null;
type Agents = PluginHandlerContext['paseo']['agents'];
type AgentHandle = ReturnType<Agents['ref']>;
type Agent = NonNullable<Awaited<ReturnType<AgentHandle['refresh']>>>['agent'];
const sessionId = /^terminal-[a-zA-Z0-9-]+$/;
const registrationId = /^[a-zA-Z0-9_-]{1,128}$/;

function checkedStat(file: string) {
  try {
    const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink() || path.relative(file, fs.realpathSync.native(file)) !== '') throw new TypeError();
    return stat;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function record(file: string) {
  const stat = checkedStat(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1) throw new TypeError();
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.nlink !== 1) throw new TypeError();
    return {value:JSON.parse(fs.readFileSync(fd, 'utf8')), stat};
  } finally {
    fs.closeSync(fd);
  }
}

export function readManagedSession(registry: string, id: string) {
  if (!sessionId.test(id)) return null;
  const row = record(path.join(registry, 'managed', id + '.json'))?.value;
  if (row?.v !== 1 || row.acpSessionId !== id ||
      typeof row.agentId !== 'string' || !registrationId.test(row.agentId)) return null;
  return row;
}

export function matchesSessionAgent(agent: Agent, id: string, agentId: string) {
  if (agent.id !== agentId || agent.provider !== 'terminal-claude' || !agent.persistence) return false;
  const {sessionId, metadata} = agent.persistence;
  const native = metadata?.pluginProviderPersistence;
  if (native !== undefined && !matchesNativeSession(native, id)) return false;
  if (sessionId?.startsWith('plugin:')) {
    try { return matchesNativeSession(JSON.parse(sessionId.slice(7)), id); }
    catch { return false; }
  }
  return sessionId === id || (!sessionId && native !== undefined);
}

function matchesNativeSession(value: unknown, id: string) {
  if (!value || typeof value !== 'object' || !('version' in value) || value.version !== 1 || !('data' in value)) return false;
  const {data} = value;
  return !!data && typeof data === 'object' && 'sessionId' in data && data.sessionId === id;
}

function liveCoordinator(registry: string, now: number) {
  const lock = record(path.join(registry, 'coordinator.lock'));
  if (!lock) return false;
  const {pid, token, startedAt} = lock.value;
  const since = Date.parse(startedAt);
  if (!Number.isSafeInteger(pid) || pid <= 0 || typeof token !== 'string' || !token ||
      !Number.isFinite(since) || since < 0 || since > now || lock.stat.mtimeMs <= now - 15000) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw error;
  }
}

function liveRegistration(registry: string, row: Record<string, unknown>) {
  if (typeof row.terminalId !== 'string' || !registrationId.test(row.terminalId) ||
      typeof row.runId !== 'string' || !registrationId.test(row.runId)) return false;
  const bindings = record(path.join(registry, 'bindings.json'))?.value;
  if (bindings && (bindings.v !== 1 || !bindings.bindings ||
      typeof bindings.bindings !== 'object' || Array.isArray(bindings.bindings))) throw new TypeError();
  const binding = bindings?.bindings[row.terminalId];
  if (binding && (binding.managed !== true || binding.archived ||
      binding.agentId !== row.agentId || binding.runId !== row.runId)) return false;
  const reg = record(path.join(registry, row.terminalId + '.json'))?.value;
  const workspaceId = row.terminalWorkspaceId ?? row.workspaceId;
  return reg?.v === 1 && reg.ended === false && reg.terminalId === row.terminalId &&
    reg.runId === row.runId && reg.managedAgentId === row.agentId && reg.managedSessionId === row.acpSessionId &&
    typeof workspaceId === 'string' && reg.workspaceId === workspaceId;
}

function textField(value: unknown) {
  return typeof value === 'string' && value.trim() ? value : null;
}

function timeField(...values: unknown[]) {
  for (const value of values) {
    const time = typeof value === 'string' ? Date.parse(value) : typeof value === 'number' ? value : NaN;
    if (Number.isSafeInteger(time) && time >= 0) return time;
  }
  return null;
}

function visibleTerminal(registry: string, row: Record<string, unknown>) {
  if (row.terminalVisible === true) return true;
  if (typeof row.terminalId !== 'string' || !registrationId.test(row.terminalId)) return null;
  try {
    const binding = record(path.join(registry, 'bindings.json'))?.value?.bindings?.[row.terminalId];
    if (binding?.terminalVisible === true) return true;
    return typeof row.terminalVisible === 'boolean' ? row.terminalVisible : null;
  } catch {
    return null;
  }
}

async function collectSessions(registry: string, agents: Agents) {
  const checkedAt = Date.now();
  const directory = path.join(registry, 'managed');
  const items: SessionItem[] = [];
  if (!checkedStat(path.resolve(registry))?.isDirectory()) throw new Error();
  const dir = checkedStat(directory);
  if (!dir) return {items, checkedAt};
  if (!dir.isDirectory()) throw new TypeError();
  const running = liveCoordinator(registry, checkedAt);
  for (const name of fs.readdirSync(directory).sort()) {
    if (!name.endsWith('.json')) continue;
    const id = name.slice(0, -5);
    try {
      const row = readManagedSession(registry, id);
      if (!row) continue;
      const agent = (await agents.ref(row.agentId).refresh())?.agent ?? null;
      if (agent && (!matchesSessionAgent(agent, id, row.agentId) || agent.archivedAt != null)) continue;
      let state: SessionItem['state'];
      if (!agent) state = 'leftover';
      else if (row.state === 'start-failed') state = 'failed';
      else if (running && ['starting', 'running'].includes(row.state) && liveRegistration(registry, row)) state = 'running';
      else continue;
      const startedAt = typeof row.startedAt === 'string' ? Date.parse(row.startedAt) : NaN;
      const activity = agent as {lastActivityAt?: unknown; updatedAt?: unknown} | null;
      items.push({
        id, state, startedAt:Number.isFinite(startedAt) && startedAt >= 0 ? startedAt : null,
        title:agent ? textField(agent.title) ?? textField(row.title) : null,
        cwd:textField(agent?.cwd) ?? textField(row.cwd),
        agentRef:state === 'running' && agent ? {agentId:agent.id} : null,
        lastActivityAt:timeField(activity?.lastActivityAt, activity?.updatedAt, row.updatedAt),
        terminalVisible:state === 'running' ? visibleTerminal(registry, row) : null,
        failureHint:state === 'failed' ? SESSION_FAILURE_HINTS[0] : state === 'leftover' ? SESSION_FAILURE_HINTS[1] : null,
      });
    } catch {
      continue;
    }
  }
  return {items, checkedAt};
}

export function registerSessionsReadModel(host: PluginServerContext, resolveRuntime: ResolveSessionsRuntime) {
  registerReadModel(host, sessionsListRpc, sessionsListSchema, (_input, {paseo}: PluginHandlerContext) => {
    const runtime = resolveRuntime();
    if (!runtime) throw new Error();
    return collectSessions(runtime.registry, paseo.agents);
  });
}
