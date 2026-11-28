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

const now = new Date(2026, 10, 24, 12, 0).getTime();
const commit = 'a1b2c3d' + '0'.repeat(33);
const overview = {
  status: 'ok', reasons: [],
  plugin: {commit: null, installedAt: now},
  paseo: {version: '0.16.2', tested: true},
  claude: {version: '2.1.331', usable: true},
  service: {running: true, since: now},
  sessions: {running: 0}, checkedAt: now,
};
function statusScreen(t, {data = overview, items = [], fail = false} = {}) {
  return mountScreen(t, {file: 'client/status-screen.tsx', pick: 'default', props: {layout: {compact: false}}, rpc: {
    overview: async () => {if (fail) throw Error('private'); return data;},
    'sessions.list': async () => ({items, checkedAt: now}),
    'sessions.archive-blockers': async () => ({blockedIds: []}),
    'cleanup.preview': async () => ({code: 'PROBE_FAILED', message: 'Probe failed'}),
  }});
}
const row = (view, label) => view.texts.slice(view.texts.indexOf(label) + 1, view.texts.indexOf(label) + 3);
const untestedReason = '读不到 Paseo 的版本号，目前可以正常使用。';

test('UIP-1 概览读到数据但安装时间为空时显示破折号，整体读取失败才提示读取失败', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  const installedNull = await statusScreen(t, {data: {...overview, plugin: {commit: null, installedAt: null}}}).settle();
  assert.equal(row(installedNull, '插件版本')[0], '—');
  const withCommit = await statusScreen(t, {data: {...overview, plugin: {commit, installedAt: now}}}).settle();
  assert.deepEqual(row(withCommit, '插件版本'), ['11 月 24 日版', 'a1b2c3d']);
  const failed = await statusScreen(t, {fail: true}).settle();
  assert.equal(row(failed, '插件版本')[0], '读取失败');
  assert.equal(row(failed, 'Paseo')[0], '读取失败');
  assert.ok(failed.texts.includes('读不到运行状态'));
});

test('UIP-2 后台服务持续时间按分钟小时天显示，零级省略且最多两级', async t => {
  const {module: kit} = mountScreen(t, {file: 'client/ui-kit.tsx', pick: 'Frame', rpc: {}});
  for (const [minutes, expected] of [[0, '不到 1 分钟'], [59, '59 分钟'], [120, '2 小时'], [125, '2 小时 5 分钟'], [25 * 60, '1 天 1 小时'], [1445, '1 天 5 分钟'], [1500 + 7, '1 天 1 小时']]) {
    assert.equal(kit.duration(now - minutes * 60000, now), expected, String(minutes));
  }
  assert.equal(kit.duration(now + 60000, now), '不到 1 分钟');
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  const shown = await statusScreen(t, {data: {...overview, service: {running: true, since: now - 125 * 60000}}}).settle();
  assert.deepEqual(row(shown, '后台服务'), ['运行中', '已持续 2 小时 5 分钟']);
  assert.ok(shown.texts.some(text => text.startsWith('后台服务已运行 2 小时 5 分钟 · 检查于 ')));
});

test('UIP-3 概览仅有未测试提醒且版本缺失时，提醒条只出现一次对应原因并沿用需要留意标题', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  const data = {...overview, status: 'attention', reasons: ['PASEO_UNTESTED'], paseo: {version: null, tested: false}};
  const view = await statusScreen(t, {data}).settle();
  const {module: {healthSummary}} = statusScreen(t);
  assert.deepEqual(healthSummary(data, false), {tone: 'warning', title: '需要留意', lines: [untestedReason]});
  assert.equal(view.texts.filter(text => text === untestedReason).length, 1);
  assert.ok(view.texts.indexOf('需要留意') < view.texts.indexOf(untestedReason));
  assert.equal(row(view, 'Paseo')[0], '读不到版本');
  assert.ok(!view.texts.includes('未测试'));
  assert.ok(!view.texts.includes('终端 Claude 暂时用不了'));
});

test('UIP-3b 未测试提醒叠加其他原因且版本缺失时标题在前、原因按顺序且各出现一次', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  const data = {...overview, status: 'unavailable', reasons: ['PASEO_UNTESTED', 'SERVICE_DOWN'],
    paseo: {version: null, tested: false}, service: {running: false, since: null}};
  const view = await statusScreen(t, {data}).settle();
  const other = '后台服务没有运行';
  assert.ok(view.texts.indexOf('暂时不可用') < view.texts.indexOf(untestedReason));
  assert.ok(view.texts.indexOf(untestedReason) < view.texts.indexOf(other));
  assert.equal(view.texts.filter(text => text === untestedReason).length, 1);
  assert.equal(view.texts.filter(text => text === other).length, 1);
  assert.deepEqual(row(view, '后台服务'), ['没有运行', '停止']);
});

