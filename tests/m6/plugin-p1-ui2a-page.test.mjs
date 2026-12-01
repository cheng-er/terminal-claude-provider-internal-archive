import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const product = new URL('../../stage/terminal-chat/', import.meta.url);

function load(file, dependencies) {
  const source = readFileSync(new URL(file, product), 'utf8');
  const code = ts.transpileModule(source, {compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX,
  }}).outputText;
  const exports = {};
  vm.runInThisContext('(function(exports,require){' + code + '\n})')(exports, name => {
    assert.ok(Object.hasOwn(dependencies, name), name);
    return dependencies[name];
  });
  return exports;
}

const sharedDeps = {zod:require('zod'), '@getpaseo/plugin':require('@getpaseo/plugin')};
const contracts = Object.fromEntries(['admin', 'cleanup', 'settings', 'sessions'].map(name =>
  ['../shared/' + name + '-contract', load('shared/' + name + '-contract.ts', sharedDeps)]));
const themeTokens = load('client/theme-tokens.ts', {});
const adminIcon = load('client/admin-icon.ts', {});
const flat = node => node == null || typeof node === 'boolean' ? [] : Array.isArray(node) ? node.flatMap(flat)
  : typeof node === 'object' ? [node, ...flat(node.children)] : [node];
const words = node => flat(node).filter(value => typeof value === 'string' || typeof value === 'number').join('');

function statusScreen(rpc, props) {
  const slots = [], queued = [], ran = new Map(), calls = [], rpcs = new Map();
  let cursor = 0;
  const changed = (left, right) => left.some((item, index) => !Object.is(item, right[index]));
  const react = {
    useState(initial) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = {value:typeof initial === 'function' ? initial() : initial};
      const slot = slots[at];
      slot.set ??= next => {slot.value = typeof next === 'function' ? next(slot.value) : next;};
      return [slot.value, slot.set];
    },
    useRef(initial) {const at = cursor++; return slots[at] ??= {current:initial};},
    useCallback(fn, deps) {
      const at = cursor++;
      if (!slots[at] || changed(slots[at].deps, deps)) slots[at] = {fn, deps};
      return slots[at].fn;
    },
    useEffect(fn, deps) {
      const at = cursor++;
      const last = ran.get(at);
      if (!last || changed(last.deps, deps)) queued.push(() => {last?.dispose?.(); ran.set(at, {deps, dispose:fn()});});
    },
  };
  const Modal = Object.assign(function Modal() {}, {Content:'ModalContent'});
  const jsx = (type, values) => typeof type === 'function' && type !== Modal ? type(values) : {type:type === Modal ? 'Modal' : type, ...values};
  const useRpc = definition => {
    if (!rpcs.has(definition.name)) rpcs.set(definition.name, async input => {
      calls.push([definition.name, input]);
      if (!rpc[definition.name]) throw Error('Unknown RPC method: ' + definition.name);
      return rpc[definition.name](input);
    });
    return rpcs.get(definition.name);
  };
  const common = {react, 'react/jsx-runtime':{jsx, jsxs:jsx, Fragment:'Fragment'},
    'react-native':{ActivityIndicator:'ActivityIndicator', Pressable:'Pressable', ScrollView:'ScrollView', Text:'Text', View:'View'},
    '@getpaseo/plugin/client':{useRpc}, '@getpaseo/plugin/client/ui':{Modal},
    './admin-icon':adminIcon, './theme-tokens':themeTokens, ...contracts};
  common['./experience-client'] = load('client/experience-client.ts', {...common, ...sharedDeps});
  const Screen = load('client/status-screen.tsx', {...common, './ui-kit':load('client/ui-kit.tsx', common)}).default;
  function render() {
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0;
      const tree = Screen(props);
      const effects = queued.splice(0);
      if (effects.length) {effects.forEach(effect => effect()); continue;}
      const nodes = flat(tree);
      const pressables = nodes.filter(node => node?.type === 'Pressable');
      const label = node => node.accessibilityLabel ?? words(node.children);
      const texts = nodes.filter(node => node?.type === 'Text').map(node => words(node.children));
      return {nodes, texts, text:texts.join('\n'), modal:nodes.find(node => node?.type === 'Modal'),
        button:name => pressables.find(node => label(node) === name), buttons:name => pressables.filter(node => label(node) === name)};
    }
    throw Error('effects did not settle');
  }
  async function settle() {
    for (let round = 0; round < 6; round++) {await new Promise(resolve => setImmediate(resolve)); render();}
    return render();
  }
  return {render, settle, calls, unmount() {for (const effect of ran.values()) effect.dispose?.();}};
}

