import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');

function load(file, dependencies) {
  const code = ts.transpileModule(readFileSync(new URL(file, root), 'utf8'), {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText;
  const module = {exports: {}};
  vm.runInThisContext('(function(exports,require){' + code + '\n})')(module.exports, name => {
    assert.ok(Object.hasOwn(dependencies, name), name);
    return dependencies[name];
  });
  return module.exports;
}

const sharedDeps = {zod: require('zod'), '@getpaseo/plugin': require('@getpaseo/plugin')};
const contracts = Object.fromEntries(['admin', 'cleanup', 'settings', 'sessions', 'versions'].map(name =>
  ['../shared/' + name + '-contract', load('shared/' + name + '-contract.ts', sharedDeps)]));
const themeTokens = load('client/theme-tokens.ts', {});
const adminIcon = load('client/admin-icon.ts', {});
const flat = node => node == null || typeof node === 'boolean' ? [] : Array.isArray(node) ? node.flatMap(flat)
  : typeof node === 'object' ? [node, ...flat(node.children)] : [node];
const words = node => flat(node).filter(value => typeof value === 'string' || typeof value === 'number').join('');
const theme = {colors: {foreground: '#111111', foregroundMuted: '#71717a', border: '#cccccc', surface0: '#fafafa', surface1: '#ffffff', surface2: '#eeeeee', accent: '#20744a', accentForeground: '#ffffff'}};

function mountScreen(t, {file, pick, rpc, props = {}, ui = {}}) {
  const slots = [], queued = [], ran = new Map(), calls = [], toasts = [], rpcs = new Map();
  let cursor = 0;
  const changed = (left, right) => left.some((item, index) => !Object.is(item, right[index]));
  const react = {
    useState(initial) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = {value: typeof initial === 'function' ? initial() : initial};
      const slot = slots[at];
      slot.set ??= next => {slot.value = typeof next === 'function' ? next(slot.value) : next;};
      return [slot.value, slot.set];
    },
    useRef(initial) {const at = cursor++; return slots[at] ??= {current: initial};},
    useCallback(fn, deps) {
      const at = cursor++;
      if (!slots[at] || changed(slots[at].deps, deps)) slots[at] = {fn, deps};
      return slots[at].fn;
    },
    useEffect(fn, deps) {
      const at = cursor++;
      const last = ran.get(at);
      if (!last || changed(last.deps, deps)) queued.push(() => {last?.dispose?.(); ran.set(at, {deps, dispose: fn()});});
    },
  };
  const toast = {show: (text, options) => toasts.push([text, options?.variant])};
  const host = {Modal: Object.assign(function Modal() {}, {Content: 'ModalContent'}), copyText: async () => {}, useToast: () => toast, ...ui};
  const jsx = (type, values) => typeof type === 'function' && type !== host.Modal ? type(values) : {type: type === host.Modal ? 'Modal' : type, ...values};
  const useRpc = definition => {
    if (!rpcs.has(definition.name)) rpcs.set(definition.name, async input => {
      calls.push([definition.name, input]);
      if (!rpc[definition.name]) throw Error('Unknown RPC method: ' + definition.name);
      return rpc[definition.name](input);
    });
    return rpcs.get(definition.name);
  };
  const common = {react, 'react/jsx-runtime': {jsx, jsxs: jsx, Fragment: 'Fragment'},
    'react-native': {ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {useRpc}, '@getpaseo/plugin/client/ui': host,
    './admin-icon': adminIcon, './theme-tokens': themeTokens, ...contracts};
  common['./experience-client'] = load('client/experience-client.ts', {...common, ...sharedDeps});
  const module = load(file, {...common, './ui-kit': load('client/ui-kit.tsx', common)});
  const Screen = module[pick];
  const merged = {theme, layout: {compact: true}, ...props};
  function render() {
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0;
      const tree = Screen(merged);
      const effects = queued.splice(0);
      if (effects.length) {effects.forEach(effect => effect()); continue;}
      const nodes = flat(tree);
      const pressables = nodes.filter(node => node?.type === 'Pressable');
      const label = node => node.accessibilityLabel ?? words(node.children);
      const texts = nodes.filter(node => node?.type === 'Text').map(node => words(node.children));
      return {nodes, texts, text: texts.join('\n'),
        button: name => pressables.find(node => label(node) === name), buttons: name => pressables.filter(node => label(node) === name),
        starting: prefix => pressables.find(node => label(node).startsWith(prefix))};
    }
    throw Error('effects did not settle');
  }
  async function settle() {
    for (let round = 0; round < 6; round++) {await new Promise(resolve => setImmediate(resolve)); render();}
    return render();
  }
  t.after(() => {for (const effect of ran.values()) effect.dispose?.();});
  return {module, render, settle, calls, toasts};
}

const installed = new Date(2026, 10, 23, 19, 5).getTime();
const commit = 'a1b2c3d' + '0'.repeat(33);
const overview = (patch = {}) => ({status: 'ok', reasons: [], plugin: {commit: null, installedAt: null}, paseo: {version: '0.17.4', tested: true},
  claude: {version: '2.1.0', usable: true}, service: {running: true, since: null}, sessions: {running: 0}, checkedAt: installed, ...patch});
const statusRpc = data => ({overview: async () => data, 'sessions.list': async () => ({items: [], checkedAt: 0}),
  'cleanup.preview': async () => ({code: 'PROBE_FAILED', message: 'Probe failed'})});
const versions = (patch = {}) => ({commit: {value: commit, reason: null}, installedAt: {value: installed, reason: null},
  rollback: {value: 'available', reason: null}, latestChange: {value: 'updated', reason: null},
  backups: {value: [], reason: null}, history: {value: [], reason: null}, hotUpgradeReady: true, ...patch});

const targetCommit = 'b'.repeat(40);
const rollback = (state = 'candidate') => ({ok: true, data: {
  schemaVersion: 1, checkedAt: installed, currentCommit: commit, targetCommit: state === 'already_target' ? commit : targetCommit,
  state, source: state === 'offline_only' ? 'offline_transaction' : state === 'unknown' || state === 'unavailable' ? 'none' : 'hot_history', code: null,
}});
const versionsScreen = (t, data, ui, experience = {}) => mountScreen(t, {file: 'client/maintenance-screens.tsx', pick: 'VersionsScreen', ui,
  rpc: {versions: typeof data === 'function' ? data : async () => data, ...experience}});

test('未知 Paseo 版本的主动作读取兼容区，版本跳转缺失时显示页名', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: installed});
  const went = [];
  const data = overview({status: 'attention', reasons: ['PASEO_UNTESTED'], paseo: {version: '0.18.1', tested: false}});
  const screen = mountScreen(t, {file: 'client/status-screen.tsx', pick: 'default', rpc: statusRpc(data), props: {go: id => went.push(id)}});
  const view = await screen.settle();
  assert.ok(view.texts.includes('这个 Paseo 版本还在验证'));
  assert.ok(!view.text.includes('0.18.1'));
  assert.doesNotMatch(view.text, /目前可以正常使用|PASEO_UNTESTED/);
  view.button('查看兼容情况').onPress();
  const unavailable = await screen.settle();
  assert.ok(unavailable.texts.includes('暂时读不到兼容情况'));
  assert.ok(unavailable.texts.includes('还没有终端 Claude 会话'));
  assert.deepEqual(screen.calls.filter(([name]) => name === 'compatibility.v1'), [['compatibility.v1', {}]]);
  unavailable.button('版本与更新').onPress();
  assert.deepEqual(went, [adminIcon.SCREEN_IDS.versions]);
  const alone = await mountScreen(t, {file: 'client/status-screen.tsx', pick: 'default', rpc: statusRpc(data)}).settle();
  assert.ok(alone.button('查看兼容情况'));
  assert.match(alone.text, /请在「终端 Claude」设置里打开「版本与更新」/);
  assert.equal(alone.button('版本与更新'), undefined);
});

