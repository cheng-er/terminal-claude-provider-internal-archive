import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {runAcpProvider} from '@getpaseo/plugin/server/acp';
import {negotiateProviderCapabilities, PROVIDER_PROTOCOL_VERSION} from '@getpaseo/plugin/server/provider';
import type {ProviderCatalogOptions, ProviderConnection, ProviderConnectRequest, ProviderEvent, ProviderInput, ProviderStatus, ProviderStatusRequest} from '@getpaseo/plugin/server/provider';
import type {AcpTransformer} from '@getpaseo/plugin/server/acp';
import {registerHostSettings} from './server/host-settings';
import {wrapTerminalConnection} from './server/lifecycle.mjs';
import {PromptBinding} from './server/prompt-binding.mjs';
import {archiveProviderSession, bridgeConnector, readProviderCatalog} from './server/transport.mjs';
import {bridgeLaunch} from './server/bridge-launch.mjs';
import {noticeTransformer} from './server/notice-transformer.mjs';
import {toolDetailTransformer} from './server/tool-detail-transformer.mjs';
import {ApprovalCards, approvalConnector} from './server/approval.mjs';
import {SteerSession, steerConnector} from './server/steer.mjs';
import {resolveTrustedRuntime, runtime} from './server/trusted-bootstrap';
import {registerAdminReadings} from './server/admin-readings.mjs';
import {registerSessionsReadModel} from './server/sessions-read-model.ts';
import {registerSessionsActions} from './server/sessions-actions.ts';
import {registerCleanupReadingsAndActions} from './server/cleanup-service.mjs';
import {registerVersionsReadModel} from './server/versions-read-model.mjs';
import {createTerminalClaudeUsageSource} from './server/usage-source.ts';
import {overviewSchema} from './shared/admin-contract.ts';
import {emitDiagnostic} from './server/diagnostic-outlet.ts';
import {commitCurrentPlugin, preparePluginShims, usesManagedShims} from './server/plugin-shims.mjs';
import {handoffCoordinatorIfNeeded} from './server/coordinator-handoff.mjs';
import {CLOSE_ACK_MS, CLOSE_EXIT_MS, CLOSE_FORCE_MS, CLOSE_TOTAL_MS, PLUGIN_SHUTDOWN_MS, PLUGIN_GRACE_MS} from './shared/close-budgets.mjs';

const STATUS_CODES = {
  unavailable: 'TRUSTED_ROOTS_UNAVAILABLE',
  runtimeInvalid: 'TERMINAL_CHAT_RUNTIME_INVALID',
  registryMissing: 'TERMINAL_CHAT_REGISTRY_MISSING',
  artifactMissing: 'TERMINAL_CHAT_ARTIFACT_MISSING',
} as const;

const PATH_SPAWNED_OR_READ_ARTIFACTS: ReadonlyArray<readonly [string, string]> = [
  ['bridge.mjs', '桥接入口'],
  ['managed-boot.mjs', '协调器引导程序'],
  ['coordinator.mjs', '协调器入口'],
  ['managed-launcher.mjs', '受管终端启动器'],
  ['model-manifest-probe.mjs', '模型清单探针'],
  ['hook/register.mjs', '会话登记钩子'],
  ['hook/notify.mjs', '权限通知钩子'],
  ['sdk/manifest.json', 'SDK 工件清单'],
  ['package-lock.json', 'SDK 锁文件'],
];

function isRegularFile(file: string): boolean {
  try {
    const stat = fs.lstatSync(file);
    return !stat.isSymbolicLink() && stat.isFile();
  } catch {
    return false;
  }
}

function hasValidSdkManifestEntries(manifestFile: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const entries: unknown = 'entries' in parsed ? parsed.entries : null;
    if (!Array.isArray(entries) || entries.length === 0) return false;
    const sdkDir = path.dirname(manifestFile);
    return entries.every((entry: unknown) => {
      if (typeof entry !== 'string' || !entry || path.isAbsolute(entry)) return false;
      const resolved = path.resolve(sdkDir, entry);
      const inside = path.relative(sdkDir, resolved);
      return !inside.startsWith('..') && !path.isAbsolute(inside) && isRegularFile(resolved);
    });
  } catch {
    return false;
  }
}

