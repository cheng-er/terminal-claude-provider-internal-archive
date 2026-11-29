import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire, registerHooks} from 'node:module';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {providerCatalog} from '../../stage/terminal-chat/managed-contract.mjs';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const modules = new Map(['@getpaseo/plugin', 'zod'].map(key => [key, pathToFileURL(require.resolve(key)).href]));
registerHooks({resolve(key, context, next) {
  if (modules.has(key)) return {url: modules.get(key), shortCircuit: true};
  try {
    return next(key, context);
  } catch (error) {
    if (key.startsWith('.') && !path.extname(key)) return next(key + '.ts', context);
    throw error;
  }
}});
const {createTerminalClaudeUsageSource, isForeignAnthropicEnv, sanitizeUsageAccountKey} = await import('../../stage/terminal-chat/server/usage-source.ts');

function makeFakeSocket(handler) {
  return url => {
    const listeners = new Map();
    const sent = [];
    let closed = false;
    const emit = (event, payload) => {
      for (const fn of [...(listeners.get(event) ?? [])]) fn(payload);
    };
    const socket = {
      url,
      sent,
      addEventListener(event, fn) {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(fn);
      },
      send(raw) {
        const msg = JSON.parse(raw);
        sent.push(msg);
        queueMicrotask(() => {
          if (!closed) handler({url, msg, socket, emit, sendJson: obj => emit('message', {data: JSON.stringify(obj)})});
        });
      },
      close() {
        if (closed) return;
        closed = true;
        emit('close', {});
      },
    };
    queueMicrotask(() => {
      if (!closed) emit('open', {});
    });
    return socket;
  };
}

test('providerCatalog marks bypassPermissions as unattended for cross-provider subagent dispatch', () => {
  const catalog = providerCatalog();
  const bypass = catalog.modes.find(mode => mode.id === 'bypassPermissions');
  assert.ok(bypass);
  assert.equal(bypass.isUnattended, true);
  for (const mode of catalog.modes) {
    if (mode.id !== 'bypassPermissions') assert.equal(mode.isUnattended, undefined);
  }
});

test('usage source filters scope and foreign anthropic env', async () => {
  let socketCalls = 0;
  const created = createTerminalClaudeUsageSource(
    () => ({runtimeFile: 'D:\\fake\\runtime.json'}),
    {
      readRuntimeFile: () => JSON.stringify({url: 'ws://127.0.0.1:16868/ws'}),
      createSocket: () => {
        socketCalls++;
        throw Error('should not connect');
      },
    },
  );
  assert.deepEqual(await created.source.discover({kind: 'global'}), []);
  assert.deepEqual(await created.source.discover({kind: 'session', provider: 'codex', env: {}}), []);
  assert.deepEqual(await created.source.discover({kind: 'session', provider: 'terminal-claude', env: {CLAUDE_CODE_USE_BEDROCK: '1'}}), []);
  assert.deepEqual(await created.source.discover({kind: 'session', provider: 'terminal-claude', env: {CLAUDE_CODE_USE_VERTEX: 'true'}}), []);
  assert.deepEqual(await created.source.discover({kind: 'session', provider: 'terminal-claude', env: {ANTHROPIC_BASE_URL: 'https://proxy.example.com'}}), []);
  assert.equal(socketCalls, 0);
  assert.equal(isForeignAnthropicEnv({ANTHROPIC_BASE_URL: 'https://api.anthropic.com/'}), false);
  assert.equal(sanitizeUsageAccountKey('claude:acc-1.org_2'), 'acc-1.org_2');
});

