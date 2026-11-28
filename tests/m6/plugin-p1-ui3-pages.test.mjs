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

const installed = new Date(2026, 10, 23, 19, 5).getTime();
const commit = 'a1b2c3d' + '0'.repeat(33);
const overview = (patch = {}) => ({status: 'ok', reasons: [], plugin: {commit: null, installedAt: null}, paseo: {version: '0.17.4', tested: true},
  claude: {version: '2.1.0', usable: true}, service: {running: true, since: null}, sessions: {running: 0}, checkedAt: installed, ...patch});
const statusRpc = data => ({overview: async () => data, 'sessions.list': async () => ({items: [], checkedAt: 0}),
  'cleanup.preview': async () => ({code: 'PROBE_FAILED', message: 'Probe failed'})});
const versions = (patch = {}) => ({commit: {value: commit, reason: null}, installedAt: {value: installed, reason: null},
  rollback: {value: 'available', reason: null}, latestChange: {value: 'updated', reason: null},
  backups: {value: [], reason: null}, history: {value: [], reason: null}, hotUpgradeReady: true, ...patch});
const versionsScreen = (t, data, ui) => mountScreen(t, {file: 'client/maintenance-screens.tsx', pick: 'VersionsScreen', ui,
  rpc: {versions: typeof data === 'function' ? data : async () => data}});

test('状态屏的未测试提醒和插件版本一行都通往版本与更新，缺少跳转回调时不显示入口', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: installed});
  const went = [];
  const data = overview({status: 'attention', reasons: ['PASEO_UNTESTED'], paseo: {version: '0.18.1', tested: false}});
  const view = await mountScreen(t, {file: 'client/status-screen.tsx', pick: 'default', rpc: statusRpc(data), props: {go: id => went.push(id)}}).settle();
  assert.ok(view.texts.includes('需要留意'));
  assert.ok(view.texts.includes('Paseo 已升级到 0.18.1，这个版本还没测试过，目前可以正常使用。'));
  assert.equal(view.texts[view.texts.indexOf('Paseo') + 1], '0.18.1');
  assert.ok(view.texts.includes('未测试'));
  const link = view.nodes.find(node => node?.type === 'Pressable' && node.accessibilityRole === 'link');
  assert.equal(words(link.children), '出问题时怎么退回 ›');
  link.onPress();
  view.button('版本与更新').onPress();
  assert.deepEqual(went, [adminIcon.SCREEN_IDS.versions, adminIcon.SCREEN_IDS.versions]);
  const alone = await mountScreen(t, {file: 'client/status-screen.tsx', pick: 'default', rpc: statusRpc(data)}).settle();
  assert.ok(alone.texts.includes('Paseo 已升级到 0.18.1，这个版本还没测试过，目前可以正常使用。'));
  assert.ok(!alone.nodes.some(node => node?.accessibilityRole === 'link'));
  assert.equal(alone.button('版本与更新'), undefined);
  const source = readFileSync(new URL('client/status-screen.tsx', root), 'utf8');
  assert.doesNotMatch(source, /查看办法|去版本与备份|知道了/);
});

