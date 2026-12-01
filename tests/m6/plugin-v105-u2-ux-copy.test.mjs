import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {commandOwnsNotice, managedNoticeEvent, visibleRestartTimeoutNotice} from '../../stage/terminal-chat/managed-notice.mjs';
import {noticeTransformer, noticeUpdate} from '../../stage/terminal-chat/server/notice-transformer.mjs';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');

function loadExperience(invoke) {
  const file = new URL('client/experience-client.ts', root);
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  }}).outputText;
  const deps = {zod: require('zod'), '@getpaseo/plugin': require('@getpaseo/plugin'),
    '@getpaseo/plugin/client': {useRpc: contract => input => invoke(contract.name, input)}, react: {useCallback: fn => fn}};
  const exports = {};
  vm.runInThisContext('(function(exports, require){' + code + '\n})')(exports, name => {
    assert.ok(Object.hasOwn(deps, name), name);
    return deps[name];
  });
  return exports;
}

const commit = 'a'.repeat(40);
const target = 'b'.repeat(40);
const paseo = {runningVersion: '0.19.0', installedVersion: '0.19.0.1', displayTested: false, deployment: 'unverified', deploymentCode: null};
const unchecked = {state: 'unverified', source: 'none', checkedAt: null, code: null};
const checks = {admin_rpc: {state: 'pass', source: 'rpc', checkedAt: 1, code: null}, runtime_host: unchecked,
  claude_version: unchecked, sessions_read: unchecked, models: unchecked, terminal_session: unchecked, message_delivery: unchecked};
const compatibility = {schemaVersion: 1, checkedAt: 1, paseo, checks};
const summary = {schemaVersion: 1, createdAt: 1, plugin: {version: '1.0.5', commit}, paseo,
  claude: {version: null, usable: null}, service: {state: 'unknown'}, settings: {state: 'unknown', idleCloseTerminal: null, changedFields: ['hookPort']},
  counts: {sessionsRunning: null, cleanupCleanable: 0, cleanupBlocked: null}, recovery: {hotRollback: 'unknown', lastCleanup: 'partial'},
  checks, recentCodes: ['NEEDS_MANUAL_REVIEW', 'OTHER']};
const rollback = {schemaVersion: 1, checkedAt: 1, currentCommit: commit, targetCommit: target, state: 'candidate', source: 'hot_history', code: null};
const backup = {schemaVersion: 1, id: 'test-backup', status: 'metadata_verified', completedAt: 1, outcome: 'partial',
  cleanedCount: 1, updateCount: 2, deleteCount: null, code: null};
const good = data => ({ok: true, data});

function clients(invoke) {
  const {useCompatibility, useDiagnosticSummary, useRollbackPreview, useBackupPreview} = loadExperience(invoke);
  return {compatibility: useCompatibility(), summary: useDiagnosticSummary(), rollback: useRollbackPreview(), backup: useBackupPreview()};
}

test('四个经验接口采用冻结的名称、参数与结果包装', async () => {
  const responses = {'compatibility.v1': compatibility, 'diagnostics.summary.v1': summary,
    'versions.rollback-preview.v1': rollback, 'cleanup.backup-preview.v1': backup};
  const calls = [];
  const api = clients((name, input) => {calls.push([name, input]); return good(responses[name]);});
  assert.deepEqual(await api.compatibility({refresh: true}), good(compatibility));
  assert.deepEqual(await api.summary({}), good(summary));
  assert.deepEqual(await api.rollback({}), good(rollback));
  assert.deepEqual(await api.backup({id: 'test-backup'}), good(backup));
  assert.deepEqual(calls, [['compatibility.v1', {refresh: true}], ['diagnostics.summary.v1', {}],
    ['versions.rollback-preview.v1', {}], ['cleanup.backup-preview.v1', {id: 'test-backup'}]]);
});