test('安装时间、在线更新和退回证据分开显示，旧接口的退回线索不能显示命令', async t => {
  t.mock.timers.enable({apis: ['Date'], now: installed});
  for (const [ready, message] of [[true, '可在 Paseo 插件页点「更新」。'], [false, '在线更新暂不可用。请关闭 Paseo 后，通过部署工具更新。']]) {
    const screen = versionsScreen(t, versions({hotUpgradeReady: ready}));
    const view = await screen.settle();
    assert.ok(view.texts.includes('已安装版本（' + commit.slice(0, 7) + '）'));
    assert.ok(!view.texts.includes('版本号暂不可读'));
    assert.ok(view.texts.includes('安装于 ' + new Date(installed).toLocaleString()));
    assert.ok(!view.text.includes(commit));
    assert.ok(view.texts.includes(message));
    assert.ok(view.button('查看退回目标'));
    assert.equal(view.button('复制检查命令'), undefined);
    assert.ok(view.texts.includes('还没有更新记录'));
    assert.ok(view.texts.includes('11 月 23 日 装上之后还没有更新过。'));
    assert.ok(view.texts.includes('还没有备份'));
  }
  const unknown = await versionsScreen(t, versions({installedAt: {value: null, reason: 'INSTALL_TIME_UNAVAILABLE'}, history: {value: null, reason: 'HISTORY_UNAVAILABLE'},
    backups: {value: null, reason: 'BACKUP_RECORDS_UNAVAILABLE'}})).settle();
  assert.ok(unknown.texts.includes('已安装版本（' + commit.slice(0, 7) + '）'));
  assert.ok(unknown.texts.includes('读不到安装时间'));
  assert.ok(unknown.texts.includes('读不到更新记录'));
  assert.ok(unknown.texts.includes('读不到备份记录'));
  assert.equal(unknown.buttons('重试').length, 2);
  const older = await versionsScreen(t, versions({history: undefined})).settle();
  assert.ok(older.texts.includes('还没有更新记录'));
  assert.ok(!older.texts.includes('读不到更新记录'));
  const absent = await versionsScreen(t, {code: 'PROBE_FAILED', message: 'secret'}).settle();
  assert.ok(absent.texts.includes('读不到版本信息'));
  assert.ok(!absent.text.includes('secret'));
  assert.ok(absent.button('重试'));
});