test('UIP-4 版本屏当前版本与更新记录都按七位短提交号显示，缺提交号时不显示', async t => {
  t.mock.timers.enable({apis: ['Date'], now});
  const installed = new Date(2026, 10, 23, 19, 5).getTime();
  const older = 'f9e8d7c' + '1'.repeat(33);
  const make = value => ({
    commit: {value, reason: value === null ? 'COMMIT_UNAVAILABLE' : null},
    installedAt: {value: installed, reason: null},
    rollback: {value: 'available', reason: null},
    latestChange: {value: 'updated', reason: null},
    backups: {value: [], reason: null},
    history: {value: [{at: installed, action: 'update', fromCommit: older, toCommit: value}, {at: installed - 60000, action: 'rollback', fromCommit: null, toCommit: older}], reason: null},
  });
  const render = model => mountScreen(t, {file: 'client/maintenance-screens.tsx', pick: 'VersionsScreen', rpc: {versions: async () => model}}).settle();
  const withCommit = await render(make(commit));
  assert.ok(withCommit.texts.includes('11 月 23 日版'));
  const pill = withCommit.nodes.find(item => item.type === 'Text' && item.children === 'a1b2c3d');
  assert.ok(pill);
  assert.equal(pill.style.fontSize, 12);
  assert.ok(withCommit.texts.includes('更新到 a1b2c3d'));
  assert.ok(withCommit.texts.includes('从 f9e8d7c'));
  assert.ok(withCommit.texts.includes('退回到 f9e8d7c'));
  assert.ok(withCommit.texts.includes('从 未知版本'));
  assert.ok(!withCommit.text.includes(commit) && !withCommit.text.includes(older));
  const withoutCommit = await render(make(null));
  assert.ok(withoutCommit.texts.includes('11 月 23 日版'));
  assert.ok(!withoutCommit.texts.includes('a1b2c3d'));
  assert.ok(withoutCommit.texts.includes('更新到 未知版本'));
});

test('UIP-5 会话状态徽章的文字和圆点使用同一状态色调', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  const items = [
    {id: 'r', title: '运行', cwd: null, state: 'running', startedAt: null, agentRef: null},
    {id: 'f', title: '失败', cwd: null, state: 'failed', startedAt: null, agentRef: null},
    {id: 'l', title: '遗留', cwd: null, state: 'leftover', startedAt: null, agentRef: null},
  ];
  const shown = await statusScreen(t, {items}).settle();
  const tones = themeTokens.themeTokens(theme).tones;
  for (const [label, tone] of [['运行中', 'success'], ['没能启动', 'danger'], ['旧记录', 'warning']]) {
    const index = shown.nodes.findIndex(item => item.type === 'Text' && item.children === label);
    assert.ok(index > 0, label);
    const dot = shown.nodes[index - 1];
    assert.equal(dot.style.borderRadius, 3, label);
    assert.equal(dot.style.backgroundColor, tones[tone].dot, label);
    assert.equal(shown.nodes[index].style.color, tones[tone].foreground, label);
    assert.equal(shown.nodes[index - 2].style.backgroundColor, tones[tone].background, label);
  }
  assert.notEqual(tones.success.dot, tones.danger.dot);
  assert.notEqual(tones.danger.dot, tones.warning.dot);
});

test('UIP-6 当前筛选分组为空时区分总数与分组', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  const running = {id: 'r', title: '运行', cwd: null, state: 'running', startedAt: null, agentRef: null};
  const screen = statusScreen(t, {items: [running]});
  const view = await screen.settle();
  view.button('有问题 0').onPress();
  const filtered = screen.render();
  assert.ok(filtered.texts.includes('这个分组里没有会话'));
  assert.ok(!filtered.texts.includes('还没有终端 Claude 会话'));
  assert.ok(filtered.button('全部 1'));
  const empty = await statusScreen(t, {items: []}).settle();
  assert.ok(empty.texts.includes('还没有终端 Claude 会话'));
  assert.ok(empty.texts.includes('在 Paseo 里新建一个用「终端 Claude」的会话，它就会出现在这里。'));
  assert.ok(!empty.texts.includes('这个分组里没有会话'));
  assert.equal(empty.button('全部 0'), undefined);
});