test('四个经验接口的缺失、固定错误、坏响应与 5 秒超时各有可重试结果', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let invoke = () => {throw Error('Unknown RPC tool raw-private');};
  const api = clients((...args) => invoke(...args));
  const all = () => [api.compatibility({}), api.summary({}), api.rollback({}), api.backup({id: backup.id})];
  const expect = async (jobs, expected) => {
    assert.deepEqual(await Promise.all(jobs), Array(4).fill({ok: false, ...expected}));
  };
  await expect(all(), {issue: 'unavailable'});
  invoke = () => ({ok: false, error: {code: 'PROBE_FAILED', message: 'Probe failed'}});
  await expect(all(), {issue: 'server', code: 'PROBE_FAILED'});
  invoke = () => ({ok: false, error: {code: 'PROBE_FAILED', message: 'raw-private'}});
  await expect(all(), {issue: 'invalid'});
  invoke = () => good({schemaVersion: 1, extra: 'raw-private'});
  await expect(all(), {issue: 'invalid'});
  const late = [];
  invoke = () => new Promise(resolve => late.push(resolve));
  const pending = all();
  t.mock.timers.tick(4999);
  let settled = false;
  void pending[0].then(() => {settled = true;});
  await Promise.resolve();
  assert.equal(settled, false);
  t.mock.timers.tick(1);
  await expect(pending, {issue: 'timeout'});
  late.forEach(resolve => resolve(good(compatibility)));
  invoke = () => good(compatibility);
  assert.deepEqual(await api.compatibility({refresh: true}), good(compatibility));
});

const injected = ['-----BEGIN PRIVATE KEY-----', 'Bearer this-is-private', 'C:\\Users\\private\\terminal',
  'private conversation title', 'private message body', 'https://private.invalid/secret', '<img src=x onerror=alert(1)>'];
const injection = injected.join('\n');

test('摘要只序列化固定字段，拒绝额外字段、自由码、版本后缀、重复枚举及超限载荷', async () => {
  const {serializeSummary} = loadExperience(() => {});
  const emitted = serializeSummary(Object.fromEntries(Object.entries(summary).reverse()));
  assert.equal(emitted, JSON.stringify(summary, null, 2));
  assert.ok(Buffer.byteLength(emitted, 'utf8') <= 8192);
  for (const secret of injected) assert.equal(emitted.includes(secret), false);
  for (const bad of [
    {...summary, plugin: {...summary.plugin, path: injection}},
    {...summary, title: injection},
    {...summary, recentCodes: ['VERSION_UNAVAILABLE', injection]},
    {...summary, recentCodes: ['VERSION_UNAVAILABLE', 'VERSION_UNAVAILABLE']},
    {...summary, recentCodes: Array(17).fill('OTHER')},
    {...summary, settings: {...summary.settings, changedFields: ['hookPort', 'hookPort']}},
    {...summary, plugin: {...summary.plugin, version: '1.0.5-' + injection}},
    {...summary, paseo: {...paseo, installedVersion: '1.0.65536'}},
    {...summary, counts: {...summary.counts, sessionsRunning: 1000001}},
    {...summary, createdAt: 8640000000000001},
    {...summary, claude: {version: '机'.repeat(2800), usable: null}},
  ]) {
    assert.equal(serializeSummary(bad), null);
    const api = clients(() => good(bad));
    assert.deepEqual(await api.summary({}), {ok: false, issue: 'invalid'});
  }
  const invalidEvidence = clients(() => good({...compatibility, checks: {...checks, admin_rpc: {...checks.admin_rpc, source: 'none'}}}));
  assert.deepEqual(await invalidEvidence.compatibility({}), {ok: false, issue: 'invalid'});
});

test('备份只接受安全 ID 并核对回包，退回候选必须有两个不同的可信提交', async () => {
  const calls = [];
  const api = clients((name, input) => {
    calls.push([name, input]);
    return name === 'cleanup.backup-preview.v1' ? good({...backup, id: 'another-backup'}) : good({...rollback, targetCommit: commit});
  });
  assert.deepEqual(await api.backup({id: '../backup'}), {ok: false, issue: 'invalid'});
  assert.deepEqual(await api.backup({id: 'valid', path: 'C:/other'}), {ok: false, issue: 'invalid'});
  assert.deepEqual(await api.compatibility({extra: true}), {ok: false, issue: 'invalid'});
  assert.deepEqual(await api.summary({extra: true}), {ok: false, issue: 'invalid'});
  assert.deepEqual(calls, []);
  assert.deepEqual(await api.backup({id: 'test-backup'}), {ok: false, issue: 'invalid'});
  assert.deepEqual(await api.rollback({}), {ok: false, issue: 'invalid'});
});

