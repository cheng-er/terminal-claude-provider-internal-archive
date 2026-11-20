import {runAcpProvider} from '@getpaseo/plugin/server/acp';
import type {ProviderEvent} from '@getpaseo/plugin/server/provider';
import {registerHostSettings} from './server/host-settings';
import {wrapTerminalConnection} from './server/lifecycle.mjs';
import {PromptBinding} from './server/prompt-binding.mjs';
import {bridgeConnector} from './server/transport.mjs';
import {ApprovalCards, approvalConnector} from './server/approval.mjs';
import {runtime} from './server/trusted-bootstrap';

export default function contribute(server) {
  const settings = registerHostSettings(server, {protectedRoots: runtime.protectedRoots});
  if (!settings.available || !runtime.runtimeFile || !runtime.registry) return () => {};
  const trustedEnv = {TERMINAL_CHAT_RUNTIME: runtime.runtimeFile, TERMINAL_CHAT_REGISTRY: runtime.registry};
  server.registerProvider({
    id: 'terminal-claude',
    label: '终端 Claude',
    icon: 'provider/icon.svg',
    // Configure agents.providers.terminal-claude.command with node and the
    // absolute bridge.mjs path. Paseo resolves the command and owns its env.
    command: ['node'],
    async connect(request) {
      const trustedRequest = {...request, launch: {...request.launch, env: {...request.launch.env, ...trustedEnv}}};
      let receive = () => {};
      const options = {
        id: 'terminal-claude', label: '终端 Claude', command: ['node'],
        transformers: [{notification(notification, context) {
          if (notification.method === '_terminal_chat/turn') {
            receive({...notification.params, sessionId: context.sessionId});
          }
        }}],
      };
      const catalog = await runAcpProvider(options).connect(trustedRequest);
      const listeners = new Set();
      const sessions = new Map();
      const emit = event => listeners.forEach(listener => listener(event));
      const unsubscribeCatalog = catalog.onEvent(emit);
      const aggregate = {
        version: catalog.version,
        capabilities: catalog.capabilities,
        onEvent(listener) {listeners.add(listener); return () => listeners.delete(listener);},
        async send(input) {
          if (input.type === 'session.open') {
            if (sessions.has(input.sessionId)) throw Error('Session already open');
            // A dedicated mode selection outranks the pre-D5 settings.mode alias.
            const env = {...request.launch.env, ...input.config.env};
            if (!env.TERMINAL_CHAT_ID && Object.hasOwn(input.config.settings ?? {}, 'mode')) {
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
          if (!('sessionId' in input)) {await catalog.send(input); return;}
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
          unsubscribeCatalog();
          for (const session of sessions.values()) {session.approvals.close(); session.unsubscribe(); session.binding.close();}
          await Promise.all([catalog.close(), ...[...sessions.values()].map(async session=>{await session.connection.close();await session.connector.shutdown();})]);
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
