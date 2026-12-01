import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {runAcpProvider} from '@getpaseo/plugin/server/acp';
import {negotiateProviderCapabilities, PROVIDER_PROTOCOL_VERSION} from '@getpaseo/plugin/server/provider';
import type {
  ProviderCatalogOptions, ProviderConnection, ProviderConnectRequest,
  ProviderEvent, ProviderInput, ProviderLaunch, ProviderRegistration, ProviderStatus, ProviderStatusRequest,
} from '@getpaseo/plugin/server/provider';
import type {AcpTransformer} from '@getpaseo/plugin/server/acp';
import type {PluginServerContext} from '@getpaseo/plugin/server';
import {registerHostSettings} from './server/host-settings';
import * as hostSettingsModule from './server/host-settings';
import {wrapTerminalConnection} from './server/lifecycle.mjs';
import {PromptBinding} from './server/prompt-binding.mjs';
import {archiveProviderSession, bridgeConnector as connectBridge, readProviderCatalog} from './server/transport.mjs';
import {bridgeLaunch} from './server/bridge-launch.mjs';
import {noticeTransformer} from './server/notice-transformer.mjs';
import {toolDetailTransformer} from './server/tool-detail-transformer.mjs';
import {ApprovalCards, approvalConnector} from './server/approval.mjs';
import {SteerSession, steerConnector} from './server/steer.mjs';
import {resolveTrustedRuntime, resolveTrustedRuntime as resolveRuntime, runtime} from './server/trusted-bootstrap';
import {registerAdminReadings as registerReadings} from './server/admin-readings.mjs';
import {createExperienceEvidence, legacyQualificationReply, registerAdminExperience} from './server/admin-experience.ts';
import {registerSessionsReadModel} from './server/sessions-read-model.ts';
import {registerSessionsActions} from './server/sessions-actions.ts';
import {registerCleanupReadingsAndActions} from './server/cleanup-service.mjs';
import {registerVersionsReadModel} from './server/versions-read-model.mjs';
import {createTerminalClaudeUsageSource} from './server/usage-source.ts';
import {overviewSchema} from './shared/admin-contract.ts';
import {emitDiagnostic} from './server/diagnostic-outlet.ts';
import {commitCurrentPlugin as publishCurrentPlugin, preparePluginShims, usesManagedShims} from './server/plugin-shims.mjs';
import {handoffCoordinatorIfNeeded} from './server/coordinator-handoff.mjs';
import {
  CLOSE_ACK_MS, CLOSE_EXIT_MS, CLOSE_FORCE_MS, CLOSE_TOTAL_MS, PLUGIN_SHUTDOWN_MS, PLUGIN_GRACE_MS,
} from './shared/close-budgets.mjs';

const STATUS_CODES = {
  unavailable: 'TRUSTED_ROOTS_UNAVAILABLE',
  runtimeInvalid: 'TERMINAL_CHAT_RUNTIME_INVALID',
  registryMissing: 'TERMINAL_CHAT_REGISTRY_MISSING',
  artifactMissing: 'TERMINAL_CHAT_ARTIFACT_MISSING',
} as const;

const PATH_SPAWNED_OR_READ_ARTIFACTS: ReadonlyArray<readonly [string, string]> = [
  ['bridge.mjs', '桥接入口'], ['managed-boot.mjs', '协调器引导程序'],
  ['coordinator.mjs', '协调器入口'], ['managed-launcher.mjs', '受管终端启动器'],
  ['model-manifest-probe.mjs', '模型清单探针'], ['hook/register.mjs', '会话登记钩子'],
  ['hook/notify.mjs', '权限通知钩子'], ['sdk/manifest.json', 'SDK 工件清单'],
  ['package-lock.json', 'SDK 锁文件'],
];

const UNTRUSTED_ERROR = {code: STATUS_CODES.unavailable, message: `受信运行目录不可用（${STATUS_CODES.unavailable}）`};
const ARCHIVED_OPEN_ERROR = {message: '会话已归档，无法继续打开'};
const UNCONFIRMED_EXIT = {code: 'DIRECT_MCP_EXIT_UNCONFIRMED', message: '桥接进程尚未确认退出，请重试关闭。'};
const CLOSE_ERRORS = {
  bridge: {code: 'DIRECT_MCP_BRIDGE_CLOSE_FAILED', message: '桥接进程已退出，关闭请求未正常完成。'},
  run: {code: 'DIRECT_MCP_EXIT_UNCONFIRMED', message: '桥接进程已退出，旧运行的退出尚未确认。'},
  pending: UNCONFIRMED_EXIT,
} as const;

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));

function isKind(target: string, kind: 'file' | 'dir'): boolean {
  try {
    const stat = fs.lstatSync(target);
    return !stat.isSymbolicLink() && (kind === 'file' ? stat.isFile() : stat.isDirectory());
  } catch { return false; }
}

