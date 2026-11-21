import {createHash} from 'node:crypto';
import {runAcpProvider} from '@getpaseo/plugin/server/acp';
import {negotiateProviderCapabilities, PROVIDER_PROTOCOL_VERSION} from '@getpaseo/plugin/server/provider';
import type {ProviderCatalogOptions, ProviderConnection, ProviderConnectRequest, ProviderEvent} from '@getpaseo/plugin/server/provider';
import {registerHostSettings} from './server/host-settings';
import {wrapTerminalConnection} from './server/lifecycle.mjs';
import {PromptBinding} from './server/prompt-binding.mjs';
import {bridgeConnector, readProviderCatalog} from './server/transport.mjs';
import {ApprovalCards, approvalConnector} from './server/approval.mjs';
import {resolveTrustedRuntime, runtime} from './server/trusted-bootstrap';

export default function contribute(server) {
  registerHostSettings(server, {protectedRoots: runtime.protectedRoots});
  server.registerProvider({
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
    async connect(request: ProviderConnectRequest) {
      if (!request.versions.includes(PROVIDER_PROTOCOL_VERSION)) throw Error('ACP adapter requires provider protocol 1');
      const launch = request.launch;
      if (!launch) throw Error('Terminal Claude launch is unavailable');
      let receive = () => {};
      const options = {
        id: 'terminal-claude', label: '终端 Claude', command: ['node'],
        transformers: [{notification(notification, context) {
          if (notification.method === '_terminal_chat/turn') {
            receive({...notification.params, sessionId: context.sessionId});
          }
        }}],
      };
      const listeners = new Set();
      const sessions = new Map();
      const emit = event => listeners.forEach(listener => listener(event));
      let catalog: Promise<ProviderConnection> | undefined;
      let unsubscribeCatalog: (() => void) | undefined;
      const aggregate = {
        version: PROVIDER_PROTOCOL_VERSION,
        capabilities: negotiateProviderCapabilities(request.capabilities,
          ['prompt.message','prompt.command','prompt.image','session.configure','session.persistence','permission']),
        onEvent(listener) {listeners.add(listener); return () => listeners.delete(listener);},
        async send(input) {
          if (input.type === 'session.open' || !('sessionId' in input)) {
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
            const trustedRequest = {...request, launch:{...launch, env:{...launch.env, ...trustedEnv}}};
            if (input.type === 'catalog') {
              const catalog = await readProviderCatalog(trustedRequest.launch);
              emit({type:'catalog', requestId:input.requestId, catalog});
              return;
            }
            if (!('sessionId' in input)) {
              catalog ??= runAcpProvider(options).connect(trustedRequest).then(connection => {
                unsubscribeCatalog = connection.onEvent(emit);
                return connection;
              }).catch(error => {catalog = undefined; throw error;});
              await (await catalog).send(input);
              return;
            }
            if (sessions.has(input.sessionId)) throw Error('Session already open');
            // A dedicated mode selection outranks the pre-D5 settings.mode alias.
            if (Object.hasOwn(input.config.settings ?? {}, 'mode')) {
              const {mode: legacyMode, ...settings} = input.config.settings;
              input = {...input, config: {...input.config, mode: input.config.mode ?? legacyMode, settings}};
            }
            const binding = new PromptBinding();
            const {command, ...sessionOptions} = options;
            const approvals = new ApprovalCards(input.sessionId, emit);
            const connector = approvalConnector(bridgeConnector(trustedRequest.launch, {...input.config.env, ...trustedEnv}, binding), approvals);
            const connection = await runAcpProvider({...sessionOptions, connector}).connect(trustedRequest);
            const closing = {requestId:'', events:[] as ProviderEvent[],settle:()=>{}};
            const unsubscribe = connection.onEvent(event=>{
              if(closing.requestId&&(event.type==='session.closed'||'requestId' in event&&event.requestId===closing.requestId)){
                closing.events.push(event);
                if(event.type==='request.completed'||event.type==='request.failed')closing.settle();
              }else emit(event);
            });
            sessions.set(input.sessionId, {binding, connection, unsubscribe, connector, closing, approvals});
            await connection.send(input);
            return;
          }
          const session = sessions.get(input.sessionId);
          if (!session) throw Error('Unknown terminal session');
          if (input.type === 'session.permission') {
            await session.approvals.answer(input);
            return;
          }
          if (input.type === 'session.close') {
            session.closing.requestId=input.requestId;
            const acknowledged=new Promise<void>(resolve=>{session.closing.settle=resolve;});
            try {
              await session.connection.send(input);
              await acknowledged;
              await session.connector.shutdown();
              for(const event of session.closing.events)emit(event);
            } finally {
              session.unsubscribe();sessions.delete(input.sessionId);
            }
            return;
          }
          if (input.type === 'session.prompt') {
            await session.binding.admit(input.prompt.clientMessageId, () => session.connection.send(input));
          } else {
            await session.connection.send(input);
          }
        },
        async close() {
          for (const session of sessions.values()) {session.approvals.close(); session.unsubscribe(); session.binding.close();}
          await Promise.all([
            catalog?.then(connection => {unsubscribeCatalog?.(); return connection.close();}),
            ...[...sessions.values()].map(async session=>{await session.connection.close();await session.connector.shutdown();}),
          ]);
          sessions.clear(); listeners.clear();
        },
      };
      const wrapped = wrapTerminalConnection(aggregate);
      receive = wrapped.receive;
      return wrapped.connection;
    },
  });
  return () => {};
}