const now = new Date(2026, 10, 24, 20, 20).getTime();
const theme = {colors:{foreground:'#111111', foregroundMuted:'#71717a', border:'#cccccc', surface0:'#fafafa', surface1:'#ffffff', surface2:'#eeeeee', accent:'#20744a', accentForeground:'#ffffff'}};
const overview = {status:'ok', reasons:[], plugin:{commit:null, installedAt:null}, paseo:{version:'0.17.4', tested:true},
  claude:{version:'2.1.0', usable:true}, service:{running:true, since:null}, sessions:{running:2}, checkedAt:now};
const items = [
  {id:'run',title:'正在处理',cwd:null,state:'running',startedAt:new Date(2026, 10, 24, 9, 5).getTime(),agentRef:{agentId:'run'},terminalVisible:true},
  {id:'no-ref',title:'引用缺失',cwd:null,state:'running',startedAt:null,lastActivityAt:now - 5 * 60000,agentRef:null},
  {id:'bad',title:'昨日启动',cwd:null,state:'failed',startedAt:new Date(2026, 10, 23, 9, 9).getTime(),agentRef:null,failureHint:'终端没能启动，归档后可以重新开始。'},
  {id:'gone',title:null,cwd:null,state:'leftover',startedAt:null,agentRef:null},
];
function sessionsRpc(rows, {blockedIds = [], blockers} = {}) {
  let list = rows;
  return {
    overview:async () => overview,
    'cleanup.preview':async () => ({code:'PROBE_FAILED', message:'Probe failed'}),
    'sessions.list':async () => ({items:list, checkedAt:now}),
    'sessions.archive-blockers':blockers ?? (async () => ({blockedIds})),
    'sessions.archive':async input => {list = list.filter(row => row.id !== input.id); return {ok:true};},
  };
}
function mount(t, rpc, props) {
  const screen = statusScreen(rpc, {theme, layout:{compact:false}, ...props});
  t.after(screen.unmount);
  return screen;
}

test('三个筛选显示计数，打开只在宿主提供 openAgent 且有引用时出现，去清理依赖跳转回调', async t => {
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  const opened = [], went = [];
  const screen = mount(t, sessionsRpc(items), {navigation:{openAgent:ref => opened.push(ref)}});
  const full = await screen.settle();
  for (const chip of ['全部 4', '运行中 2', '有问题 2']) assert.equal(full.button(chip)?.accessibilityRole, 'tab', chip);
  for (const value of ['今天 09:05', '5 分钟前', '昨天 09:09', '—', '会话已移走', '终端窗口可见', '终端没启动']) {
    assert.ok(full.texts.includes(value), value);
  }
  assert.equal(full.buttons('打开').length, 1);
  full.button('打开').onPress();
  assert.deepEqual(opened, [{agentId:'run'}]);
  assert.equal(full.button('去清理'), undefined);
  assert.match(full.text, /请在「终端 Claude」设置里打开「清理与维护」/);
  full.button('运行中 2').onPress();
  let view = screen.render();
  assert.equal(view.button('运行中 2').accessibilityState.selected, true);
  assert.doesNotMatch(view.text, /昨日启动|会话已移走/);
  view.button('有问题 2').onPress();
  view = screen.render();
  assert.doesNotMatch(view.text, /正在处理|引用缺失/);
  assert.match(view.text, /昨日启动[\s\S]*会话已移走/);

  const plain = await mount(t, sessionsRpc(items), {navigation:{}}).settle();
  assert.equal(plain.buttons('打开').length, 0);
  assert.match(plain.text, /请在 Paseo 会话列表里打开/);
  const linked = await mount(t, sessionsRpc(items), {go:id => went.push(id)}).settle();
  assert.equal(linked.buttons('去清理').length, 1);
  linked.button('去清理').onPress();
  assert.deepEqual(went, ['terminal-claude-cleanup']);
});

