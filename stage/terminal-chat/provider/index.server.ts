import {runAcpProvider} from '@getpaseo/plugin/server/acp';
import type {ProviderEvent} from '@getpaseo/plugin/server/provider';
import {wrapTerminalConnection} from './server/lifecycle.mjs';
import {PromptBinding} from './server/prompt-binding.mjs';
import {bridgeConnector} from './server/transport.mjs';
import {ApprovalCards, approvalConnector} from './server/approval.mjs';

export default function contribute(server) {
  server.registerProvider({
    id: 'terminal-claude',
    label: '终端 Claude',
    icon: 'icon.svg',
    // Configure agents.providers.terminal-claude.command with node and the
    // absolute bridge.mjs path. Paseo resolves the command and owns its env.
    command: ['node'],
    async connect(request) {
      let receive = () => {};
      const options = {
        id: 'terminal-claude', label: '终端 Claude', command: ['node'],
        transformers: [{notification(notification, context) {
          if (notification.method === '_terminal_chat/turn') {
            receive({...notification.params, sessionId: context.sessionId});
          }
        }}],
      };
      const catalog = await runAcpProvider(options).connect(request);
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
            const connector = approvalConnector(bridgeConnector(request.launch, input.config.env, binding), approvals);
            const connection = await runAcpProvider({...sessionOptions, connector}).connect(request);
            const unsubscribe = connection.onEvent(emit);
            sessions.set(input.sessionId, {binding, connection, unsubscribe, approvals});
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
            let settle: () => void = () => {};
            const acknowledged = new Promise<void>(resolve => { settle = resolve; });
            const unsubscribeAck = session.connection.onEvent((event: ProviderEvent) => {
              if ((event.type === 'request.completed' || event.type === 'request.failed') &&
                  event.requestId === input.requestId) settle();
            });
            try {
              await session.connection.send(input);
              await acknowledged;
            } finally {
              unsubscribeAck(); session.approvals.close(); session.unsubscribe();
              session.binding.close(); sessions.delete(input.sessionId);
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
          await Promise.all([catalog.close(), ...[...sessions.values()].map(session => session.connection.close())]);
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