function hasValidSdkManifestEntries(manifestFile: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const entries = isPlainObject(parsed) ? parsed.entries : null;
    if (!Array.isArray(entries) || !entries.length) return false;
    const sdkDir = path.dirname(manifestFile);
    return entries.every((entry: unknown) => {
      if (typeof entry !== 'string' || !entry || path.isAbsolute(entry)) return false;
      const resolved = path.resolve(sdkDir, entry), inside = path.relative(sdkDir, resolved);
      return !inside.startsWith('..') && !path.isAbsolute(inside) && isKind(resolved, 'file');
    });
  } catch { return false; }
}

type TrustedRuntime = NonNullable<ReturnType<typeof resolveTrustedRuntime>>;
type Connector = ReturnType<typeof steerConnector>;
type PendingOpenEntry = {sessionId: string; nativeId?: string; waitForArchive?: Promise<void>; archived: boolean};
type ClosingState = {
  requestId: string; events: ProviderEvent[]; settle: () => void; accepting: boolean; failedOpen: boolean;
  running: Promise<{code: string; message: string} | undefined> | undefined;
};
type SessionRecord = {
  sessionId: string; nativeId?: string; binding: PromptBinding; connection: ProviderConnection;
  unsubscribe: () => void; connector: Connector; closing: ClosingState; approvals: ApprovalCards;
  steer: SteerSession; promptInFlight: number; detaching: boolean; released: boolean; closedEmitted: boolean;
  disconnected?: boolean; idleCanStopAt?: number; emitClosed: () => void; detach: () => Promise<void>; release: () => boolean;
};

function persistentNativeId(persistence: {version?: unknown; data?: unknown} | null | undefined): string | undefined {
  if (persistence?.version !== undefined && persistence.version !== 1) return undefined;
  const nativeId = (persistence?.data as {sessionId?: unknown} | null)?.sessionId;
  return typeof nativeId === 'string' && /^terminal-[a-zA-Z0-9-]+$/.test(nativeId) ? nativeId : undefined;
}

async function closePhase(work: () => Promise<unknown>, budget: number, deadline: number) {
  const remaining = Math.min(budget, deadline - Date.now());
  if (remaining <= 0) return 'timeout';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<'timeout'>(resolve => { timer = setTimeout(() => resolve('timeout'), remaining); });
  try { return await Promise.race([Promise.resolve().then(work).then(() => 'done' as const), timeout]); }
  catch { return 'failed'; }
  finally { clearTimeout(timer); }
}

const closeWithin = (work: () => Promise<unknown>, budget: number) => closePhase(work, budget, Date.now() + budget);
const isSessionIdle = (s: SessionRecord) => !s.closing.running && !s.steer.hasActiveTurn() && !s.approvals.pending.size && !s.promptInFlight;