function isDirectory(directory: string): boolean {
  try {
    const stat = fs.lstatSync(directory);
    return !stat.isSymbolicLink() && stat.isDirectory();
  } catch {
    return false;
  }
}

type ActiveSessionEntry = {
  sessionId: string;
  nativeId?: string;
  closing: {running?: Promise<unknown>};
  detach: () => Promise<void>;
};

type PendingOpenEntry = {
  sessionId: string;
  nativeId?: string;
  waitForArchive?: Promise<void>;
  archived: boolean;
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
  const timeout = new Promise<'timeout'>(resolve => {timer = setTimeout(() => resolve('timeout'), remaining);});
  try {
    return await Promise.race([Promise.resolve().then(work).then(() => 'done' as const), timeout]);
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

export default function contribute(server) {
  const qualifications = new Map<symbol, {version: string | null; qualifiedAt: number}>();
  function rememberQualification(bridge: symbol, message: unknown) {
    const reply = overviewSchema.hostQualificationReply.safeParse(message);
    if (!reply.success || reply.data.qualifiedAt == null || reply.data.version === undefined) {
      qualifications.delete(bridge);
      return;
    }
    const {version, qualifiedAt} = reply.data;
    if (qualifiedAt >= (qualifications.get(bridge)?.qualifiedAt ?? 0)) {
      qualifications.set(bridge, {version, qualifiedAt});
    }
  }
  const closingSessions = new Map();
  const activeConnections=new Set<() => Promise<void>>();
  let stopping=false;
  const upgrade = new AbortController();
  let startup: Promise<void> | undefined;
  function initializeManagedRelease(trusted: NonNullable<ReturnType<typeof resolveTrustedRuntime>>) {
    if (startup) return startup;
    const currentPromise = (async () => {
      upgrade.signal.throwIfAborted();
      let parsed: unknown;
      try {
        parsed = JSON.parse(fs.readFileSync(trusted.runtimeFile, 'utf8'));
      } catch (error) {
        throw Error(STATUS_CODES.runtimeInvalid, {cause: error});
      }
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
    const normal=await closePhase(graceful,PLUGIN_GRACE_MS,deadline);
    if(connector.exitStatus()){
      if(normal==='timeout' && await closePhase(()=>connector.shutdown(true),PLUGIN_SHUTDOWN_MS,deadline)==='timeout')emitDiagnostic('PROBE_FAILED');
      return;
    }
    const result=await closePhase(()=>connector.forceShutdown(true),PLUGIN_SHUTDOWN_MS,deadline);
    if(result!=='done')emitDiagnostic('PROBE_FAILED');
  }
  const hostSettings = registerHostSettings(server, {protectedRoots: runtime.protectedRoots, resolveRuntime: resolveTrustedRuntime});
  async function idleCloseTerminal(){
    const read=await hostSettings.settings.read();
    return read.status==='ready' && (read.values as Record<string, unknown>)?.idleCloseTerminal===true;
  }
  const archiving = new Map<string, Promise<void>>();
  const activeSessions = new Set<ActiveSessionEntry>();
  const pendingOpens = new Set<PendingOpenEntry>();
  registerSessionsReadModel(server, resolveTrustedRuntime);
  registerSessionsActions(server, resolveTrustedRuntime);
  registerCleanupReadingsAndActions(server, resolveTrustedRuntime);
  registerVersionsReadModel(server, resolveTrustedRuntime);
  const usageSource = createTerminalClaudeUsageSource(resolveTrustedRuntime);
  if (typeof server.registerUsageSource === 'function') {
    server.registerUsageSource(usageSource.source);
  }
  server.registerProvider(registerAdminReadings(server, resolveTrustedRuntime, {
    id: 'terminal-claude',
    label: '终端 Claude',
    icon: 'provider/icon.svg',
    // Configure agents.providers.terminal-claude.command with node and the
    // absolute bridge.mjs path. Paseo resolves the command and owns its env.
    command: ['node'],
    async getCatalogCacheKey(options: ProviderCatalogOptions) {
      const trusted = resolveTrustedRuntime();
      if (!trusted) return 'trusted-roots-unavailable';
      const cwd = options.scope === 'workspace' ? options.cwd : null;
      return createHash('sha256').update(JSON.stringify([trusted.runtimeFile, trusted.registry, cwd])).digest('hex');
    },
    async status(_request?: ProviderStatusRequest): Promise<ProviderStatus> {
      const trusted = resolveTrustedRuntime();
      if (!trusted) {
        return {available: false, diagnostic: `受信运行目录不可用（${STATUS_CODES.unavailable}）`};
      }
      try {
        const parsed: unknown = JSON.parse(fs.readFileSync(trusted.runtimeFile, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return {available: false, diagnostic: `受信运行时配置格式无效（${STATUS_CODES.runtimeInvalid}）`};
        }
      } catch {
        return {available: false, diagnostic: `受信运行时配置不可读或不是合法 JSON（${STATUS_CODES.runtimeInvalid}）`};
      }
      if (!isDirectory(trusted.registry)) {
        return {available: false, diagnostic: `受信登记目录不存在（${STATUS_CODES.registryMissing}）`};
      }
      for (const [relative, category] of PATH_SPAWNED_OR_READ_ARTIFACTS) {
        const file = path.join(trusted.pluginRoot, relative);
        if (!isRegularFile(file)) {
          return {available: false, diagnostic: `插件运行时工件缺失或不可用：${category}（${STATUS_CODES.artifactMissing}）`};
        }
        if (relative === 'sdk/manifest.json' && !hasValidSdkManifestEntries(file)) {
          return {available: false, diagnostic: `插件运行时工件缺失或不可用：SDK 入口（${STATUS_CODES.artifactMissing}）`};
        }
      }
      return {available: true, diagnostic: '就绪'};
    },
    async connect(request: ProviderConnectRequest) {
      if(stopping)throw Error('Provider closed');
      if (!request.versions.includes(PROVIDER_PROTOCOL_VERSION)) throw Error('ACP adapter requires provider protocol 1');
      const launch = request.launch;
      if (!launch) throw Error('Terminal Claude launch is unavailable');
      let receive = () => {};
      const turnTransformer: AcpTransformer = {notification(notification, context) {
          if (notification.method === '_terminal_chat/turn') {
            receive({...notification.params, sessionId: context.sessionId});
          }
          return null;
      }};
      const options = {
        id: 'terminal-claude', label: '终端 Claude', command: ['node'],
        transformers: [turnTransformer, noticeTransformer(), toolDetailTransformer()],
      };
      const listeners = new Set();
      const sessions = new Map();
      const opening = new Map<string, PendingOpenEntry>();
      const openingConnectors = new Set<ReturnType<typeof steerConnector>>();
      let closed=false,shutdown:Promise<void>|undefined;
      const emit = event => listeners.forEach(listener => listener(event));
      let catalog: Promise<ProviderConnection> | undefined;
      let unsubscribeCatalog: (() => void) | undefined;
      const unconfirmedBridgeExit={code:'DIRECT_MCP_EXIT_UNCONFIRMED',message:'桥接进程尚未确认退出，请重试关闭。'};
      function finishDetach(session:NonNullable<ReturnType<typeof sessions.get>>) {
        session.unsubscribe();
        if(session.release())session.emitClosed();
      }
      async function detachSession(session:NonNullable<ReturnType<typeof sessions.get>>, releaseOnExited = false){
        if(session.released)return;
        if (!session.detaching) {
          session.detaching = true;
          closingSessions.set(session.sessionId, session);
          if (sessions.get(session.sessionId) === session) sessions.delete(session.sessionId);
          session.unsubscribe();
          void session.connector.waitForExit().then(() => {
            if (session.connector.exitStatus()) finishDetach(session);
          });
        }
        session.steer.close();session.approvals.close();session.binding.close();
        const detached=await closePhase(()=>session.connector.shutdown(true),CLOSE_TOTAL_MS,Date.now()+CLOSE_TOTAL_MS);
        if(detached!=='done'){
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
        capabilities: negotiateProviderCapabilities(request.capabilities,
          ['prompt.message','prompt.command','prompt.image','prompt.steer','session.configure','session.persistence','permission','session.can_stop_runtime','session.archive']),
        onEvent(listener:(event:ProviderEvent)=>void) {listeners.add(listener); return () => listeners.delete(listener);},
        async send(input:ProviderInput):Promise<void> {
          if(closed||stopping)throw Error('Provider closed');
          if(input.type==='session.can_stop_runtime'){
            const session=sessions.get(input.sessionId);
            const closeTerminal=await idleCloseTerminal();
            const canStop=!closingSessions.has(input.sessionId)&&(!session||(!session.closing.running&&!session.steer.hasActiveTurn()&&!session.approvals.pending.size&&!session.promptInFlight));
            if(session)session.idleCanStopAt=canStop&&!closeTerminal?Date.now():undefined;
            emit({type:'session.can_stop_runtime',requestId:input.requestId,sessionId:input.sessionId,canStop});
            return;
          }
          if(input.type==='session.archive'){
            const {requestId,persistence}=input;
            const nativeId=(persistence.data as {sessionId?:unknown}|null)?.sessionId;
            if(persistence.version!==1||typeof nativeId!=='string'||!/^terminal-[a-zA-Z0-9-]+$/.test(nativeId)){
              emit({type:'request.failed',requestId,error:{message:'无法读取会话恢复信息'}});
              return;
            }
            let operation=archiving.get(nativeId);
            if(!operation){
              operation=(async()=>{
                const trusted=resolveTrustedRuntime();
                if(!trusted)throw Error('Trusted runtime unavailable');
                const matching=[...activeSessions].filter(entry=>entry.nativeId===nativeId);
                for(const entry of matching){
                  if(entry.closing.running)await entry.closing.running.catch(()=>{});
                }
                const currentLaunch=bridgeLaunch(launch,trusted);
                await archiveProviderSession({...currentLaunch,env:{...currentLaunch.env,
                  TERMINAL_CHAT_RUNTIME:trusted.runtimeFile,TERMINAL_CHAT_REGISTRY:trusted.registry}},nativeId);
                for(const pendingOpen of pendingOpens){
                  if(pendingOpen.nativeId===nativeId && pendingOpen.waitForArchive!==operation){
                    pendingOpen.archived=true;
                  }
                }
                const remaining=[...activeSessions].filter(entry=>entry.nativeId===nativeId);
                let detachError: unknown;
                for(const entry of remaining){
                  if(entry.closing.running)await entry.closing.running.catch(()=>{});
                  if(!activeSessions.has(entry))continue;
                  try{await entry.detach();}
                  catch(error){detachError??=error;}
                }
                if(detachError!==undefined){
                  emitDiagnostic('PROBE_FAILED');
                  throw detachError;
                }
              })();
              archiving.set(nativeId,operation);
            }
            try{await operation;emit({type:'request.completed',requestId});}
            catch{emit({type:'request.failed',requestId,error:{message:'终端归档未完成，请重试'}});}
            finally{if(archiving.get(nativeId)===operation)archiving.delete(nativeId);}
            return;
          }
          if(input.type==='session.open' && input.config.toolPolicy !== undefined){
            emit({type:'request.failed',requestId:input.requestId,error:{code:'TOOL_POLICY_UNSUPPORTED',message:'当前终端 Claude 不支持工具预授权策略，请移除该策略后重试。'}});
            return;
          }
          let pending = 'sessionId' in input && closingSessions.get(input.sessionId);
          if(pending && input.type==='session.open' && pending.connector.exitStatus()){
            if (pending.detaching) finishDetach(pending);
            else {
              if(pending.closing.running)await pending.closing.running;
              if(closingSessions.get(input.sessionId)===pending)pending.release();
            }
            pending=closingSessions.get(input.sessionId);
          }
          const closeFailed = (reason:'bridge'|'run'|'pending'='pending') => {
            emitDiagnostic('PROBE_FAILED');
            const error=reason==='bridge'
              ? {code:'DIRECT_MCP_BRIDGE_CLOSE_FAILED',message:'桥接进程已退出，关闭请求未正常完成。'}
              : reason==='run'?{code:'DIRECT_MCP_EXIT_UNCONFIRMED',message:'桥接进程已退出，旧运行的退出尚未确认。'}:unconfirmedBridgeExit;
            if('requestId' in input && input.requestId !== undefined)emit({type:'request.failed',requestId:input.requestId,error});
            return error;
          };
          if (pending && input.type !== 'session.close') {
            if (input.type === 'session.prompt' && input.prompt.delivery === 'steer') {
              pending.steer.reject(input.prompt.clientMessageId, '会话正在关闭，无法插入消息');
              return;
            }
            if (pending.detaching) {
              if ('requestId' in input) emit({type:'request.failed',requestId:input.requestId,error:unconfirmedBridgeExit});
            } else closeFailed();
            return;
          }
          if (input.type === 'session.open' || !('sessionId' in input)) {
            if(input.type!=='session.open'){
              const trusted = resolveTrustedRuntime();
              if (!trusted) {
                if (input.type === 'catalog') {
                  emit({type:'catalog', requestId:input.requestId, catalog:{models:[], modes:[]}});
                } else {
                  emit({type:'request.failed', requestId:input.requestId,
                    error:{code:'TRUSTED_ROOTS_UNAVAILABLE', message:'受信运行目录不可用（TRUSTED_ROOTS_UNAVAILABLE）'}});
                }
                return;
              }
              const trustedEnv = {TERMINAL_CHAT_RUNTIME:trusted.runtimeFile, TERMINAL_CHAT_REGISTRY:trusted.registry};
              const managedRelease = usesManagedShims(trusted.pluginRoot);
              const currentLaunch = bridgeLaunch(launch, trusted);
              const trustedRequest = {...request, capabilities:aggregate.capabilities, launch:{...currentLaunch,
                env:{...launch.env, ...trustedEnv, ...(managedRelease ? {TERMINAL_CHAT_HOT_STATE_ROOT:trusted.stateRoot} : {})}}};
              if (input.type === 'catalog') {
                const catalog = await readProviderCatalog(trustedRequest.launch);
                emit({type:'catalog', requestId:input.requestId, catalog});
                return;
              }
              catalog ??= runAcpProvider(options).connect(trustedRequest).then(connection => {
                unsubscribeCatalog = connection.onEvent(emit);
                return connection;
              }).catch(error => {catalog = undefined; throw error;});
              await (await catalog).send(input);
              return;
            }
            const openNativeId = persistentNativeId(input.persistence);
            if (opening.has(input.sessionId) || sessions.has(input.sessionId)) throw Error('Session already open');
            const waitForArchive = openNativeId ? archiving.get(openNativeId) : undefined;
            const pendingOpen: PendingOpenEntry = {
              sessionId: input.sessionId,
              nativeId: openNativeId,
              waitForArchive,
              archived: false,
            };
            opening.set(input.sessionId, pendingOpen);
            pendingOpens.add(pendingOpen);
            const releaseOpening = () => {
              if (opening.get(pendingOpen.sessionId) === pendingOpen) opening.delete(pendingOpen.sessionId);
              pendingOpens.delete(pendingOpen);
            };
            try {
              if(waitForArchive)await waitForArchive.catch(()=>{});
              if (closed || stopping) throw Error('Provider closed');
              if(pendingOpen.archived){
                emit({type:'request.failed',requestId:input.requestId,error:{message:'会话已归档，无法继续打开'}});
                return;
              }
              const trusted = resolveTrustedRuntime();
              if (!trusted) {
                emit({type:'request.failed', requestId:input.requestId,
                  error:{code:'TRUSTED_ROOTS_UNAVAILABLE', message:'受信运行目录不可用（TRUSTED_ROOTS_UNAVAILABLE）'}});
                return;
              }
              const trustedEnv = {TERMINAL_CHAT_RUNTIME:trusted.runtimeFile, TERMINAL_CHAT_REGISTRY:trusted.registry};
              const managedRelease = usesManagedShims(trusted.pluginRoot);
              if (managedRelease) {
                const initialized = await closePhase(() => initializeManagedRelease(trusted), 2000, Date.now() + 2000);
                if (closed || stopping) throw Error('Provider closed');
                if (initialized !== 'done') {
                  emit({type:'request.failed', requestId:input.requestId,
                    error:{code:'DIRECT_MCP_COORDINATOR_NOT_READY', message:'Coordinator handoff is pending or unavailable'}});
                  return;
                }
                if (pendingOpen.archived) {
                  emit({type:'request.failed', requestId:input.requestId, error:{message:'会话已归档，无法继续打开'}});
                  return;
                }
              }
              const currentLaunch = bridgeLaunch(launch, trusted);
              const trustedRequest = {...request, capabilities:aggregate.capabilities, launch:{...currentLaunch,
                env:{...launch.env, ...trustedEnv, ...(managedRelease ? {TERMINAL_CHAT_HOT_STATE_ROOT:trusted.stateRoot} : {})}}};
              if (sessions.has(input.sessionId)) throw Error('Session already open');
            // A dedicated mode selection outranks the pre-D5 settings.mode alias.
            if (Object.hasOwn(input.config.settings ?? {}, 'mode')) {
              const {mode: legacyMode, ...settings} = input.config.settings;
              input = {...input, config: {...input.config, mode: input.config.mode ?? legacyMode, settings}};
            }
              const binding = new PromptBinding();
              const {command, ...sessionOptions} = options;
              const approvals = new ApprovalCards(input.sessionId, emit);
              const steer = new SteerSession(input.sessionId, emit, {
                enabled: aggregate.capabilities.includes('prompt.steer'),
                hasPendingPermissions: () => approvals.pending.size > 0,
              });
              const openRequestId=input.requestId;
              let capabilityProbe=true;
              let hostRejection: string | undefined;
              let opened=false;
              const openSessionId=input.sessionId;
              const connector = steerConnector(approvalConnector(bridgeConnector(trustedRequest.launch, {...input.config.env, ...trustedEnv},
                binding,{onHostRejection:(message:string)=>{hostRejection=message;},onHostQualification:rememberQualification,isCapabilityProbe:()=>capabilityProbe,
                  onTransportLost:()=>{
                    const lost=sessions.get(openSessionId);
                    if(!opened||lost?.binding!==binding||lost.closing.running)return;
                    if (lost.connector.exitStatus()) {
                      lost.steer.close();lost.approvals.close();
                      finishDetach(lost);
                    }
                    else void detachSession(lost).catch(() => emitDiagnostic('PROBE_FAILED'));
                  }}), approvals), steer);
              openingConnectors.add(connector);
              let connection:ProviderConnection;
              try{connection=await runAcpProvider({...sessionOptions, connector}).connect({...trustedRequest, capabilities: aggregate.capabilities});}
              catch(error){
                await closePhase(()=>connector.shutdown(true),CLOSE_TOTAL_MS,Date.now()+CLOSE_TOTAL_MS);
                throw error;
              }
              finally{capabilityProbe=false;openingConnectors.delete(connector);}
              if(closed || pendingOpen.archived){
                steer.close();approvals.close();binding.close();
                await closePhase(()=>Promise.allSettled([connection.close(),connector.shutdown(true)]),CLOSE_TOTAL_MS,Date.now()+CLOSE_TOTAL_MS);
                if(!closed && pendingOpen.archived){
                  emit({type:'request.failed',requestId:openRequestId,error:{message:'会话已归档，无法继续打开'}});
                }
                return;
              }
              const closing = {requestId:'', events:[] as ProviderEvent[],settle:()=>{},accepting:false,failedOpen:false,
                running:undefined as Promise<{code:string;message:string}|undefined>|undefined};
              function cleanupFailedOpen(){
                if(closing.running || closing.failedOpen)return closing.running;
                closing.failedOpen=true;
                if(sessions.get(openSessionId)===sessionRecord)closingSessions.set(openSessionId,sessionRecord);
                const deadline=Date.now()+CLOSE_TOTAL_MS;
                closing.running=Promise.resolve().then(async()=>{
                  steer.close();approvals.close();binding.close();
                  if(!connector.exitStatus()){
                    await closePhase(()=>Promise.allSettled([connector.shutdown(true),connection.close()]),CLOSE_EXIT_MS,deadline);
                  }
                  if(!connector.exitStatus()){
                    await closePhase(async()=>{
                      try{await connector.forceShutdown(true);}
                      catch{await connector.waitForExit();}
                    },CLOSE_FORCE_MS,deadline);
                  }
                  unsubscribe();
                  if(connector.exitStatus()){
                    sessionRecord.release();
                    return;
                  }
                  emitDiagnostic('PROBE_FAILED');
                  return unconfirmedBridgeExit;
                }).finally(()=>{closing.running=undefined;});
                return closing.running;
              }
              const unsubscribe = connection.onEvent(event=>{
                if(pendingOpen.archived || closing.failedOpen)return;
                if(event.type==='request.failed' && event.requestId===openRequestId){
                  if(hostRejection){
                    event={...event,error:{code:'DIRECT_MCP_COORDINATOR_NOT_READY',message:hostRejection}};
                    hostRejection=undefined;
                  }
                  if(!opened && sessions.get(openSessionId)?.binding===binding){
                    const failure=event;
                    void Promise.resolve(cleanupFailedOpen()).then(()=>{
                      releaseOpening();
                      if(!closed && !pendingOpen.archived)emit(failure);
                    });
                    return;
                  }
                }
                if((event.type==='session.opened' || event.type==='session.ready') && event.sessionId===openSessionId){
                  opened=true;
                }
                if(event.type==='session.opened'){
                  const record=sessions.get(event.sessionId);
                  const openedNativeId=persistentNativeId(event.persistence);
                  if(record?.binding===binding&&openedNativeId)record.nativeId=openedNativeId;
                  const allowed=event.capabilities.filter((cap:string)=>aggregate.capabilities.includes(cap));
                  for(const cap of ['prompt.steer','session.can_stop_runtime','session.archive']){
                    if(aggregate.capabilities.includes(cap) && !allowed.includes(cap))allowed.push(cap);
                  }
                  event={...event,capabilities:allowed};
                }
                if(closing.requestId&&(event.type==='session.closed'||'requestId' in event&&event.requestId===closing.requestId)){
                  if(closing.accepting){
                    closing.events.push(event);
                    if(event.type==='request.completed'||event.type==='request.failed')closing.settle();
                  }
                }else emit(event);
              });
              if(pendingOpen.archived){
                unsubscribe();steer.close();approvals.close();binding.close();
                await closePhase(()=>Promise.allSettled([connection.close(),connector.shutdown(true)]),CLOSE_TOTAL_MS,Date.now()+CLOSE_TOTAL_MS);
                emit({type:'request.failed',requestId:openRequestId,error:{message:'会话已归档，无法继续打开'}});
                return;
              }
              if(closingSessions.has(input.sessionId)){unsubscribe();await connection.close();closeFailed();return;}
              const sessionId=input.sessionId;
              const sessionRecord = {
                sessionId,
                nativeId: openNativeId,
                binding,
                connection,
                unsubscribe,
                connector,
                closing,
                approvals,
                steer,
                promptInFlight: 0,
                detaching: false,
                released: false,
                closedEmitted: false,
                emitClosed: () => {
                  if (sessionRecord.closedEmitted) return;
                  sessionRecord.closedEmitted = true;
                  emit({type: 'session.closed', sessionId});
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
              try{await connection.send(input);}
              catch(error){
                if(!pendingOpen.archived){
                  if(!opened)await cleanupFailedOpen();
                  throw error;
                }
              }
              if(closing.failedOpen)await closing.running;
              return;
            } finally {
              releaseOpening();
            }
          }
          const session = pending || sessions.get(input.sessionId);
          if (!session) {
            if(input.type==='session.close'){emit({type:'request.completed',requestId:input.requestId});return;}
            if(input.type==='session.prompt')emit({type:'session.closed',sessionId:input.sessionId});
            throw Error('Unknown terminal session');
          }
          if (input.type === 'session.permission') {
            await session.approvals.answer(input);
            return;
          }
          if (input.type === 'session.close') {
            const closing=session.closing;
            if(closing.running){
              const separateRequest=closing.requestId!==input.requestId;
              const error=await closing.running;
              if(separateRequest){
                if(error)emit({type:'request.failed',requestId:input.requestId,error});
                else emit({type:'request.completed',requestId:input.requestId});
              }
              return;
            }
            if(session.idleCanStopAt!==undefined&&!await idleCloseTerminal()&&Date.now()-session.idleCanStopAt<=3000&&
               !session.steer.hasActiveTurn()&&!session.approvals.pending.size&&!session.promptInFlight&&!archiving.has(session.nativeId)){
              if(closing.running)return aggregate.send(input);
              session.idleCanStopAt=undefined;
              closing.requestId=input.requestId;
              closing.running=(async()=>{
                try {await detachSession(session);}
                catch {return closeFailed(session.connector.exitStatus() ? 'bridge' : 'pending');}
                emit({type:'request.completed',requestId:input.requestId});
              })();
              try{await closing.running;}finally{closing.running=undefined;}
              return;
            }
            if (session.detaching) {
              if (session.connector.exitStatus()) {
                finishDetach(session);
                emit({type:'request.completed',requestId:input.requestId});
              } else if (closing.requestId !== input.requestId) {
                emit({type:'request.failed',requestId:input.requestId,error:unconfirmedBridgeExit});
              }
              return;
            }
            if(closing.running)return aggregate.send(input);
            closingSessions.set(input.sessionId,session);
            session.steer.close(null, '会话正在关闭，无法插入消息');
            closing.requestId=input.requestId;
            const deadline=Date.now()+CLOSE_TOTAL_MS;
            closing.running=(async()=>{
              let acknowledged=true;
              if(!pending){
                closing.accepting=true;
                const ack=new Promise<void>(resolve=>{closing.settle=resolve;});
                acknowledged=await closePhase(async()=>{await session.connection.send(input);await ack;},CLOSE_ACK_MS,deadline)==='done';
                if(!acknowledged){closing.accepting=false;session.unsubscribe();}
                closing.settle();
              }
              const graceful=pending?'done':await closePhase(()=>session.connector.shutdown(false,true),CLOSE_EXIT_MS,deadline);
              let status=session.connector.exitStatus();
              if(!status){
                await closePhase(async()=>{
                  try{await session.connector.forceShutdown();}
                  catch{await session.connector.waitForExit();}
                },CLOSE_FORCE_MS,deadline);
                status=session.connector.exitStatus();
              }
              closing.accepting=false;
              session.unsubscribe();
              if(!status)return closeFailed();
              session.release();
              if(status.code===73)return closeFailed('run');
              if(('code' in status && status.code!==0)||!acknowledged||graceful!=='done')return closeFailed('bridge');
              if(pending){
                if(!closing.failedOpen)session.emitClosed();
                emit({type:'request.completed',requestId:input.requestId});
              }else{
                const failure=closing.events.find((event:ProviderEvent)=>event.type==='request.failed');
                if(failure)emitDiagnostic('PROBE_FAILED');
                for(const event of closing.events){
                  if(event.type==='session.closed')session.emitClosed();
                  else emit(event);
                }
                return failure?.error;
              }
            })();
            try {await closing.running;} finally {closing.running=undefined;closing.events.length=0;}
            return;
          }
          if (input.type === 'session.prompt') {
            session.idleCanStopAt=undefined;
            if (input.prompt.delivery === 'steer') {
              await session.steer.submit(input);
            } else {
              session.promptInFlight++;
              try{await session.binding.admit(input.prompt.clientMessageId, () => session.connection.send(input));}
              finally{session.promptInFlight--;}
            }
          } else {
            await session.connection.send(input);
          }
        },
        close() {
          if(shutdown)return shutdown;
          closed=true;
          return shutdown=(async()=>{
            const deadline=Date.now()+PLUGIN_SHUTDOWN_MS;
            const work=[...sessions.entries()].map(async ([sid,session])=>{
              activeSessions.delete(session);
              session.steer.close();
              session.approvals.close();
              session.unsubscribe();
              session.binding.close();
              const pending=closingSessions.get(sid)===session;
              if(pending && !session.closing.running && !stopping){session.disconnected=true;return;}
              const graceful=()=>pending ? session.closing.running : Promise.all([
                session.connector.shutdown(true),session.connection.close(),
              ]);
              await shutdownBridge(session.connector,graceful,deadline);
            });
            for(const connector of openingConnectors)work.push(shutdownBridge(connector,()=>connector.shutdown(true),deadline));
            if(catalog)work.push(closePhase(async()=>{
              const connection=await catalog;
              unsubscribeCatalog?.();
              await connection?.close();
            },PLUGIN_SHUTDOWN_MS,deadline).then(result=>{if(result!=='done')emitDiagnostic('PROBE_FAILED');}));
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
      const disconnect=()=>wrapped.connection.close();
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
    }).catch(() => {
      if (!stopping) emitDiagnostic('PROBE_FAILED');
    });
  });
  return async () => {
    stopping=true;
    usageSource.close();
    upgrade.abort();
    const deadline=Date.now()+PLUGIN_SHUTDOWN_MS;
    const detached=[...closingSessions.values()].filter(session=>session.disconnected);
    await Promise.all([
      startup?.catch(() => {}),
      ...[...activeConnections].map(disconnect=>disconnect()),
      ...detached.map(session=>shutdownBridge(session.connector,()=>session.connector.shutdown(true),deadline)),
    ]);
  };
}