test('管理通知区分等待、超时、身份未确认和重开成功，保留旧事件标识', () => {
  const base = {runId: 'run', epoch: 1, state: 'close-timeout', terminalVisible: true, lastRestartRequest: 'op'};
  assert.deepEqual(JSON.parse(managedNoticeEvent(base).id), ['run', 1, 'close-timeout', 'op', visibleRestartTimeoutNotice]);
  assert.match(managedNoticeEvent(base).message, /旧终端还开着.*\/restart-terminal/);
  assert.match(managedNoticeEvent({...base, stopFailure: {stage: 'identity'}, error: 'raw'}).message, /无法确认旧终端，未执行关闭/);
  const waiting = {notice: {id: 'wait', kind: 'stop-waiting-mcp', text: 'tools/call PRIVATE'}};
  assert.match(managedNoticeEvent(waiting).message, /工具还在运行/);
  const overdue = managedNoticeEvent({...waiting, stopWait: {overLimit: true}});
  assert.match(overdue.message, /工具结果还没确认/);
  assert.doesNotMatch(overdue.message, /tools\/call|PRIVATE|已重开/);
  const success = managedNoticeEvent({notice: {id: 'done', operationId: 'op', kind: 'forced-restart', text: 'legacy'}});
  assert.equal(success.operationId, 'op');
  assert.equal(success.commandResult, true);
  assert.match(success.message, /终端已重开，可以继续发消息/);
  const options = managedNoticeEvent({notice: {id: 'blocked', operationId: 'op', kind: 'options-restart-blocked', text: 'legacy'}});
  assert.equal(options.level, 'warning');
  assert.equal(options.commandResult, true);
  assert.match(options.message, /设置未切换，本条消息未发出/);
  assert.doesNotMatch(managedNoticeEvent({notice: {id: 'other', kind: 'stop-persist-failed', text: injection}}).message, /已重开|PRIVATE/);
  const legacy = managedNoticeEvent({notice: {id: 'legacy', text: injection}});
  assert.equal(legacy.id, 'legacy');
  assert.match(legacy.message, /^终端状态已更新。.*\/restart-terminal/);
  assert.doesNotMatch(legacy.message, /状态与会话|可以继续|PRIVATE/);
});

test('通知原生时间线形状、命令归属与持久确认沿用同一个事件 ID', async t => {
  const home = process.env.PASEO_HOME;
  assert.ok(home, 'PASEO_HOME must identify the isolated test home');
  await mkdir(home, {recursive: true});
  const directory = await mkdtemp(path.join(home, 'notice-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const sid = 'terminal-u2-notice';
  const file = path.join(directory, 'intents', sid + '.json');
  await mkdir(path.dirname(file), {recursive: true});
  const intent = {activateRequest: 'activation', acpSessionId: sid};
  await writeFile(file, JSON.stringify(intent));
  const bridge = new ManagedBridge({directory, directMcp: true, log() {}});
  Object.assign(bridge, {sid, intent, committed: true});
  const success = managedNoticeEvent({state: 'running', notice: {id: 'old-id', operationId: 'operation', kind: 'forced-restart', text: 'legacy text'}});
  const command = {noticeOperation: 'operation', controller: new AbortController()};
  assert.equal(commandOwnsNotice(success, command), true);
  assert.equal(commandOwnsNotice(success, command, true), false);
  command.controller.abort();
  assert.equal(commandOwnsNotice(success, command), false);
  const frame = noticeUpdate(success.level, success.message, undefined, 'managed-notice-' + success.id);
  assert.deepEqual(noticeTransformer().notification(frame), {type: 'timeline', item: {type: 'notification',
    id: 'managed-notice-old-id', level: 'info', message: '终端已重开，可以继续发消息。'}});
  await bridge.acknowledgeNotice(success.id, () => false);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).noticeAck, undefined);
  await bridge.acknowledgeNotice(success.id);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).noticeAck, 'old-id');
  assert.equal(managedNoticeEvent({state: 'running', notice: {id: 'old-id', operationId: 'operation', kind: 'forced-restart', text: 'new text'}}).id, 'old-id');
});

