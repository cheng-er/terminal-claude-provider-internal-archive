import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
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
const data = {status:'ok', reasons:[], sessions:{running:2}, paseo:{version:'0.17.4', tested:true}, claude:{version:'2.0.0', usable:true},
  plugin:{installedAt:null, commit:null}, service:{running:false, since:null}, checkedAt:now};
const preview = count => ({reviewHash:'a'.repeat(64), cleanableCount:count, serviceRunning:false, checkedAt:now, groups:[], blocked:[], history:[]});
const deferred = () => {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};};

function shell(t) {
  const pending = {overview:[], 'cleanup.preview':[]};
  const went = [];
  const later = name => () => {const request = deferred(); pending[name].push(request); return request.promise;};
  const screen = statusScreen({
    overview:later('overview'), 'cleanup.preview':later('cleanup.preview'),
    'sessions.list':async () => ({items:[], checkedAt:now}),
  }, {theme, layout:{compact:false}, go:id => went.push(id)});
  t.after(screen.unmount);
  const cleanable = view => view.texts[view.texts.indexOf('待清理') + 1];
  return {...screen, pending, went, cleanable, requested:name => screen.calls.filter(call => call[0] === name)};
}

test('概览和会话一起发起，概览先显示不等清理预览，预览到了再更新待清理一行', async t => {
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  const h = shell(t);
  h.render();
  assert.deepEqual(h.calls.map(call => call[0]).sort(), ['overview', 'sessions.list']);
  assert.ok(h.render().texts.includes('正在检查…'));
  h.pending.overview[0].resolve(data);
  let view = await h.settle();
  assert.ok(view.texts.includes('后台服务已停止'));
  assert.ok(view.texts.includes('没有运行'));
  assert.equal(h.cleanable(view), '—');
  assert.equal(view.button('去清理'), undefined);
  assert.deepEqual(h.requested('cleanup.preview'), [['cleanup.preview', {}]]);
  h.pending['cleanup.preview'][0].resolve(preview(3));
  view = await h.settle();
  assert.equal(h.cleanable(view), '3 项');
  view.button('去清理').onPress();
  assert.deepEqual(h.went, ['terminal-claude-cleanup']);
  view.button('重新检查').onPress();
  assert.equal(h.requested('overview').length, 2);
  assert.equal(h.requested('sessions.list').length, 2);
  h.pending.overview[1].resolve(data);
  await h.settle();
  assert.equal(h.requested('cleanup.preview').length, 2);
  h.pending['cleanup.preview'][1].resolve(preview(0));
  view = await h.settle();
  assert.equal(h.cleanable(view), '没有');
  assert.equal(view.button('去清理'), undefined);
});

test('预览诊断失败时待清理一行不显示旧数字也不泄露诊断，重新检查可恢复', async t => {
  t.mock.timers.enable({apis:['Date', 'setInterval'], now});
  const h = shell(t);
  h.render();
  h.pending.overview[0].resolve(data);
  await h.settle();
  h.pending['cleanup.preview'][0].resolve(preview(3));
  let view = await h.settle();
  assert.equal(h.cleanable(view), '3 项');
  view.button('重新检查').onPress();
  h.pending.overview[1].resolve(data);
  await h.settle();
  h.pending['cleanup.preview'][1].resolve({code:'PROBE_FAILED', message:'secret'});
  view = await h.settle();
  assert.equal(h.cleanable(view), '—');
  assert.equal(view.button('去清理'), undefined);
  assert.doesNotMatch(view.text, /secret|PROBE_FAILED|3 项/);
  view.button('重新检查').onPress();
  h.pending.overview[2].resolve(data);
  await h.settle();
  h.pending['cleanup.preview'][2].resolve(preview(2));
  view = await h.settle();
  assert.equal(h.cleanable(view), '2 项');
  assert.ok(view.button('去清理'));
});

test('清理屏自己读取预览，进入时不强制重扫，重新检查才带 refresh', async t => {
  const calls = [];
  const slots = [];
  let cursor = 0;
  const queued = [];
  const react = {
    useState(initial) {const at = cursor++; if (!(at in slots)) slots[at] = {value:typeof initial === 'function' ? initial() : initial}; const slot = slots[at]; slot.set ??= next => {slot.value = typeof next === 'function' ? next(slot.value) : next;}; return [slot.value, slot.set];},
    useRef(initial) {const at = cursor++; return slots[at] ??= {current:initial};},
    useCallback(fn, deps) {const at = cursor++; if (!slots[at] || deps.some((item, index) => item !== slots[at].deps[index])) slots[at] = {fn, deps}; return slots[at].fn;},
    useEffect(fn, deps) {const at = cursor++; if (!slots[at] || deps.some((item, index) => item !== slots[at].deps[index])) {slots[at] = {deps}; queued.push(fn);}},
  };
  const Modal = Object.assign(function Modal() {}, {Content:'ModalContent'});
  const jsx = (type, values) => typeof type === 'function' && type !== Modal ? type(values) : {type, ...values};
  const preview = async input => {calls.push(input); return {code:'PROBE_FAILED', message:'Probe failed'};};
  const unused = async () => ({});
  const common = {react, 'react/jsx-runtime':{jsx, jsxs:jsx, Fragment:'Fragment'},
    'react-native':{ActivityIndicator:'ActivityIndicator', Pressable:'Pressable', ScrollView:'ScrollView', Text:'Text', View:'View'},
    '@getpaseo/plugin/client':{useRpc:definition => definition.name === 'cleanup.preview' ? preview : unused},
    '@getpaseo/plugin/client/ui':{Modal, copyText:async () => {}},
    './admin-icon':adminIcon, './theme-tokens':themeTokens, ...contracts,
    '../shared/versions-contract':load('shared/versions-contract.ts', sharedDeps)};
  common['./experience-client'] = load('client/experience-client.ts', {...common, ...sharedDeps});
  const {CleanupScreen} = load('client/maintenance-screens.tsx', {...common, './ui-kit':load('client/ui-kit.tsx', common)});
  const render = () => {for (;;) {cursor = 0; const tree = CleanupScreen({theme, layout:{compact:false}}); const effects = queued.splice(0); if (!effects.length) return flat(tree); effects.forEach(effect => effect());}};
  render();
  await new Promise(resolve => setImmediate(resolve));
  const retry = render().find(node => node?.type === 'Pressable' && node.accessibilityLabel === '重新检查');
  retry.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [{}, {refresh:true}]);
});
