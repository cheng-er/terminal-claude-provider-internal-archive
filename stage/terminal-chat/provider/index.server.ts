import {runAcpProvider} from '@getpaseo/plugin/server/acp';
import {wrapTerminalConnection} from './server/lifecycle.mjs';

export default function contribute(server) {
  server.registerProvider({
    id: 'terminal-claude',
    label: 'Terminal Claude',
    // Configure agents.providers.terminal-claude.command with node and the
    // absolute bridge.mjs path. Paseo resolves the command and owns its env.
    command: ['node'],
    async connect(request) {
      let receive = () => {};
      const adapter = runAcpProvider({
        id: 'terminal-claude', label: 'Terminal Claude', command: ['node'],
        transformers: [{notification(notification, context) {
          if (notification.method === '_terminal_chat/turn') {
            receive({...notification.params, sessionId: context.sessionId});
          }
        }}],
      });
      const connection = await adapter.connect(request);
      const wrapped = wrapTerminalConnection(connection);
      receive = wrapped.receive;
      return wrapped.connection;
    },
  });
  return () => {};
}
