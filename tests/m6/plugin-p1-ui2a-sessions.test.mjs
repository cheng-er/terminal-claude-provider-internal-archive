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
async function load(file) {
  const hooks = registerHooks({resolve(key, context, next) {
    return modules.has(key) ? {url:modules.get(key),shortCircuit:true} : next(key, context);
  }});
  try {
    return await import(new URL(file, product));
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
  const children = [];
  const context = {paseo:{agents:{async list({filter,page}) {
    assert.deepEqual(filter, {
      labels:{'paseo.parent-agent-id':'agent-failed'},includeArchived:false,includeBackground:true,
    });
    assert.deepEqual(page, {limit:1});
    return {entries:children.filter(agent => filter.includeArchived || agent.archivedAt == null).map(agent => ({agent})),pageInfo:{hasMore:false}};
  },ref(id) {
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
  return {archived, children, context, handlers, hash, host, root, rows, startedAt, write, resolveRuntime};
}

test('会话列表交叉核对活动记录并只返回允许的字段，调用前后目录哈希相同', async t => {
  const {registerSessionsReadModel} = await load('server/sessions-read-model.ts');
  const f = fixture(t);
  registerSessionsReadModel(f.host, f.resolveRuntime);
  const before = f.hash();
  const {rpc,callback} = f.handlers.get('sessions.list');
  const data = await callback({}, f.context);
  assert.deepEqual(rpc.output.parse(data), data);
  assert.ok(Number.isSafeInteger(data.checkedAt));
  assert.deepEqual(Object.fromEntries(data.items.map(row => [row.id,row])), {
    'terminal-running':{id:'terminal-running',title:'running title',cwd:f.root,state:'running',
      startedAt:Date.parse(f.startedAt),agentRef:{agentId:'agent-running'},lastActivityAt:null,terminalVisible:null,failureHint:null},
    'terminal-failed':{id:'terminal-failed',title:'failed title',cwd:f.root,state:'failed',
      startedAt:Date.parse(f.startedAt),agentRef:null,lastActivityAt:null,terminalVisible:null,failureHint:'终端没能启动，归档后可以重新开始。'},
    'terminal-leftover':{id:'terminal-leftover',title:null,cwd:f.root,state:'leftover',startedAt:null,agentRef:null,
      lastActivityAt:null,terminalVisible:null,failureHint:'原会话已经不在了，留下的记录可以去清理。'},
  });
  assert.equal(f.hash(), before);
  const stale = new Date(Date.now() - 20000);
  fs.utimesSync(path.join(f.root, 'coordinator.lock'), stale, stale);
  assert.equal((await callback({}, f.context)).items.some(row => row.id === 'terminal-running'), false);
});

test('归档请求只接受 id，返回值为封闭的成功、失败或诊断结构', async () => {
  const {sessionsArchiveRpc} = await load('shared/sessions-contract.ts');
  const {name,input,output} = sessionsArchiveRpc;
  assert.equal(name, 'sessions.archive');
  assert.deepEqual(input.parse({id:'terminal-failed'}), {id:'terminal-failed'});
  assert.equal(input.safeParse({id:'terminal-failed', state:'failed'}).success, false);
  assert.deepEqual(output.parse({ok:true}), {ok:true});
  assert.deepEqual(output.parse({ok:false,code:'NOT_FAILED'}), {ok:false,code:'NOT_FAILED'});
  assert.deepEqual(output.parse({code:'TYPE',message:'Invalid input'}), {code:'TYPE',message:'Invalid input'});
  assert.equal(output.safeParse({ok:false,code:'NOT_FAILED', raw:'private'}).success, false);
});

async function archiveFixture(t) {
  const {registerSessionsActions} = await load('server/sessions-actions.ts');
  const f = fixture(t);
  registerSessionsActions(f.host, f.resolveRuntime);
  const invoke = (name, input) => f.handlers.get(name).callback(input, f.context);
  return {...f, archive:() => invoke('sessions.archive', {id:'terminal-failed'}),
    blockers:() => invoke('sessions.archive-blockers', {ids:['terminal-failed']})};
}

test('宿主列表有子会话时返回该行并拒绝归档，宿主调用次数为零', async t => {
  const f = await archiveFixture(t);
  f.children.push({id:'other-provider-child',background:true,labels:{'paseo.parent-agent-id':'agent-failed'}});
  assert.deepEqual(await f.blockers(), {blockedIds:['terminal-failed']});
  assert.deepEqual(await f.archive(), {ok:false,code:'HAS_CHILD_SESSIONS'});
  assert.deepEqual(f.archived, []);
});

test('列表检查后和宿主读取期间变为非 failed 的目标均不能归档', async t => {
  const f = await archiveFixture(t);
  assert.deepEqual(await f.blockers(), {blockedIds:[]});
  const file = 'managed/terminal-failed.json';
  f.write(file, {...f.rows.failed,state:'running'});
  assert.deepEqual(await f.archive(), {ok:false,code:'NOT_FAILED'});
  f.write(file, f.rows.failed);
  const original = f.context.paseo.agents.list;
  f.context.paseo.agents.list = async options => {
    const response = await original(options);
    f.write(file, {...f.rows.failed,state:'starting'});
    return response;
  };
  assert.deepEqual(await f.archive(), {ok:false,code:'NOT_FAILED'});
  assert.deepEqual(f.archived, []);
});

test('M1 只有已归档子会话的 failed 父会话可归档，插件记录哈希相同', async t => {
  const f = await archiveFixture(t);
  f.children.push({id:'archived-child',archivedAt:f.startedAt});
  const before = f.hash();
  assert.deepEqual(await f.blockers(), {blockedIds:[]});
  assert.deepEqual(await f.archive(), {ok:true});
  assert.deepEqual(f.archived, ['agent-failed']);
  assert.equal(f.hash(), before);
});

test('M1 会话列表隔离损坏记录、坏宿主持久化和单条刷新异常', async t => {
  const {registerSessionsReadModel} = await load('server/sessions-read-model.ts');
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'managed/terminal-corrupt.json'), '{');
  f.write('managed/terminal-invalid.json', {v:0});
  f.write('managed/terminal-native.json', {...f.rows.failed, acpSessionId:'terminal-native', agentId:'bad-native'});
  f.write('managed/terminal-refresh.json', {...f.rows.failed, acpSessionId:'terminal-refresh', agentId:'bad-refresh'});
  const ref = f.context.paseo.agents.ref;
  f.context.paseo.agents.ref = id => {
    if (id === 'bad-native') return {refresh: async () => ({agent:{
      id, provider:'terminal-claude', persistence:{sessionId:'plugin:{'},
    }})};
    if (id === 'bad-refresh') return {refresh: async () => {throw Error('refresh failed');}};
    return ref(id);
  };
  registerSessionsReadModel(f.host, f.resolveRuntime);
  const {callback} = f.handlers.get('sessions.list');
  const before = f.hash();
  assert.deepEqual((await callback({}, f.context)).items.map(item => item.id),
    ['terminal-failed', 'terminal-leftover', 'terminal-running']);
  assert.equal(f.hash(), before);
  fs.renameSync(path.join(f.root, 'managed'), path.join(f.root, 'records'));
  fs.symlinkSync(path.join(f.root, 'records'), path.join(f.root, 'managed'), 'junction');
  assert.deepEqual(await callback({}, f.context), {code:'TYPE',message:'Invalid input'});
});

test('宿主列表读取失败时封闭错误，归档调用次数为零', async t => {
  const f = await archiveFixture(t);
  f.context.paseo.agents.list = async () => {throw Error('private provider response');};
  assert.deepEqual(await f.archive(), {code:'PROBE_FAILED',message:'Probe failed'});
  assert.deepEqual(f.archived, []);
});