const sdkRoot = process.env.P32_PLUGIN_ROOT;
assert.ok(sdkRoot, 'P32_PLUGIN_ROOT must identify the isolated SDK');
const sdkRequire = createRequire(path.join(sdkRoot, 'package.json'));
const React = sdkRequire('react');
const renderer = sdkRequire('react-test-renderer');
const {useRpc, PluginRpcProvider} = await import(pathToFileURL(path.join(sdkRoot, 'node_modules/@getpaseo/plugin/dist/client/rpc-context.js')));
const {build} = sdkRequire('esbuild');
const built = await build({entryPoints: [fileURLToPath(new URL('index.client.tsx', root))], bundle: true, format: 'cjs', jsx: 'automatic',
  platform: 'neutral', target: 'es2020', external: ['@getpaseo/plugin', '@getpaseo/plugin/*', 'react', 'react/jsx-runtime', 'react-native', 'zod'], write: false});
const loadBundle = vm.runInThisContext('(function(require){ const module = {exports: {}}; const exports = module.exports;\n' + built.outputFiles[0].text + '\nreturn module.exports; })');
const theme = {colors: {foreground: '#222', foregroundMuted: '#555', surface0: '#fff', surface1: '#eee', surface2: '#ddd', border: '#aaa', accent: '#385', accentForeground: '#fff'}};
const themeDark = {colors: {foreground: '#fff', foregroundMuted: '#bbb', surface0: '#111', surface1: '#222', surface2: '#333', border: '#444', accent: '#686', accentForeground: '#111'}};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function createEntry(ui) {
  const host = {'@getpaseo/plugin': sdkRequire('@getpaseo/plugin'), '@getpaseo/plugin/client': {useRpc}, '@getpaseo/plugin/client/ui': ui,
    react: React, 'react/jsx-runtime': sdkRequire('react/jsx-runtime'), zod: sdkRequire('zod'),
    'react-native': Object.fromEntries(['ActivityIndicator', 'Pressable', 'ScrollView', 'Text', 'View'].map(name => [name, name]))};
  return loadBundle(name => {assert.ok(Object.hasOwn(host, name), name); return host[name];});
}

async function mount(t, page, invoke, {ui = {}, entry = createEntry(ui), openSettings, navigation, surfaceTheme = theme} = {}) {
  const screens = new Map(), calls = [];
  entry.default({openSettings, addSettingsScreen: screen => {screens.set(screen.id, screen.Component);}, addCommandCenterItem() {}});
  const Screen = screens.get('terminal-claude-' + page);
  const call = (name, input) => {calls.push([name, input]); return invoke(name, input);};
  let tree;
  await renderer.act(async () => {tree = renderer.create(React.createElement(PluginRpcProvider, {invoke: call},
    React.createElement(Screen, {theme: surfaceTheme, layout: {compact: true}, navigation})));});
  const flush = () => renderer.act(async () => {await new Promise(resolve => setImmediate(resolve));});
  for (let cycle = 0; cycle < 3; cycle++) await flush();
  t.after(async () => {await renderer.act(async () => tree.unmount());});
  const buttons = label => tree.root.findAllByType('Pressable').filter(node => node.props.accessibilityLabel === label);
  const press = async (label, index = 0) => {
    const button = buttons(label)[index];
    assert.ok(button, label);
    assert.equal(!!button.props.disabled, false, label);
    await renderer.act(async () => {button.props.onPress();});
  };
  const text = () => tree.root.findAllByType('Text').map(node => node.children.join('')).join('\n');
  return {tree, calls, buttons, press, text, flush};
}

const overview = {status: 'unavailable', reasons: ['PASEO_UNTESTED', 'SERVICE_DOWN'], plugin: {commit, installedAt: 1},
  paseo: {version: '0.19.0', tested: false}, claude: {version: null, usable: true}, service: {running: false, since: null}, sessions: {running: 1}, checkedAt: 1};
const versions = {commit: {value: commit, reason: null}, installedAt: {value: 1, reason: null}, rollback: {value: 'available', reason: null},
  latestChange: {value: 'installed', reason: null}, backups: {value: [{id: backup.id, kind: 'cleanup', createdAt: 1, itemCount: 1, status: 'partial', path: 'C:/PRIVATE/backup'}], reason: null}};