export default function contribute(server) {
  const experience = createExperienceEvidence();
  const resolveTrustedRuntime = () => {
    const trusted = resolveRuntime();
    const home = path.resolve(process.env.PASEO_HOME || path.join(os.homedir(), '.paseo'));
    experience.rememberRuntime(trusted, home);
    return trusted;
  };
  const commitCurrentPlugin = async (stateRoot: string, pluginRoot: string, commit: string | null, options: {signal: AbortSignal}) => {
    const observed = experience.peek();
    await publishCurrentPlugin(stateRoot, pluginRoot, commit, options);
    if (!options.signal.aborted) experience.currentPluginPublished(observed);
  };
  const registerAdminReadings = (
    host: PluginServerContext, resolve: () => TrustedRuntime | null, provider: ProviderRegistration, observed: typeof qualifications,
  ) => registerReadings(host, resolve, provider, observed, experience.observeOverview);
  const bridgeConnector = (launch: ProviderLaunch, env: Record<string, string>, binding: PromptBinding, callbacks: {
    onHostRejection?: (message: string) => void;
    onHostQualification?: (bridge: symbol, message: unknown) => void;
    isCapabilityProbe?: () => boolean;
    onTransportLost?: () => void;
  }) => {
    const active = experience.current(), bridges = new Set<symbol>();
    let disconnected = false;
    return connectBridge(launch, env, binding, {...callbacks,
      onHostQualification(bridge: symbol, message: unknown) {
        callbacks.onHostQualification?.(bridge, legacyQualificationReply(message));
        if (disconnected) return;
        if (message === null) bridges.delete(bridge);
        else bridges.add(bridge);
        experience.qualification(active, bridge, message);
      },
      onTransportLost() {
        disconnected = true;
        for (const bridge of bridges) experience.qualification(active, bridge, null);
        bridges.clear();
        callbacks.onTransportLost?.();
      },
    });
  };
  const qualifications = new Map<symbol, {version: string | null; qualifiedAt: number}>();
  function rememberQualification(bridge: symbol, message: unknown) {
    const reply = overviewSchema.hostQualificationReply.safeParse(message);
    if (!reply.success || reply.data.qualifiedAt == null || reply.data.version === undefined) {
      qualifications.delete(bridge);
      return;
    }
    const {version, qualifiedAt} = reply.data;
    if (qualifiedAt >= (qualifications.get(bridge)?.qualifiedAt ?? 0)) qualifications.set(bridge, {version, qualifiedAt});
  }
  const closingSessions = new Map<string, SessionRecord>();
  const activeConnections = new Set<() => Promise<void>>();
  let stopping = false;
  const upgrade = new AbortController();
  let startup: Promise<void> | undefined;
  function initializeManagedRelease(trusted: TrustedRuntime) {
    if (startup) return startup;
    const currentPromise = (async () => {
      upgrade.signal.throwIfAborted();
      let parsed: unknown;
      try { parsed = JSON.parse(fs.readFileSync(trusted.runtimeFile, 'utf8')); }
      catch (error) { throw Error(STATUS_CODES.runtimeInvalid, {cause: error}); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          !('url' in parsed) || typeof parsed.url !== 'string' || !parsed.url.trim()) {
        throw Error(STATUS_CODES.runtimeInvalid);
      }
      const {url} = parsed;
      await preparePluginShims(trusted.stateRoot, trusted.pluginRoot, trusted.pluginCommit);
      upgrade.signal.throwIfAborted();
      const handoff = await handoffCoordinatorIfNeeded({...trusted, url, nodePath: process.execPath, signal: upgrade.signal});
      const code = handoff.code;
      if (code === 'COORDINATOR_HANDOFF_TIMEOUT' || code === 'COORDINATOR_PROTOCOL_INCOMPATIBLE') {
        emitDiagnostic(code);
        throw Error(code);
      }
      if (!stopping && !upgrade.signal.aborted) {
        await commitCurrentPlugin(trusted.stateRoot, trusted.pluginRoot, trusted.pluginCommit, {signal: upgrade.signal});
      }
    })().catch(error => {
      if (startup === currentPromise && !stopping) startup = undefined;
      throw error;
    });
    startup = currentPromise;
    return currentPromise;
  }
  async function shutdownBridge(connector:ReturnType<typeof steerConnector>,graceful:()=>Promise<unknown>,deadline:number){
    const remaining = Math.max(0, Math.min(PLUGIN_SHUTDOWN_MS, deadline - Date.now()));
    const finalizationMs = 100;
    const finishBy = performance.now() + remaining;
    const phase = (work: () => Promise<unknown>, reserve: number) =>
      closePhase(work, Math.max(0, finishBy - performance.now() - reserve), deadline);
    const drainReserve = PLUGIN_SHUTDOWN_MS - PLUGIN_GRACE_MS + finalizationMs;
    const normal = await phase(async () => {
      const {bridgeDrainDeadlines} = await import('./shared/close-budgets.mjs');
      const exit = connector.waitForExit();
      bridgeDrainDeadlines.set(exit, Math.min(bridgeDrainDeadlines.get(exit) ?? Infinity, finishBy - drainReserve));
      await graceful();
    }, drainReserve);
    if (connector.exitStatus()) {
      if (normal === 'timeout' && await phase(() => connector.shutdown(true), finalizationMs) === 'timeout') {
        emitDiagnostic('PROBE_FAILED');
      }
      return;
    }
    if (await phase(() => connector.forceShutdown(true), finalizationMs) !== 'done') emitDiagnostic('PROBE_FAILED');
  }
  const hostSettings = registerHostSettings(server, {protectedRoots: runtime.protectedRoots, resolveRuntime: resolveTrustedRuntime});
  const idleCloseTerminal = async () => {
    const read = await hostSettings.settings.read();
    return read.status === 'ready' && (read.values as Record<string, unknown>)?.idleCloseTerminal === true;
  };
  const archiving = new Map<string, Promise<void>>();
  const activeSessions = new Set<SessionRecord>();
  const pendingOpens = new Set<PendingOpenEntry>();
  registerSessionsReadModel(server, resolveTrustedRuntime, experience.observeSessions);
  registerSessionsActions(server, resolveTrustedRuntime);
  registerCleanupReadingsAndActions(experience.cleanupObserver(server), resolveTrustedRuntime);
  registerVersionsReadModel(server, resolveTrustedRuntime);
  registerAdminExperience(server, experience, undefined, {hostSettings, compareWithRuntime: hostSettingsModule.compareWithRuntime});
  const usageSource = createTerminalClaudeUsageSource(resolveTrustedRuntime);
  if (typeof server.registerUsageSource === 'function') server.registerUsageSource(usageSource.source);

  server.registerProvider(registerAdminReadings(server, resolveTrustedRuntime, {
    id: 'terminal-claude', label: '终端 Claude', icon: 'provider/icon.svg', command: ['node'],
    async getCatalogCacheKey(options: ProviderCatalogOptions) {
      const trusted = resolveTrustedRuntime();
      if (!trusted) return 'trusted-roots-unavailable';
      const cwd = options.scope === 'workspace' ? options.cwd : null;
      return createHash('sha256').update(JSON.stringify([trusted.runtimeFile, trusted.registry, cwd])).digest('hex');
    },
    async status(_request?: ProviderStatusRequest): Promise<ProviderStatus> {
      const unavailable = (diagnostic: string) => ({available: false, diagnostic});
      const trusted = resolveTrustedRuntime();
      if (!trusted) return unavailable(`暂时开不了终端，请查看兼容情况（${STATUS_CODES.unavailable}）`);
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(trusted.runtimeFile, 'utf8'));
        if (!isPlainObject(parsed)) return unavailable(`终端运行配置格式无效，请查看修复步骤（${STATUS_CODES.runtimeInvalid}）`);
      } catch {
        return unavailable(`读不到终端运行配置，请查看修复步骤（${STATUS_CODES.runtimeInvalid}）`);
      }
      if (!isKind(trusted.registry, 'dir')) return unavailable(`终端登记目录不可用，请查看修复步骤（${STATUS_CODES.registryMissing}）`);
      for (const [relative, category] of PATH_SPAWNED_OR_READ_ARTIFACTS) {
        const file = path.join(trusted.pluginRoot, relative);
        if (!isKind(file, 'file')) return unavailable(`插件文件缺失或读不到（${category}，${STATUS_CODES.artifactMissing}），请查看修复步骤`);
        if (relative === 'sdk/manifest.json' && !hasValidSdkManifestEntries(file)) {
          return unavailable(`插件文件缺失或读不到（SDK 入口，${STATUS_CODES.artifactMissing}），请查看修复步骤`);
        }
      }
      return {available: true, diagnostic: '就绪'};
    },
    async connect(request: ProviderConnectRequest) {
      if (stopping) throw Error('Provider closed');
      if (!request.versions.includes(PROVIDER_PROTOCOL_VERSION)) throw Error('ACP adapter requires provider protocol 1');
      const launch = request.launch;
      if (!launch) throw Error('Terminal Claude launch is unavailable');
      let receive: (event: Record<string, unknown>) => void = () => {};
      const turnTransformer: AcpTransformer = {
        notification(notification, context) {
          if (notification.method === '_terminal_chat/turn') receive({...notification.params, sessionId: context.sessionId});
          return null;
        },
      };
      const options = {
        id: 'terminal-claude', label: '终端 Claude', command: ['node'],
        transformers: [turnTransformer, noticeTransformer(), toolDetailTransformer()],
      };
      const listeners = new Set<(event: ProviderEvent) => void>();
      const sessions = new Map<string, SessionRecord>();
      const opening = new Map<string, PendingOpenEntry>();
      const openingConnectors = new Set<Connector>();
      let closed = false, shutdown: Promise<void> | undefined;
      let catalog: Promise<ProviderConnection> | undefined, unsubscribeCatalog: (() => void) | undefined;
      const emit = (event: ProviderEvent) => listeners.forEach(listener => listener(event));
      const failReq = (requestId: string, error: {code?: string; message: string}) =>
        emit({type: 'request.failed', requestId, error} as ProviderEvent);
      const completeReq = (requestId: string) => emit({type: 'request.completed', requestId} as ProviderEvent);
      const closeSessionHandles = (s: {steer: SteerSession; approvals: ApprovalCards; binding: PromptBinding}) => {
        s.steer.close(); s.approvals.close(); s.binding.close();
      };
      const waitClosing = async (entry: SessionRecord) => {
        if (entry.closing.running) await entry.closing.running.catch(() => {});
      };
      const buildTrustedRequest = (trusted: TrustedRuntime) => {
        const trustedEnv = {TERMINAL_CHAT_RUNTIME: trusted.runtimeFile, TERMINAL_CHAT_REGISTRY: trusted.registry};
        const managedRelease = usesManagedShims(trusted.pluginRoot);
        const currentLaunch = bridgeLaunch(launch, trusted);
        const trustedRequest = {
          ...request, capabilities: aggregate.capabilities,
          launch: {
            ...currentLaunch,
            env: {...launch.env, ...trustedEnv, ...(managedRelease ? {TERMINAL_CHAT_HOT_STATE_ROOT: trusted.stateRoot} : {})},
          },
        };
        return {trustedEnv, managedRelease, currentLaunch, trustedRequest};
      };
      const forceStopConnector = (connector: Connector, detachFlag: boolean, deadline: number) =>
        closePhase(async () => {
          try { await connector.forceShutdown(detachFlag); } catch { await connector.waitForExit(); }
        }, CLOSE_FORCE_MS, deadline);
      function finishDetach(session: SessionRecord) {
        session.unsubscribe();
        if (session.release()) session.emitClosed();
      }
      async function detachSession(session: SessionRecord, releaseOnExited = false) {
        if (session.released) return;
        if (!session.detaching) {
          session.detaching = true;
          closingSessions.set(session.sessionId, session);
          if (sessions.get(session.sessionId) === session) sessions.delete(session.sessionId);
          session.unsubscribe();
          void session.connector.waitForExit().then(() => { if (session.connector.exitStatus()) finishDetach(session); });
        }
        closeSessionHandles(session);
        if (await closeWithin(() => session.connector.shutdown(true), CLOSE_TOTAL_MS) !== 'done') {
          const status = session.connector.exitStatus();
          if (releaseOnExited && status && 'code' in status) {
            emitDiagnostic('PROBE_FAILED');
            finishDetach(session);
            return;
          }
          throw Error('Terminal detach unavailable');
        }
        finishDetach(session);
      }
      const aggregate = {
        version: PROVIDER_PROTOCOL_VERSION,
        capabilities: negotiateProviderCapabilities(request.capabilities, [
          'prompt.message', 'prompt.command', 'prompt.image', 'prompt.steer',
          'session.configure', 'session.persistence', 'permission', 'session.can_stop_runtime', 'session.archive',
        ]),
        onEvent(listener: (event: ProviderEvent) => void) { listeners.add(listener); return () => listeners.delete(listener); },
        async send(input: ProviderInput): Promise<void> {
          if (closed || stopping) throw Error('Provider closed');
          if (input.type === 'session.can_stop_runtime') {
            const session = sessions.get(input.sessionId);
            const closeTerminal = await idleCloseTerminal();
            const canStop = !closingSessions.has(input.sessionId) && (!session || isSessionIdle(session));
            if (session) session.idleCanStopAt = canStop && !closeTerminal ? Date.now() : undefined;
            emit({type: 'session.can_stop_runtime', requestId: input.requestId, sessionId: input.sessionId, canStop});
            return;
          }
          if (input.type === 'session.archive') {
            const {requestId, persistence} = input;
            const nativeId = persistence.version === 1 ? persistentNativeId(persistence) : undefined;
            if (!nativeId) { failReq(requestId, {message: '无法读取会话恢复信息'}); return; }
            let operation = archiving.get(nativeId);
            if (!operation) {
              operation = (async () => {
                const trusted = resolveTrustedRuntime();
                if (!trusted) throw Error('Trusted runtime unavailable');
                for (const entry of [...activeSessions].filter(item => item.nativeId === nativeId)) await waitClosing(entry);
                const {currentLaunch, trustedEnv} = buildTrustedRequest(trusted);
                await archiveProviderSession({...currentLaunch, env: {...currentLaunch.env, ...trustedEnv}}, nativeId);
                for (const pendingOpen of pendingOpens) {
                  if (pendingOpen.nativeId === nativeId && pendingOpen.waitForArchive !== operation) pendingOpen.archived = true;
                }
                let detachError: unknown;
                for (const entry of [...activeSessions].filter(item => item.nativeId === nativeId)) {
                  await waitClosing(entry);
                  if (!activeSessions.has(entry)) continue;
                  try { await entry.detach(); } catch (error) { detachError ??= error; }
                }
                if (detachError !== undefined) { emitDiagnostic('PROBE_FAILED'); throw detachError; }
              })();
              archiving.set(nativeId, operation);
            }
            try { await operation; completeReq(requestId); }
            catch { failReq(requestId, {message: '终端归档未完成，请重试'}); }
            finally { if (archiving.get(nativeId) === operation) archiving.delete(nativeId); }
            return;
          }
          if (input.type === 'session.open' && input.config.toolPolicy !== undefined) {
            failReq(input.requestId, {
              code: 'TOOL_POLICY_UNSUPPORTED',
              message: '当前终端 Claude 不支持工具预授权策略，请移除该策略后重试。',
            });
            return;
          }
          let pending = 'sessionId' in input ? closingSessions.get(input.sessionId) : undefined;
          if (pending && input.type === 'session.open' && pending.connector.exitStatus()) {
            if (pending.detaching) finishDetach(pending);
            else {
              if (pending.closing.running) await pending.closing.running;
              if (closingSessions.get(input.sessionId) === pending) pending.release();
            }
            pending = closingSessions.get(input.sessionId);
          }
          const closeFailed = (reason: keyof typeof CLOSE_ERRORS = 'pending') => {
            emitDiagnostic('PROBE_FAILED');
            const error = CLOSE_ERRORS[reason];
            if ('requestId' in input && input.requestId !== undefined) failReq(input.requestId, error);
            return error;
          };
          if (pending && input.type !== 'session.close') {
            if (input.type === 'session.prompt' && input.prompt.delivery === 'steer') {
              pending.steer.reject(input.prompt.clientMessageId, '会话正在关闭，无法插入消息');
              return;
            }
            if (pending.detaching) { if ('requestId' in input) failReq(input.requestId, UNCONFIRMED_EXIT); }
            else closeFailed();
            return;
          }
          if (input.type === 'session.open' || !('sessionId' in input)) {
            if (input.type !== 'session.open') {
              const trusted = resolveTrustedRuntime();
              if (!trusted) {
                if (input.type === 'catalog') emit({type: 'catalog', requestId: input.requestId, catalog: {models: [], modes: []}});
                else failReq(input.requestId, UNTRUSTED_ERROR);
                return;
              }
              const {trustedRequest} = buildTrustedRequest(trusted);
              if (input.type === 'catalog') {
                emit({type: 'catalog', requestId: input.requestId, catalog: await readProviderCatalog(trustedRequest.launch)});
                return;
              }
              catalog ??= runAcpProvider(options).connect(trustedRequest).then(connection => {
                unsubscribeCatalog = connection.onEvent(emit);
                return connection;
              }).catch(error => { catalog = undefined; throw error; });
              await (await catalog).send(input);
              return;
            }
            const openNativeId = persistentNativeId(input.persistence);
            if (opening.has(input.sessionId) || sessions.has(input.sessionId)) throw Error('Session already open');
            const waitForArchive = openNativeId ? archiving.get(openNativeId) : undefined;
            const pendingOpen: PendingOpenEntry = {sessionId: input.sessionId, nativeId: openNativeId, waitForArchive, archived: false};
            opening.set(input.sessionId, pendingOpen);
            pendingOpens.add(pendingOpen);
            const releaseOpening = () => {
              if (opening.get(pendingOpen.sessionId) === pendingOpen) opening.delete(pendingOpen.sessionId);
              pendingOpens.delete(pendingOpen);
            };
            try {
              if (waitForArchive) await waitForArchive.catch(() => {});
              if (closed || stopping) throw Error('Provider closed');
              if (pendingOpen.archived) { failReq(input.requestId, ARCHIVED_OPEN_ERROR); return; }
              const trusted = resolveTrustedRuntime();
              if (!trusted) { failReq(input.requestId, UNTRUSTED_ERROR); return; }
              const {trustedEnv, managedRelease, trustedRequest} = buildTrustedRequest(trusted);
              if (managedRelease) {
                const initialized = await closeWithin(() => initializeManagedRelease(trusted), 2000);
                if (closed || stopping) throw Error('Provider closed');
                if (initialized !== 'done') {
                  failReq(input.requestId, {
                    code: 'DIRECT_MCP_COORDINATOR_NOT_READY', message: 'Coordinator handoff is pending or unavailable',
                  });
                  return;
                }
                if (pendingOpen.archived) { failReq(input.requestId, ARCHIVED_OPEN_ERROR); return; }
              }
              if (sessions.has(input.sessionId)) throw Error('Session already open');
              if (Object.hasOwn(input.config.settings ?? {}, 'mode')) {
                const {mode: legacyMode, ...settings} = input.config.settings as Record<string, unknown>;
                input = {...input, config: {...input.config, mode: input.config.mode ?? (legacyMode as string | undefined), settings}};
              }
              const binding = new PromptBinding(), {command: _command, ...sessionOptions} = options;
              const approvals = new ApprovalCards(input.sessionId, emit);
              const steer = new SteerSession(input.sessionId, emit, {
                enabled: aggregate.capabilities.includes('prompt.steer'),
                hasPendingPermissions: () => approvals.pending.size > 0,
              });
              const openRequestId = input.requestId, openSessionId = input.sessionId;
              let capabilityProbe = true, hostRejection: string | undefined, opened = false;
              const connector = steerConnector(approvalConnector(bridgeConnector(
                trustedRequest.launch, {...input.config.env, ...trustedEnv}, binding, {
                  onHostRejection: (message: string) => { hostRejection = message; },
                  onHostQualification: rememberQualification,
                  isCapabilityProbe: () => capabilityProbe,
                  onTransportLost: () => {
                    const lost = sessions.get(openSessionId);
                    if (!opened || lost?.binding !== binding || lost.closing.running) return;
                    if (lost.connector.exitStatus()) { lost.steer.close(); lost.approvals.close(); finishDetach(lost); }
                    else void detachSession(lost).catch(() => emitDiagnostic('PROBE_FAILED'));
                  },
                },
              ), approvals), steer);
              openingConnectors.add(connector);
              let connection: ProviderConnection;
              try {
                connection = await runAcpProvider({...sessionOptions, connector})
                  .connect({...trustedRequest, capabilities: aggregate.capabilities});
              } catch (error) {
                await closeWithin(() => connector.shutdown(true), CLOSE_TOTAL_MS);
                throw error;
              } finally {
                capabilityProbe = false;
                openingConnectors.delete(connector);
              }
              const abortPendingOpen = async (unsub?: () => void) => {
                unsub?.();
                closeSessionHandles({steer, approvals, binding});
                await closeWithin(() => Promise.allSettled([connection.close(), connector.shutdown(true)]), CLOSE_TOTAL_MS);
                if (!closed && pendingOpen.archived) failReq(openRequestId, ARCHIVED_OPEN_ERROR);
              };
              if (closed || pendingOpen.archived) { await abortPendingOpen(); return; }
              const closing: ClosingState = {
                requestId: '', events: [], settle: () => {}, accepting: false, failedOpen: false, running: undefined,
              };
              function cleanupFailedOpen() {
                if (closing.running || closing.failedOpen) return closing.running;
                closing.failedOpen = true;
                if (sessions.get(openSessionId) === sessionRecord) closingSessions.set(openSessionId, sessionRecord);
                const deadline = Date.now() + CLOSE_TOTAL_MS;
                closing.running = Promise.resolve().then(async () => {
                  closeSessionHandles({steer, approvals, binding});
                  if (!connector.exitStatus()) {
                    await closePhase(() => Promise.allSettled([connector.shutdown(true), connection.close()]), CLOSE_EXIT_MS, deadline);
                  }
                  if (!connector.exitStatus()) await forceStopConnector(connector, true, deadline);
                  unsubscribe();
                  if (connector.exitStatus()) { sessionRecord.release(); return; }
                  emitDiagnostic('PROBE_FAILED');
                  return UNCONFIRMED_EXIT;
                }).finally(() => { closing.running = undefined; });
                return closing.running;
              }
              const unsubscribe = connection.onEvent(event => {
                if (pendingOpen.archived || closing.failedOpen) return;
                if (event.type === 'request.failed' && event.requestId === openRequestId) {
                  if (hostRejection) {
                    event = {...event, error: {code: 'DIRECT_MCP_COORDINATOR_NOT_READY', message: hostRejection}};
                    hostRejection = undefined;
                  }
                  if (!opened && sessions.get(openSessionId)?.binding === binding) {
                    const failure = event;
                    void Promise.resolve(cleanupFailedOpen()).then(() => {
                      releaseOpening();
                      if (!closed && !pendingOpen.archived) emit(failure);
                    });
                    return;
                  }
                }
                if ((event.type === 'session.opened' || event.type === 'session.ready') && event.sessionId === openSessionId) {
                  opened = true;
                }
                if (event.type === 'session.opened') {
                  const record = sessions.get(event.sessionId), openedNativeId = persistentNativeId(event.persistence);
                  if (record?.binding === binding && openedNativeId) record.nativeId = openedNativeId;
                  const allowed = event.capabilities.filter((cap: string) => aggregate.capabilities.includes(cap));
                  for (const cap of ['prompt.steer', 'session.can_stop_runtime', 'session.archive']) {
                    if (aggregate.capabilities.includes(cap) && !allowed.includes(cap)) allowed.push(cap);
                  }
                  event = {...event, capabilities: allowed};
                }
                const isCloseEvent = closing.requestId &&
                  (event.type === 'session.closed' || ('requestId' in event && event.requestId === closing.requestId));
                if (isCloseEvent) {
                  if (closing.accepting) {
                    closing.events.push(event);
                    if (event.type === 'request.completed' || event.type === 'request.failed') closing.settle();
                  }
                } else emit(event);
              });
              if (pendingOpen.archived) { await abortPendingOpen(unsubscribe); return; }
              if (closingSessions.has(input.sessionId)) { unsubscribe(); await connection.close(); closeFailed(); return; }
              const sessionId = input.sessionId;
              const sessionRecord: SessionRecord = {
                sessionId, nativeId: openNativeId, binding, connection, unsubscribe, connector, closing, approvals, steer,
                promptInFlight: 0, detaching: false, released: false, closedEmitted: false,
                emitClosed: () => {
                  if (!sessionRecord.closedEmitted) { sessionRecord.closedEmitted = true; emit({type: 'session.closed', sessionId}); }
                },
                detach: async () => {
                  if (!sessionRecord.released &&
                      (sessions.get(sessionId) === sessionRecord || closingSessions.get(sessionId) === sessionRecord)) {
                    await detachSession(sessionRecord, true);
                  }
                },
                release: () => {
                  if (sessionRecord.released) return false;
                  sessionRecord.released = true;
                  activeSessions.delete(sessionRecord);
                  if (sessions.get(sessionId) === sessionRecord) sessions.delete(sessionId);
                  if (closingSessions.get(sessionId) === sessionRecord) closingSessions.delete(sessionId);
                  return true;
                },
              };
              sessions.set(sessionId, sessionRecord);
              activeSessions.add(sessionRecord);
              try { await connection.send(input); }
              catch (error) {
                if (!pendingOpen.archived) { if (!opened) await cleanupFailedOpen(); throw error; }
              }
              if (closing.failedOpen) await closing.running;
              return;
            } finally { releaseOpening(); }
          }
          const session = pending || sessions.get(input.sessionId);
          if (!session) {
            if (input.type === 'session.close') { completeReq(input.requestId); return; }
            if (input.type === 'session.prompt') emit({type: 'session.closed', sessionId: input.sessionId});
            throw Error('Unknown terminal session');
          }
          if (input.type === 'session.permission') { await session.approvals.answer(input); return; }
          if (input.type === 'session.close') {
            const closing = session.closing;
            if (closing.running) {
              const separateRequest = closing.requestId !== input.requestId;
              const error = await closing.running;
              if (separateRequest) { if (error) failReq(input.requestId, error); else completeReq(input.requestId); }
              return;
            }
            if (session.idleCanStopAt !== undefined && !await idleCloseTerminal() &&
                Date.now() - session.idleCanStopAt <= 3000 && isSessionIdle(session) && !archiving.has(session.nativeId ?? '')) {
              if (closing.running) return aggregate.send(input);
              session.idleCanStopAt = undefined;
              closing.requestId = input.requestId;
              closing.running = (async () => {
                try { await detachSession(session); }
                catch { return closeFailed(session.connector.exitStatus() ? 'bridge' : 'pending'); }
                completeReq(input.requestId);
              })();
              try { await closing.running; } finally { closing.running = undefined; }
              return;
            }
            if (session.detaching) {
              if (session.connector.exitStatus()) { finishDetach(session); completeReq(input.requestId); }
              else if (closing.requestId !== input.requestId) failReq(input.requestId, UNCONFIRMED_EXIT);
              return;
            }
            if (closing.running) return aggregate.send(input);
            closingSessions.set(input.sessionId, session);
            session.steer.close(null, '会话正在关闭，无法插入消息');
            closing.requestId = input.requestId;
            const deadline = Date.now() + CLOSE_TOTAL_MS;
            closing.running = (async () => {
              let acknowledged = true;
              if (!pending) {
                closing.accepting = true;
                const ack = new Promise<void>(resolve => { closing.settle = resolve; });
                acknowledged = await closePhase(
                  async () => { await session.connection.send(input); await ack; }, CLOSE_ACK_MS, deadline,
                ) === 'done';
                if (!acknowledged) { closing.accepting = false; session.unsubscribe(); }
                closing.settle();
              }
              const graceful = pending ? 'done' : await closePhase(() => session.connector.shutdown(false, true), CLOSE_EXIT_MS, deadline);
              let status = session.connector.exitStatus();
              if (!status) { await forceStopConnector(session.connector, false, deadline); status = session.connector.exitStatus(); }
              closing.accepting = false;
              session.unsubscribe();
              if (!status) return closeFailed();
              session.release();
              if (status.code === 73) return closeFailed('run');
              if (('code' in status && status.code !== 0) || !acknowledged || graceful !== 'done') return closeFailed('bridge');
              if (pending) {
                if (!closing.failedOpen) session.emitClosed();
                completeReq(input.requestId);
              } else {
                const failure = closing.events.find(event => event.type === 'request.failed');
                if (failure) emitDiagnostic('PROBE_FAILED');
                for (const event of closing.events) {
                  if (event.type === 'session.closed') session.emitClosed();
                  else emit(event);
                }
                return failure && 'error' in failure ? (failure.error as {code: string; message: string}) : undefined;
              }
            })();
            try { await closing.running; } finally { closing.running = undefined; closing.events.length = 0; }
            return;
          }
          if (input.type === 'session.prompt') {
            session.idleCanStopAt = undefined;
            if (input.prompt.delivery === 'steer') await session.steer.submit(input);
            else {
              session.promptInFlight++;
              try { await session.binding.admit(input.prompt.clientMessageId, () => session.connection.send(input)); }
              finally { session.promptInFlight--; }
            }
          } else await session.connection.send(input);
        },
        close() {
          if (shutdown) return shutdown;
          closed = true;
          return shutdown = (async () => {
            const deadline = Date.now() + PLUGIN_SHUTDOWN_MS;
            const work = [...sessions.entries()].map(async ([sid, session]) => {
              activeSessions.delete(session);
              closeSessionHandles(session);
              session.unsubscribe();
              const pending = closingSessions.get(sid) === session;
              if (pending && !session.closing.running && !stopping) { session.disconnected = true; return; }
              const graceful = () => pending
                ? session.closing.running!
                : Promise.all([session.connector.shutdown(true), session.connection.close()]);
              await shutdownBridge(session.connector, graceful, deadline);
            });
            for (const connector of openingConnectors) work.push(shutdownBridge(connector, () => connector.shutdown(true), deadline));
            if (catalog) {
              work.push(closePhase(async () => {
                const connection = await catalog;
                unsubscribeCatalog?.();
                await connection?.close();
              }, PLUGIN_SHUTDOWN_MS, deadline).then(result => { if (result !== 'done') emitDiagnostic('PROBE_FAILED'); }));
            }
            await Promise.all(work);
            sessions.clear(); listeners.clear();
            activeConnections.delete(disconnect);
          })();
        },
      };
      const wrapped = wrapTerminalConnection(aggregate);
      wrapped.connection.onEvent((event: ProviderEvent) => {
        if (event.type === 'session.turn') sessions.get(event.sessionId)?.steer.observeTurn(event);
      });
      const disconnect = () => wrapped.connection.close();
      activeConnections.add(disconnect);
      receive = wrapped.receive;
      return wrapped.connection;
    },
  }, qualifications));

  setImmediate(() => {
    if (stopping) return;
    void usageSource.warmup().catch(() => {});
    void Promise.resolve().then(() => {
      const trusted = resolveTrustedRuntime();
      if (trusted && usesManagedShims(trusted.pluginRoot)) return initializeManagedRelease(trusted);
    }).catch(() => { if (!stopping) emitDiagnostic('PROBE_FAILED'); });
  });
  return async () => {
    stopping = true;
    usageSource.close();
    upgrade.abort();
    const deadline = Date.now() + PLUGIN_SHUTDOWN_MS;
    const detached = [...closingSessions.values()].filter(session => session.disconnected);
    await Promise.all([
      startup?.catch(() => {}),
      ...[...activeConnections].map(disconnect => disconnect()),
      ...detached.map(session => shutdownBridge(session.connector, () => session.connector.shutdown(true), deadline)),
    ]);
  };
}