test('usage source discovers claude report without recursion and forwards cached usage via reportIds', async () => {
  const queries = [];
  const claudeReport = {
    id: 'claude:acc-1.org-1',
    sourceId: 'claude',
    account: {label: 'user@example.com'},
    report: {
      status: 'available',
      planLabel: 'Max 5x',
      windows: [
        {id: 'five_hour', label: 'Session', shortLabel: '5h', summary: true, usedPct: 12, remainingPct: 88, resetsAt: null},
        {id: 'weekly', label: 'Weekly', shortLabel: 'wk', summary: true, usedPct: 45, remainingPct: 55, resetsAt: null},
      ],
      balances: [],
      details: [{id: 'extra_usage', label: 'Extra usage', value: 'Disabled'}],
    },
  };
  let reentrantResult = null;
  let tick = 1000;
  let api;
  const createSocket = makeFakeSocket(({msg, sendJson}) => {
    if (msg.type === 'hello') {
      sendJson({type: 'session', message: {type: 'status', payload: {serverInfo: {features: {usageSources: true}}}}});
      return;
    }
    if (msg.type === 'session' && msg.message?.type === 'usage.list_reports.request') {
      const req = msg.message;
      queries.push({reportIds: req.reportIds ?? null, forceRefresh: req.forceRefresh ?? false});
      if (!req.reportIds) {
        api.source.discover({kind: 'session', provider: 'terminal-claude', env: {}}).then(res => {
          reentrantResult = res;
          sendJson({type: 'session', message: {type: 'usage.list_reports.update', payload: {requestId: req.requestId, report: claudeReport}}});
          sendJson({type: 'session', message: {type: 'usage.list_reports.response', payload: {requestId: req.requestId, error: null}}});
        });
        return;
      }
      sendJson({type: 'session', message: {type: 'usage.list_reports.update', payload: {requestId: req.requestId, report: claudeReport}}});
      sendJson({type: 'session', message: {type: 'usage.list_reports.response', payload: {requestId: req.requestId, error: null}}});
    }
  });

  api = createTerminalClaudeUsageSource(
    () => ({runtimeFile: 'D:\\fake\\runtime.json'}),
    {
      now: () => tick,
      readRuntimeFile: () => JSON.stringify({url: 'ws://127.0.0.1:16868/ws'}),
      createSocket,
    },
  );

  const accounts = await api.source.discover({kind: 'session', provider: 'terminal-claude', env: {}});
  assert.deepEqual(reentrantResult, []);
  assert.deepEqual(accounts, [{
    key: 'acc-1.org-1',
    label: 'user@example.com',
    harness: 'Claude',
    provider: 'terminal-claude-session',
    input: {reportId: 'claude:acc-1.org-1'},
  }]);
  assert.equal(queries.length, 1);
  assert.deepEqual(queries[0], {reportIds: null, forceRefresh: false});

  const first = await api.source.fetch({reportId: 'claude:acc-1.org-1'});
  assert.deepEqual(first, claudeReport.report);
  assert.deepEqual(queries[1], {reportIds: ['claude:acc-1.org-1'], forceRefresh: false});

  tick += 10_000;
  const forced = await api.source.fetch({reportId: 'claude:acc-1.org-1'});
  assert.deepEqual(forced, claudeReport.report);
  assert.deepEqual(queries[2], {reportIds: ['claude:acc-1.org-1'], forceRefresh: true});

  tick += 300_000;
  const periodic = await api.source.fetch({reportId: 'claude:acc-1.org-1'});
  assert.deepEqual(periodic, claudeReport.report);
  assert.deepEqual(queries[3], {reportIds: ['claude:acc-1.org-1'], forceRefresh: false});
});

test('usage source rejects non-loopback daemon url and clears stale report id on miss', async () => {
  const remote = createTerminalClaudeUsageSource(
    () => ({runtimeFile: 'D:\\fake\\runtime.json'}),
    {
      readRuntimeFile: () => JSON.stringify({url: 'ws://192.168.1.9:16868/ws'}),
      createSocket: () => {
        throw Error('must not connect to remote host');
      },
    },
  );
  assert.deepEqual(await remote.source.discover({kind: 'session', provider: 'terminal-claude', env: {}}), []);
  const remoteFetch = await remote.source.fetch({reportId: 'claude:acc-1'});
  assert.equal(remoteFetch.status, 'error');

  let emptyNext = false;
  const api = createTerminalClaudeUsageSource(
    () => ({runtimeFile: 'D:\\fake\\runtime.json'}),
    {
      readRuntimeFile: () => JSON.stringify({url: 'ws://127.0.0.1:16868/ws'}),
      createSocket: makeFakeSocket(({msg, sendJson}) => {
        if (msg.type === 'hello') {
          sendJson({type: 'session', message: {type: 'status', payload: {serverInfo: {features: {usageSources: true}}}}});
          return;
        }
        if (msg.type === 'session' && msg.message?.type === 'usage.list_reports.request') {
          const req = msg.message;
          if (!emptyNext) {
            sendJson({
              type: 'session',
              message: {
                type: 'usage.list_reports.update',
                payload: {requestId: req.requestId, report: {id: 'claude:old', sourceId: 'claude', report: {status: 'available', windows: []}}},
              },
            });
          }
          sendJson({type: 'session', message: {type: 'usage.list_reports.response', payload: {requestId: req.requestId, error: null}}});
        }
      }),
    },
  );

  const initial = await api.source.discover({kind: 'session', provider: 'terminal-claude', env: {}});
  assert.equal(initial.length, 1);
  emptyNext = true;
  const missed = await api.source.fetch({reportId: 'claude:old'});
  assert.equal(missed.status, 'error');
  assert.deepEqual(await api.source.discover({kind: 'session', provider: 'terminal-claude', env: {}}), []);
  api.close();
  const afterClose = await api.source.fetch({reportId: 'claude:old'});
  assert.equal(afterClose.status, 'error');
});
