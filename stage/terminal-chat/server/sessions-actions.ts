import type {PluginHandlerContext, PluginServerContext} from '@getpaseo/plugin/server';
import {sessionsArchiveRpc, sessionsArchiveSchema} from '../shared/sessions-contract.ts';
import {registerAction} from './diagnostic-outlet.ts';
import {matchesSessionAgent, readManagedSession, type ResolveSessionsRuntime} from './sessions-read-model.ts';

export function registerSessionsActions(host: PluginServerContext, resolveRuntime: ResolveSessionsRuntime) {
  const pending = new Set<string>();
  registerAction(host, sessionsArchiveRpc, sessionsArchiveSchema, async ({id}: {id: string}, {paseo}: PluginHandlerContext) => {
    if (pending.has(id)) return {ok:false, code:'ARCHIVE_IN_PROGRESS'};
    const runtime = resolveRuntime();
    if (!runtime) return {ok:false, code:'SESSIONS_UNAVAILABLE'};
    const row = readManagedSession(runtime.registry, id);
    if (row?.state !== 'start-failed') return {ok:false, code:'NOT_FAILED'};
    pending.add(id);
    try {
      const handle = paseo.agents.ref(row.agentId);
      const agent = (await handle.refresh())?.agent;
      if (!agent || agent.archivedAt != null || !matchesSessionAgent(agent, id, row.agentId)) {
        return {ok:false, code:'NOT_FAILED'};
      }
      if (resolveRuntime()?.registry !== runtime.registry) return {ok:false, code:'SESSIONS_UNAVAILABLE'};
      const current = readManagedSession(runtime.registry, id);
      if (current?.state !== 'start-failed' || current.agentId !== row.agentId ||
          current.runId !== row.runId || current.epoch !== row.epoch) return {ok:false, code:'NOT_FAILED'};
      await handle.archive();
      return {ok:true};
    } finally {
      pending.delete(id);
    }
  });
}
