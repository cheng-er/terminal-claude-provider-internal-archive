import fs from 'node:fs';
import path from 'node:path';

// Synthetic protocol probe. It never launches Claude or a model service.
export default function contribute(server) {
  server.registerProvider({
    id: 'm6-terminal-probe',
    label: 'M6 synthetic terminal',
    connect() {
      const listeners = new Set();
      const sessions = new Map();
      const capabilities = ['prompt.message', 'permission', 'session.persistence'];
      const emit = event => listeners.forEach(listener => listener(event));
      let timer;
      return {
        version: 1,
        capabilities,
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        async send(input) {
          if (input.type === 'catalog') {
            emit({type: 'catalog', requestId: input.requestId, catalog: {models: [], modes: []}});
          } else if (input.type === 'session.open') {
            const root = input.config.cwd;
            sessions.set(input.sessionId, root);
            fs.appendFileSync(path.join(root, 'opens.ndjson'), JSON.stringify({sessionId: input.sessionId, env: {PASEO_AGENT_ID: input.config.env.PASEO_AGENT_ID}, persistence: input.persistence}) + '\n');
            emit({type: 'session.opened', requestId: input.requestId, sessionId: input.sessionId, capabilities, restoration: 'core', cwd: root, persistence: {version: 1, data: {probe: true}}});
            emit({type: 'session.ready', requestId: input.requestId, sessionId: input.sessionId});
            timer ??= setInterval(() => {
              for (const [sessionId, directory] of sessions) {
                const file = path.join(directory, 'event.json');
                if (!fs.existsSync(file)) continue;
                const event = JSON.parse(fs.readFileSync(file, 'utf8'));
                fs.unlinkSync(file);
                emit({...event, sessionId});
              }
            }, 50);
          } else if (input.type === 'session.interrupt') {
            fs.appendFileSync(path.join(sessions.get(input.sessionId), 'interrupts.ndjson'), JSON.stringify(input) + '\n');
          } else if (input.type === 'session.permission') {
            emit({type: 'session.permission_resolved', sessionId: input.sessionId, permissionId: input.permissionId});
          } else if (input.type === 'session.prompt') {
            emit({type: 'session.prompt_result', sessionId: input.sessionId, clientMessageId: input.prompt.clientMessageId, result: {type: 'completed'}});
          } else if (input.type === 'session.close') {
            sessions.delete(input.sessionId);
            emit({type: 'session.closed', sessionId: input.sessionId});
            emit({type: 'request.completed', requestId: input.requestId});
          } else {
            throw new Error('Probe does not implement ' + input.type);
          }
        },
        async close() { clearInterval(timer); listeners.clear(); sessions.clear(); },
      };
    },
  });
  return () => {};
}