const sessions = {checkedAt: 1, items: [
  {id: 'running', title: '继续工作', cwd: 'C:/PRIVATE/project', state: 'running', startedAt: null, agentRef: {agentId: 'agent'}},
  {id: 'failed', title: '上次会话', cwd: 'C:/PRIVATE/project', state: 'failed', startedAt: null, agentRef: null},
]};
const cleanup = {checkedAt: 1, reviewHash: 'a'.repeat(64), cleanableCount: 1, serviceRunning: false, blocked: [], history: [], groups: [
  {kind: 'clear-receipt-residue', count: 1, dates: [], items: [{key: 'key', observedAt: null,
    actions: [{action: 'remove-clear-receipt', operation: 'delete', relativePath: 'runs/secret.json'}]}]},
]};
const generatedAt = new Date(1).toISOString();
const settingsDiagnostics = {expectedRevision: 'r', pending: {status: 'ready', error: null, issues: []}, generatedAt, diagnostics: [],
  active: {status: 'applied', revision: 'r', appliedAt: null, reason: null, changedFields: [], hiddenTerminal: false}};
const old = {'overview': overview, 'sessions.list': sessions, 'sessions.archive-blockers': {blockedIds: []},
  'cleanup.preview': cleanup, versions, 'settings.runtime.read': {status: 'ready', revision: 'r', values: {}},
  'settings.runtime.candidates': {status: 'none', candidates: [], generatedAt}, 'settings.runtime.diagnostics': settingsDiagnostics};
const oldHost = name => {if (!Object.hasOwn(old, name)) throw Error('Unknown RPC method: ' + name); return old[name];};
const plain = /目前可以正常使用|全部正常|宿主 RPC|收据|留证|索引重建|robocopy|\/MIR|reviewHash|PASEO_UNTESTED|SERVICE_DOWN|\.json|C:\/PRIVATE/;

test('旧宿主四页能用，窄屏缺 Modal、Toast 和两种跳转时仍有页内说明', async t => {
  const status = await mount(t, 'status', oldHost, {surfaceTheme: themeDark});
  assert.match(status.text(), /后台服务已停止[\s\S]*这个 Paseo 版本还在验证/);
  assert.match(status.text(), /请在 Paseo 会话列表里打开/);
  assert.match(status.text(), /请在「终端 Claude」设置里打开「版本与更新」/);
  assert.equal(status.buttons('打开').length, 0);
  await status.press('查看兼容情况');
  assert.match(status.text(), /暂时读不到兼容情况[\s\S]*继续工作/);
  await status.press('收起失败会话');
  assert.match(status.text(), /收起这个失败会话？[\s\S]*会从列表移开，对话记录保留/);
  assert.equal(status.tree.root.findAllByProps({accessibilityViewIsModal: true}).length, 1);
  assert.doesNotMatch(status.text(), plain);
  await status.press('取消');
  assert.ok(status.calls.every(([name]) => name !== 'sessions.archive'));

  const settings = await mount(t, 'settings', oldHost);
  assert.match(settings.text(), /保存后生效[\s\S]*保存后需重新部署/);
  assert.doesNotMatch(settings.text(), /连接端口/);
  await settings.press('部署选项');
  assert.match(settings.text(), /连接端口[\s\S]*一般留空/);
  assert.doesNotMatch(settings.text(), plain);

  const cleaning = await mount(t, 'cleanup', oldHost);
  await cleaning.press('清理选中的 1 项');
  assert.match(cleaning.text(), /本次清理 1 项？[\s\S]*计划更新 0 处，删除 1 处/);
  assert.doesNotMatch(cleaning.text(), plain);
  await cleaning.press('取消');
  assert.ok(cleaning.calls.every(([name]) => name !== 'cleanup.apply'));

  const version = await mount(t, 'versions', oldHost);
  assert.match(version.text(), /已安装版本（aaaaaaa）/);
  await version.press('查看退回目标');
  assert.match(version.text(), /暂时确认不了退回目标[\s\S]*清理前备份/);
  assert.equal(version.buttons('复制检查命令').length, 0);
  await version.press('查看备份内容');
  assert.match(version.text(), /暂时读不到备份内容/);
  assert.doesNotMatch(version.text(), plain);
});