test('状态屏的跳转只经由 go 并且只用已注册的设置屏编号', async t => {
  const ids = Object.keys(adminIcon.SCREEN_IDS);
  const targets = [];
  for (const name of readdirSync(new URL('client/', product)).filter(file => file.endsWith('.tsx'))) {
    const source = readFileSync(new URL('client/' + name, product), 'utf8');
    assert.doesNotMatch(source, /onSwitchTab|hasCleanupTab|"概览"/, name);
    for (const match of source.matchAll(/<PageLink[^>]*\bid=\{([^}]+)\}/g)) targets.push(match[1]);
  }
  assert.ok(targets.length >= 4, String(targets.length));
  for (const target of targets) assert.match(target, new RegExp('^SCREEN_IDS\\.(?:' + ids.join('|') + ')$'), target);
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  const went = [];
  const rpc = {...sessionsRpc([items[3]]), 'cleanup.preview':async () => ({reviewHash:'a'.repeat(64), cleanableCount:2, groups:[], blocked:[], history:[]})};
  const view = await mount(t, rpc, {go:id => went.push(id)}).settle();
  assert.ok(view.texts.includes('2 项'));
  for (const button of view.buttons('去清理')) button.onPress();
  view.button('版本与更新').onPress();
  assert.deepEqual(went, ['terminal-claude-cleanup', 'terminal-claude-cleanup', 'terminal-claude-versions']);
});

test('归档先用宿主弹窗确认，取消不发请求，成功后刷新列表', async t => {
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  const screen = mount(t, sessionsRpc([items[2]]), {});
  let view = await screen.settle();
  const archives = () => screen.calls.filter(call => call[0] === 'sessions.archive');
  assert.equal(view.modal, undefined);
  view.button('收起失败会话').onPress();
  view = screen.render();
  assert.equal(view.modal.title, '收起这个失败会话？');
  assert.equal(view.modal.open, true);
  assert.equal(view.modal.children.type, 'ModalContent');
  assert.ok(view.texts.includes('「昨日启动」会从列表移开，对话记录保留。'));
  assert.deepEqual(archives(), []);
  view.button('取消').onPress();
  view = screen.render();
  assert.equal(view.modal, undefined);
  assert.deepEqual(archives(), []);
  view.button('收起失败会话').onPress();
  view = screen.render();
  view.modal.onOpenChange(false);
  assert.equal(screen.render().modal, undefined);
  screen.render().button('收起失败会话').onPress();
  view = screen.render();
  const confirm = view.button('收起会话');
  confirm.onPress();
  confirm.onPress();
  view = await screen.settle();
  assert.deepEqual(archives(), [['sessions.archive', {id:'bad'}]]);
  assert.equal(view.modal, undefined);
  assert.ok(view.texts.includes('还没有终端 Claude 会话'));
  assert.equal(screen.calls.filter(call => call[0] === 'sessions.list').length, 2);
});

test('有子会话的归档按钮置灰并展示裁定文案，确认不了时也不让归档', async t => {
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  const screen = mount(t, sessionsRpc([items[2]], {blockedIds:['bad']}), {});
  const view = await screen.settle();
  assert.equal(view.button('收起失败会话').disabled, true);
  assert.ok(view.texts.includes('请先在 Paseo 处理这个会话的子会话。'));
  assert.ok(!view.texts.includes('终端没能启动，归档后可以重新开始。'));
  assert.deepEqual(screen.calls.find(call => call[0] === 'sessions.archive-blockers'), ['sessions.archive-blockers', {ids:['bad']}]);
  assert.deepEqual(screen.calls.filter(call => call[0] === 'sessions.archive'), []);
  const unknown = await mount(t, sessionsRpc([items[2]], {blockers:async () => {throw Error('private');}}), {}).settle();
  assert.equal(unknown.button('收起失败会话').disabled, true);
  assert.ok(unknown.texts.includes('暂时不能确认能否收起，请点「刷新会话」。'));
  assert.doesNotMatch(unknown.text, /private/);
});

test('重新检查会同时重读概览、会话，并让可清理数量绕过缓存重新统计', async t => {
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  let count = 2;
  const rpc = {...sessionsRpc(items), 'cleanup.preview':async () => ({reviewHash:'a'.repeat(64), cleanableCount:count, groups:[], blocked:[], history:[]})};
  const screen = mount(t, rpc, {go:() => {}});
  let view = await screen.settle();
  assert.ok(view.texts.includes('2 项'));
  assert.deepEqual(screen.calls.filter(call => call[0] === 'cleanup.preview').map(call => call[1]), [{}]);
  count = 5;
  view.button('重新检查').onPress();
  view = await screen.settle();
  assert.deepEqual(screen.calls.filter(call => call[0] === 'cleanup.preview').map(call => call[1]), [{}, {refresh:true}]);
  assert.equal(screen.calls.filter(call => call[0] === 'overview').length, 2);
  assert.equal(screen.calls.filter(call => call[0] === 'sessions.list').length, 2);
  assert.ok(view.texts.includes('5 项'));
});