test('状态首屏优先显示可执行的真实故障，保留未验证提醒', () => {
  const {module: {healthSummary}} = mountScreen({after() {}}, {file: 'client/status-screen.tsx', pick: 'default', rpc: {}});
  assert.deepEqual(healthSummary(null, false), {tone: 'neutral', title: '正在检查…', action: 'refresh', compatibility: null});
  assert.deepEqual(healthSummary(null, true), {tone: 'danger', title: '暂时读不到运行状态', action: 'refresh', compatibility: null});
  assert.deepEqual(healthSummary(overview(), false), {tone: 'success', title: '后台服务正在运行', action: 'refresh', compatibility: null});
  assert.deepEqual(healthSummary(overview({status: 'attention', reasons: ['PASEO_UNTESTED'], paseo: {version: '0.17.9', tested: false}}), false),
    {tone: 'warning', title: '这个 Paseo 版本还在验证', action: 'compatibility', compatibility: null});
  assert.deepEqual(healthSummary(overview({status: 'unavailable', reasons: ['PASEO_UNTESTED', 'SERVICE_DOWN'], paseo: {version: null, tested: false}}), false),
    {tone: 'danger', title: '后台服务已停止', action: 'refresh', compatibility: '读不到 Paseo 版本'});
  for (const [reasons, action] of [[['SERVICE_STATUS_UNAVAILABLE', 'CLAUDE_UNUSABLE', 'PROVIDER_UNAVAILABLE'], 'repair'],
    [['SERVICE_STATUS_UNAVAILABLE', 'CLAUDE_UNUSABLE'], 'settings'], [['SERVICE_STATUS_UNAVAILABLE'], 'refresh']]) {
    assert.equal(healthSummary(overview({status: 'unavailable', reasons}), false).action, action);
  }
});

test('候选退回的检查命令可复制，失败时显示同一句可选命令', async t => {
  let rejected = false;
  let copied;
  const screen = versionsScreen(t, versions(), {async copyText(text) {
    if (rejected) throw new Error('private fixture detail');
    copied = text;
  }}, {'versions.rollback-preview.v1': async () => rollback()});
  let view = await screen.settle();
  assert.equal(view.button('复制检查命令'), undefined);
  view.button('查看退回目标').onPress();
  view = await screen.settle();
  assert.ok(view.texts.includes('已找到上一版插件'));
  assert.ok(!view.text.includes(targetCommit));
  view.button('复制检查命令').onPress();
  view = await screen.settle();
  assert.equal(copied, 'node deploy/hot-update.mjs --check --rollback');
  assert.deepEqual(screen.toasts, [['已复制检查命令', 'success']]);
  assert.ok(view.texts.includes('已复制检查命令'));
  rejected = true;
  view.button('复制检查命令').onPress();
  const failure = await screen.settle();
  assert.deepEqual(screen.toasts.at(-1), ['请选中并复制退回命令', 'warning']);
  assert.ok(failure.nodes.some(item => item.selectable === true && item.children === copied));
  assert.doesNotMatch(failure.text, /private fixture detail|robocopy|config\.json|settings\.json/);
});