test('并行读取兼容，不等待概览或会话完成，返回后按证据显示七项', async t => {
  let finishOverview, finishSessions;
  const waitingOverview = new Promise(resolve => {finishOverview = resolve;});
  const waitingSessions = new Promise(resolve => {finishSessions = resolve;});
  const api = await mount(t, 'status', name => {
    if (name === 'overview') return waitingOverview;
    if (name === 'sessions.list') return waitingSessions;
    if (name === 'compatibility.v1') return good({...compatibility, checks: {...checks,
      runtime_host: {state: 'blocked', source: 'qualification', checkedAt: 1, code: 'MISSING_CAPABILITY'},
      models: {state: 'degraded', source: 'catalog', checkedAt: 1, code: 'CATALOG_FALLBACK'}}});
    return oldHost(name);
  });
  assert.match(api.text(), /正在检查[\s\S]*正在读取会话/);
  await api.press('查看兼容情况');
  assert.match(api.text(), /已验证 1 项 \/ 受限 1 项 \/ 暂时不可用 1 项 \/ 待验证 4 项/);
  assert.match(api.text(), /模型列表 · 受限（使用内置列表）/);
  assert.match(api.text(), /Paseo 运行连接 · 暂时不可用/);
  assert.match(api.text(), /发送消息 · 待验证/);
  assert.match(api.text(), /部署审核尚未确认/);
  assert.match(api.text(), /重开 Paseo 后再检查/);
  assert.doesNotMatch(api.text(), /admin_rpc|CATALOG_FALLBACK/);
  await renderer.act(async () => {finishOverview(overview); finishSessions(sessions);});
  assert.match(api.text(), /后台服务已停止[\s\S]*继续工作/);
  await api.press('重新检查兼容情况');
  assert.deepEqual(api.calls.filter(([name]) => name === 'compatibility.v1'), [['compatibility.v1', {}], ['compatibility.v1', {refresh: true}]]);
});

test('实际页面只为退回候选提供检查命令，备份三态均保留独立结果', async t => {
  for (const [state, heading] of [['candidate', '已找到上一版插件'], ['already_target', '当前已是目标版本'],
    ['offline_only', '只能离线退回'], ['unavailable', '没有可退回的上一版'], ['unknown', '暂时确认不了退回目标']]) {
    const site = await mount(t, 'versions', name => name === 'versions.rollback-preview.v1'
      ? good({...rollback, state, targetCommit: state === 'candidate' ? target : state === 'already_target' ? commit : null,
        source: state === 'candidate' || state === 'already_target' ? 'hot_history' : state === 'offline_only' ? 'offline_transaction' : 'none',
        code: state === 'unknown' ? 'HISTORY_TARGET_MISMATCH' : null}) : oldHost(name));
    assert.equal(site.buttons('复制检查命令').length, 0);
    await site.press('查看退回目标');
    assert.ok(site.text().includes(heading), state);
    assert.equal(site.buttons('复制检查命令').length, Number(state === 'candidate'));
    assert.doesNotMatch(site.text(), /HISTORY_TARGET_MISMATCH|robocopy|\/MIR|config\.json/);
    if (state === 'candidate') {
      await site.press('复制检查命令');
      assert.match(site.text(), /请选中并复制退回命令[\s\S]*node deploy\/hot-update\.mjs --check --rollback/);
    }
  }
  for (const [status, heading] of [['metadata_verified', '已核对备份记录'], ['unavailable', '这份备份暂时读不到'], ['invalid', '这份备份记录有问题']]) {
    const site = await mount(t, 'versions', name => name === 'cleanup.backup-preview.v1' ? good({...backup, status}) : oldHost(name));
    await site.press('查看备份内容');
    assert.ok(site.text().includes(heading), status);
    assert.deepEqual(site.calls.filter(([name]) => name === 'cleanup.backup-preview.v1'), [['cleanup.backup-preview.v1', {id: backup.id}]]);
    assert.doesNotMatch(site.text(), /metadata_verified|C:\/PRIVATE|test-backup/);
    if (status === 'metadata_verified') assert.match(site.text(), /计划更新 2 项 · 计划删除 待确认/);
  }
});