test('版本卡片显示本地日期、短提交号、相对安装时间、在线更新状态和三种退回提示', async t => {
  t.mock.timers.enable({apis: ['Date'], now: installed});
  const {module: {ROLLBACK_COMMAND}} = versionsScreen(t, versions());
  const cases = [
    [{}, '新版本有问题时，可以在终端 Claude 的源码目录运行下面的命令，几秒内退回上一个版本。', true, '已支持在线更新'],
    [{hotUpgradeReady: false}, '可以用部署工具退回上一个版本。', false, '需要先关掉 Paseo 再更新'],
    [{rollback: {value: 'switched', reason: null}}, '现在还没有可以退回的上一个版本。', false, '已支持在线更新'],
    [{rollback: {value: null, reason: 'ROLLBACK_UNDETERMINED'}, hotUpgradeReady: undefined}, '现在还没有可以退回的上一个版本。', false, '需要先关掉 Paseo 再更新'],
  ];
  for (const [patch, rollback, command, pill] of cases) {
    t.mock.timers.setTime(installed);
    const screen = versionsScreen(t, versions(patch));
    const sameDay = await screen.settle();
    assert.ok(sameDay.texts.includes('11 月 23 日版'));
    assert.ok(sameDay.texts.includes('a1b2c3d'));
    assert.ok(!sameDay.text.includes(commit));
    assert.ok(sameDay.texts.includes('刚刚 装上'));
    assert.ok(sameDay.texts.includes(rollback), rollback);
    assert.ok(sameDay.texts.includes(pill), pill);
    assert.equal(sameDay.texts.includes(ROLLBACK_COMMAND), command);
    assert.equal(!!sameDay.button('复制'), command);
    assert.ok(sameDay.texts.includes('还没有更新记录'));
    assert.ok(sameDay.texts.includes('11 月 23 日 装上之后还没有更新过。'));
    assert.ok(sameDay.texts.includes('还没有备份'));
    t.mock.timers.setTime(new Date(2026, 10, 24, 8, 0).getTime());
    assert.ok(screen.render().texts.includes('昨天 19:05 装上'));
    t.mock.timers.setTime(new Date(2026, 10, 26, 8, 0).getTime());
    assert.ok(screen.render().texts.includes('11 月 23 日 装上'));
  }
  t.mock.timers.setTime(installed);
  const unknown = await versionsScreen(t, versions({installedAt: {value: null, reason: 'INSTALL_TIME_UNAVAILABLE'}, history: {value: null, reason: 'HISTORY_UNAVAILABLE'},
    backups: {value: null, reason: 'BACKUP_RECORDS_UNAVAILABLE'}})).settle();
  assert.ok(unknown.texts.includes('a1b2c3d'));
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

test('提醒条文案由 healthSummary 生成：未测试原因按出现顺序与其他原因并列，不再弹出查看办法', () => {
  const {module: {healthSummary}} = mountScreen({after() {}}, {file: 'client/status-screen.tsx', pick: 'default', rpc: {}});
  assert.deepEqual(healthSummary(null, false), {tone: 'danger', title: '正在检查…', lines: []});
  assert.deepEqual(healthSummary(null, true), {tone: 'danger', title: '读不到运行状态', lines: ['请点「重新检查」再试一次。']});
  assert.deepEqual(healthSummary(overview(), false), {tone: 'success', title: '运行正常', lines: []});
  assert.deepEqual(healthSummary(overview({status: 'attention', reasons: ['PASEO_UNTESTED'], paseo: {version: '0.17.9', tested: false}}), false),
    {tone: 'warning', title: '需要留意', lines: ['Paseo 已升级到 0.17.9，这个版本还没测试过，目前可以正常使用。']});
  assert.deepEqual(healthSummary(overview({status: 'unavailable', reasons: ['PASEO_UNTESTED', 'SERVICE_DOWN'], paseo: {version: null, tested: false}}), false),
    {tone: 'danger', title: '暂时不可用', lines: ['读不到 Paseo 的版本号，目前可以正常使用。', '后台服务没有运行']});
  assert.deepEqual(healthSummary(overview({status: 'unavailable', reasons: ['SERVICE_STATUS_UNAVAILABLE', 'CLAUDE_UNUSABLE', 'PROVIDER_UNAVAILABLE']}), false).lines,
    ['读不到后台服务的状态', '找不到能用的 Claude，请到「设置」里确认 Claude 程序位置', '终端 Claude 的运行文件或目录不可用']);
});

test('恢复步骤可复制并给出宿主提示，失败时提示手动选中且原文一直可选', async t => {
  let rejected = false;
  let copied;
  const screen = versionsScreen(t, versions(), {async copyText(text) {
    if (rejected) throw new Error('private fixture detail');
    copied = text;
  }});
  let view = await screen.settle();
  assert.equal(view.button('复制恢复步骤'), undefined);
  view.starting('高级恢复指引').onPress();
  view = screen.render();
  const steps = view.nodes.find(item => item.type === 'Text' && item.selectable === true && typeof item.children === 'string' && item.children.includes('robocopy'));
  assert.ok(steps);
  view.button('复制恢复步骤').onPress();
  await screen.settle();
  assert.equal(copied, steps.children);
  assert.match(copied, /关掉 Paseo[\s\S]+robocopy[\s\S]+terminal-chat-state[\s\S]+\/MIR[\s\S]+config\.json[\s\S]+settings\.json[\s\S]+重新打开 Paseo/);
  assert.match(copied, /<备份目录>/);
  assert.doesNotMatch(copied, /[a-z]:[\\/]|\.paseo|20261123|agent|归档/i);
  assert.deepEqual(screen.toasts, [['已复制恢复步骤', 'success']]);
  rejected = true;
  screen.render().button('复制恢复步骤').onPress();
  const failure = await screen.settle();
  assert.deepEqual(screen.toasts.at(-1), ['复制失败，下面显示了完整内容，可以手动选中', 'warning']);
  assert.ok(failure.nodes.some(item => item.selectable === true && item.children === copied));
  assert.ok(!failure.text.includes('private fixture detail'));
  assert.ok(!screen.toasts.some(([text]) => text.includes('private fixture detail')));
});
