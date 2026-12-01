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

const now = new Date(2026, 10, 24, 12, 0).getTime();


const version = {commit: {value: null, reason: 'COMMIT_UNAVAILABLE'}, installedAt: {value: null, reason: 'INSTALL_TIME_UNAVAILABLE'},
  rollback: {value: 'available', reason: null}, latestChange: {value: null, reason: 'CHANGE_RECORD_UNAVAILABLE'},
  backups: {value: [], reason: null}, hotUpgradeReady: true};
const candidate = {ok: true, data: {schemaVersion: 1, checkedAt: now, currentCommit: 'a'.repeat(40), targetCommit: 'b'.repeat(40),
  state: 'candidate', source: 'hot_history', code: null}};
const versionRpc = {versions: async () => version, 'versions.rollback-preview.v1': async () => candidate};

test('missing host Modal.Content leaves the warning strip and navigation readable', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now});
  let destination;
  const Modal = function Modal() {};
  const data = {status: 'unavailable', reasons: ['PASEO_UNTESTED', 'SERVICE_DOWN'], plugin: {commit: null, installedAt: null},
    paseo: {version: '0.18.1', tested: false}, claude: {version: null, usable: true}, service: {running: false, since: null},
    sessions: {running: 0}, checkedAt: now};
  const screen = mountScreen(t, {file: 'client/status-screen.tsx', pick: 'default', ui: {Modal}, props: {go: id => {destination = id;}}, rpc: {
    overview: async () => data, 'sessions.list': async () => ({items: [], checkedAt: now}),
    'cleanup.preview': async () => ({code: 'PROBE_FAILED', message: 'Probe failed'}),
  }});
  const expanded = await screen.settle();
  assert.ok(expanded.texts.includes('这个 Paseo 版本还在验证'));
  assert.ok(expanded.texts.includes('后台服务已停止'));
  assert.ok(expanded.button('重新检查'));
  assert.ok(!expanded.nodes.some(item => item && typeof item === 'object' && item.type === undefined));
  assert.ok(!expanded.nodes.some(item => item?.type === 'Modal'));
  expanded.button('版本与更新').onPress();
  assert.equal(destination, 'terminal-claude-versions');
  assert.deepEqual(screen.calls.filter(([name]) => /\.(?:write|reset|apply|archive)$/.test(name)), []);
});

test('rejected clipboard leaves the exact check command selectable and reports failure', async t => {
  const screen = mountScreen(t, {file: 'client/maintenance-screens.tsx', pick: 'VersionsScreen',
    ui: {copyText: async () => {throw Error('denied');}}, rpc: versionRpc});
  (await screen.settle()).button('查看退回目标').onPress();
  (await screen.settle()).button('复制检查命令').onPress();
  const view = await screen.settle();
  assert.deepEqual(screen.toasts, [['请选中并复制退回命令', 'warning']]);
  assert.ok(view.nodes.some(item => item?.selectable === true && item.children === screen.module.ROLLBACK_COMMAND));
  assert.ok(!view.text.includes('denied'));
});

test('missing host toast leaves successful clipboard feedback in the page', async t => {
  let copied;
  const screen = mountScreen(t, {file: 'client/maintenance-screens.tsx', pick: 'VersionsScreen',
    ui: {useToast: undefined, copyText: async text => {copied = text;}}, rpc: versionRpc});
  (await screen.settle()).button('查看退回目标').onPress();
  (await screen.settle()).button('复制检查命令').onPress();
  const view = await screen.settle();
  assert.equal(copied, screen.module.ROLLBACK_COMMAND);
  assert.ok(view.texts.includes('已复制检查命令'));
  assert.deepEqual(screen.toasts, []);
});