test('摘要点击才生成，内联反馈与手动复制均只使用校验后的数据', async t => {
  let copied, rejectClipboard = false, response = good(summary);
  const rpc = name => name === 'diagnostics.summary.v1' ? response : oldHost(name);
  const site = await mount(t, 'versions', rpc, {ui: {copyText: async text => {
    if (rejectClipboard) throw Error(injection);
    copied = text;
  }}});
  assert.equal(site.calls.some(([name]) => name === 'diagnostics.summary.v1'), false);
  assert.match(site.text(), /已安装版本（aaaaaaa）/);
  await site.press('复制诊断摘要');
  assert.match(site.text(), /已复制诊断摘要/);
  assert.match(site.text(), /1\.0\.5/);
  assert.doesNotMatch(site.text(), /已安装版本（aaaaaaa）/);
  assert.deepEqual(JSON.parse(copied), summary);
  rejectClipboard = true;
  await site.press('复制诊断摘要');
  assert.match(site.text(), /请选中并复制摘要/);
  assert.deepEqual(site.tree.root.findAllByProps({selectable: true}).map(node => node.children.join('')), [copied]);
  response = good({...summary, plugin: {...summary.plugin, commit: target}});
  rejectClipboard = false;
  await site.press('复制诊断摘要');
  assert.match(site.text(), /已安装版本（aaaaaaa）/);
  assert.doesNotMatch(site.text(), /1\.0\.5/);
  response = good({...summary, claude: {...summary.claude, suffix: injection}});
  await site.press('复制诊断摘要');
  assert.match(site.text(), /暂时生成不了诊断摘要/);
  assert.equal(site.tree.root.findAllByProps({selectable: true}).length, 0);
  for (const secret of injected) {
    assert.equal(copied.includes(secret), false);
    assert.equal(site.text().includes(secret), false);
  }
});

test('设置聚焦首个错误，保存冲突先刷新，混合保存与恢复结果显示在页内', async t => {
  const focused = [];
  function SettingsInput({ref, label, onChangeText, error}) {
    React.useImperativeHandle(ref, () => ({focus: () => focused.push(label), replaceText() {}}), [label]);
    return React.createElement('Field', {label, onChangeText, error});
  }
  let values = {}, revision = 'r1', conflict = true;
  const site = await mount(t, 'settings', (name, input) => {
    if (name === 'settings.runtime.read') return {status: 'ready', revision, values};
    if (name === 'settings.runtime.write') {
      assert.equal(input.revision, revision);
      if (conflict) {conflict = false; revision = 'r2'; return {status: 'conflict', error: injection};}
      values = input.values;
      return {status: 'saved', revision: 'r3', values};
    }
    if (name === 'settings.runtime.reset') {
      assert.equal(input.revision, 'r3');
      values = {};
      return {status: 'saved', revision: 'r4', values};
    }
    return oldHost(name);
  }, {ui: {SettingsInput}});
  const field = label => site.tree.root.findAllByType('Field').find(node => node.props.label === label);
  const change = async (label, value) => {await renderer.act(async () => {field(label).props.onChangeText(value);});};
  await site.press('部署选项');
  await change('连接端口', '70000');
  await change('Claude 程序位置', '../not-a-program');
  await site.press('保存');
  assert.deepEqual(focused, ['Claude 程序位置']);
  assert.match(field('Claude 程序位置').props.error, /自动查找 Claude/);
  assert.ok(site.calls.every(([name]) => name !== 'settings.runtime.write'));
  await change('连接端口', '');
  await change('Claude 程序位置', 'C:/Programs/Claude/claude.exe');
  await site.press('保存');
  assert.match(site.text(), /设置已在别处改过/);
  assert.equal(site.buttons('保存')[0].props.disabled, true);
  assert.doesNotMatch(site.text(), /PRIVATE KEY/);
  await site.press('刷新后再改');
  await change('Claude 程序位置', 'C:/Programs/Claude/claude.exe');
  await site.press('空闲 1 小时后自动关闭后台终端');
  await site.press('保存');
  assert.match(site.text(), /空闲关闭设置已更新。部署选项已保存，需重新部署/);
  assert.deepEqual(site.calls.filter(([name]) => name === 'settings.runtime.write').map(([, input]) => input.revision), ['r1', 'r2']);
  await site.press('恢复默认');
  assert.match(site.text(), /已清除自定义设置[\s\S]*运行中的部署选项仍沿用原值/);
});

