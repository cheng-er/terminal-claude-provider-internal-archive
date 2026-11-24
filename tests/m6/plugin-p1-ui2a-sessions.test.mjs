import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire, registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const product = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const modules = new Map(['@getpaseo/plugin','zod'].map(key => [key,pathToFileURL(require.resolve(key)).href]));
async function load() {
  const hooks = registerHooks({resolve(key, context, next) {
    return modules.has(key) ? {url:modules.get(key),shortCircuit:true} : next(key, context);
  }});
  try {
    return Object.assign({}, await import(new URL('server/sessions-read-model.ts', product)),
      await import(new URL('server/sessions-actions.ts', product)));
  } finally {
    hooks.deregister();
  }
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui2a-sessions-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  fs.mkdirSync(path.join(root, 'managed'));
  const write = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
  const startedAt = '2026-11-23T15:17:00.000Z';
  const rows = {
    running:{v:1,acpSessionId:'terminal-running',state:'running',agentId:'agent-running',
      terminalId:'pty',workspaceId:'workspace',runId:'run',startedAt},
    failed:{v:1,acpSessionId:'terminal-failed',state:'start-failed',agentId:'agent-failed',startedAt,
      title:'Failed fallback',error:'private exception',transcriptPath:'private contents'},
    leftover:{v:1,acpSessionId:'terminal-leftover',state:'stopped',agentId:'agent-gone',cwd:root},
  };
  for (const row of Object.values(rows)) write('managed/' + row.acpSessionId + '.json', row);
  write('coordinator.lock', {pid:process.pid,token:'fixture',startedAt});
  write('bindings.json', {v:1,bindings:{pty:{managed:true,archived:false,runId:'run',agentId:'agent-running'}}});
  write('pty.json', {v:1,terminalId:'pty',runId:'run',ended:false,managedAgentId:'agent-running',
    managedSessionId:'terminal-running',workspaceId:'workspace'});
  const agents = new Map(['running','failed'].map(key => [rows[key].agentId, {
    id:rows[key].agentId, provider:'terminal-claude', archivedAt:null, title:key + ' title',
    cwd:root, persistence:{sessionId:rows[key].acpSessionId}, timeline:'private contents',
  }]));
  agents.get('agent-running').persistence = {
    sessionId:'plugin:' + JSON.stringify({version:1,data:{sessionId:rows.running.acpSessionId}}),
  };
  const archived = [];
  const context = {paseo:{agents:{ref(id) {
    return {
      async refresh() {
        const agent = agents.get(id);
        return agent ? {agent} : null;
      },
      async archive() {archived.push(id);return {archivedAt:startedAt};},
    };
  }}}};
  const handlers = new Map();
  const host = {handle(rpc, callback) {handlers.set(rpc.name, {rpc,callback});}};
  const resolveRuntime = () => ({registry:root});
  const hash = () => {
    const digest = createHash('sha256');
    for (const name of fs.readdirSync(root, {recursive:true}).sort()) {
      const file = path.join(root, name);
      digest.update(name);
      if (fs.statSync(file).isFile()) digest.update(fs.readFileSync(file));
    }
    return digest.digest('hex');
  };
  return {agents, archived, context, handlers, hash, host, root, rows, startedAt, write, resolveRuntime};
}

test('会话列表交叉核对活动记录并只返回允许的字段，调用前后目录哈希相同', async t => {
  const {registerSessionsReadModel} = await load();
  const f = fixture(t);
  registerSessionsReadModel(f.host, f.resolveRuntime);
  const before = f.hash();
  const {rpc,callback} = f.handlers.get('sessions.list');
  const data = await callback({}, f.context);
  assert.deepEqual(rpc.output.parse(data), data);
  assert.ok(Number.isSafeInteger(data.checkedAt));
  assert.deepEqual(Object.fromEntries(data.items.map(row => [row.id,row])), {
    'terminal-running':{id:'terminal-running',title:'running title',cwd:f.root,state:'running',
      startedAt:Date.parse(f.startedAt),agentRef:{agentId:'agent-running'}},
    'terminal-failed':{id:'terminal-failed',title:'failed title',cwd:f.root,state:'failed',
      startedAt:Date.parse(f.startedAt),agentRef:null},
    'terminal-leftover':{id:'terminal-leftover',title:null,cwd:f.root,state:'leftover',startedAt:null,agentRef:null},
  });
  assert.equal(f.hash(), before);
  const stale = new Date(Date.now() - 20000);
  fs.utimesSync(path.join(f.root, 'coordinator.lock'), stale, stale);
  assert.equal((await callback({}, f.context)).items.some(row => row.id === 'terminal-running'), false);
});

test('归档仅通过 Paseo SDK 执行，列表读取之后变成运行中或会话身份变化时拒绝', async t => {
  const {registerSessionsReadModel, registerSessionsActions} = await load();
  const f = fixture(t);
  registerSessionsReadModel(f.host, f.resolveRuntime);
  registerSessionsActions(f.host, f.resolveRuntime);
  const archive = f.handlers.get('sessions.archive');
  const list = f.handlers.get('sessions.list');
  assert.ok((await list.callback({}, f.context)).items.some(row => row.state === 'failed'));
  f.write('managed/terminal-failed.json', {...f.rows.failed,state:'running'});
  assert.deepEqual(await archive.callback({id:'terminal-failed'}, f.context), {ok:false,code:'NOT_FAILED'});
  assert.deepEqual(await archive.callback({id:'terminal-leftover'}, f.context), {ok:false,code:'NOT_FAILED'});
  f.write('managed/terminal-failed.json', f.rows.failed);
  const agent = f.agents.get('agent-failed');
  agent.persistence.sessionId = 'terminal-another';
  assert.deepEqual(await archive.callback({id:'terminal-failed'}, f.context), {ok:false,code:'NOT_FAILED'});
  agent.persistence.sessionId = 'terminal-failed';
  agent.persistence.metadata = {pluginProviderPersistence:{version:1,data:{sessionId:'terminal-other'}}};
  assert.deepEqual(await archive.callback({id:'terminal-failed'}, f.context), {ok:false,code:'NOT_FAILED'});
  agent.persistence.metadata.pluginProviderPersistence.data.sessionId = 'terminal-failed';
  const before = f.hash();
  assert.deepEqual(f.archived, []);
  const result = await archive.callback({id:'terminal-failed'}, f.context);
  assert.deepEqual(archive.rpc.output.parse(result), {ok:true});
  assert.deepEqual(f.archived, ['agent-failed']);
  assert.equal(f.hash(), before);
});

test('归档在获取原会话期间状态发生变化时拒绝', async t => {
  const {registerSessionsActions} = await load();
  const f = fixture(t);
  registerSessionsActions(f.host, f.resolveRuntime);
  const ref = f.context.paseo.agents.ref;
  f.context.paseo.agents.ref = id => {
    const handle = ref(id);
    return {...handle, async refresh() {
      const fresh = await handle.refresh();
      f.write('managed/terminal-failed.json', {...f.rows.failed,state:'starting'});
      return fresh;
    }};
  };
  assert.deepEqual(await f.handlers.get('sessions.archive').callback({id:'terminal-failed'}, f.context),
    {ok:false,code:'NOT_FAILED'});
  assert.deepEqual(f.archived, []);
});