test('设置存储损坏才提示恢复，临时读取失败先刷新', async t => {
  const failedRead = await mount(t, 'settings', name => {
    if (name === 'settings.runtime.read') throw Error(injection);
    return oldHost(name);
  });
  assert.match(failedRead.text(), /暂时读不到设置/);
  assert.equal(failedRead.buttons('恢复默认').length, 0);
  assert.equal(failedRead.buttons('刷新').length, 1);
  const damaged = await mount(t, 'settings', name => name === 'settings.runtime.read'
    ? {status: 'invalid', revision: 'damaged-revision', error: injection} : oldHost(name));
  assert.match(damaged.text(), /保存的设置已损坏[\s\S]*恢复默认后重新填写/);
  assert.equal(damaged.buttons('恢复默认')[0].props.disabled, false);
  assert.equal(damaged.buttons('保存')[0].props.disabled, true);
  assert.doesNotMatch(damaged.text(), /damaged-revision|PRIVATE KEY/);
});

test('清理刷新后废弃已显示的确认，必须按新批次重新确认', async t => {
  const replacement = {...cleanup, reviewHash: 'b'.repeat(64), groups: cleanup.groups.map(group => ({...group,
    items: group.items.map(item => ({...item, key: 'new-item'}))}))};
  const site = await mount(t, 'cleanup', (name, input) => {
    if (name === 'cleanup.preview') return input.refresh ? replacement : cleanup;
    if (name === 'cleanup.apply') return {ok: false, code: 'STATE_DRIFT'};
    return oldHost(name);
  });
  await site.press('清理选中的 1 项');
  const obsolete = site.buttons('清理')[0].props.onPress;
  await site.press('重新检查');
  assert.equal(site.buttons('清理').length, 0);
  await renderer.act(async () => obsolete());
  assert.ok(site.calls.every(([name]) => name !== 'cleanup.apply'));
  await site.press('清理选中的 1 项');
  await site.press('清理');
  assert.match(site.text(), /记录已有变化，请重新检查并确认这次要清理的内容/);
  assert.deepEqual(site.calls.filter(([name]) => name === 'cleanup.apply'), [['cleanup.apply', {reviewHash: replacement.reviewHash, selectedKeys: ['new-item']}] ]);
});

test('另一份清理页更新预览后，旧确认禁用并提示重新确认', async t => {
  const entry = createEntry({});
  const replacement = {...cleanup, reviewHash: 'b'.repeat(64)};
  let finish;
  const pending = new Promise(resolve => {finish = resolve;});
  const rpc = (name, input) => {
    if (name === 'cleanup.preview') return input.refresh ? replacement : cleanup;
    if (name === 'cleanup.apply') return pending;
    return oldHost(name);
  };
  const first = await mount(t, 'cleanup', rpc, {entry});
  const second = await mount(t, 'cleanup', rpc, {entry});
  await first.press('清理选中的 1 项');
  await second.press('清理选中的 1 项');
  const original = second.buttons('清理')[0].props.onPress;
  await first.press('清理');
  assert.equal(second.buttons('清理')[0].props.disabled, true);
  await renderer.act(async () => finish({ok: false, code: 'STATE_DRIFT'}));
  assert.equal(second.buttons('清理')[0].props.disabled, true);
  assert.match(second.text(), /记录已有变化，请取消后重新确认/);
  await renderer.act(async () => original());
  assert.ok(second.calls.every(([name]) => name !== 'cleanup.apply'));
  await second.press('取消');
  await second.press('清理选中的 1 项');
  assert.equal(second.buttons('清理')[0].props.disabled, false);
});

test('客户端经验契约与服务端对齐：拒绝无样本 blocked、无时间实测项及前导零版本', async () => {
  const cases = [
    {...compatibility, checks: {...compatibility.checks, runtime_host: {state: 'blocked', source: 'none', checkedAt: null, code: 'WRONG_IDENTITY'}}},
    {...compatibility, checks: {...compatibility.checks, runtime_host: {state: 'blocked', source: 'qualification', checkedAt: null, code: 'WRONG_IDENTITY'}}},
    {...compatibility, paseo: {...compatibility.paseo, runningVersion: '01.2.3'}},
  ];
  for (const malformed of cases) {
    const api = clients(() => good(malformed));
    assert.deepEqual(await api.compatibility({}), {ok: false, issue: 'invalid'});
  }
  const okApi = clients(() => good(compatibility));
  assert.deepEqual(await okApi.compatibility({}), good(compatibility));
});
