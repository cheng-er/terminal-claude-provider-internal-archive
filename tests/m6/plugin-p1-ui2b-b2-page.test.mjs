import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const product = new URL('../../stage/terminal-chat/', import.meta.url);

function load(file, dependencies) {
  const code = ts.transpileModule(readFileSync(new URL(file, product), 'utf8'), {compilerOptions:{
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
const contracts = Object.fromEntries(['cleanup', 'versions'].map(name =>
  ['../shared/' + name + '-contract', load('shared/' + name + '-contract.ts', sharedDeps)]));
const themeTokens = load('client/theme-tokens.ts', {});
const adminIcon = load('client/admin-icon.ts', {});
const flat = node => node == null || typeof node === 'boolean' ? [] : Array.isArray(node) ? node.flatMap(flat)
  : typeof node === 'object' ? [node, ...flat(node.children)] : [node];
const words = node => flat(node).filter(value => typeof value === 'string' || typeof value === 'number').join('');
const theme = {colors:{foreground:'#111111', foregroundMuted:'#71717a', border:'#cccccc', surface0:'#fafafa', surface1:'#ffffff', surface2:'#eeeeee', accent:'#20744a', accentForeground:'#ffffff'}};

function cleanupScreen({previews, apply, copyText = async () => {}, withModal = true}) {
  const slots = [], queued = [], ran = new Map(), calls = [], toasts = [], went = [];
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
  const toast = {show:(text, options) => toasts.push([text, options?.variant])};
  const handlers = {
    'cleanup.preview':async input => {
      calls.push(['preview', input]);
      const next = previews.length > 1 ? previews.shift() : previews[0];
      return typeof next === 'function' ? next() : next;
    },
    'cleanup.apply':async input => {calls.push(['apply', input]); return apply;},
  };
  const common = {react, 'react/jsx-runtime':{jsx, jsxs:jsx, Fragment:'Fragment'},
    'react-native':{ActivityIndicator:'ActivityIndicator', Pressable:'Pressable', ScrollView:'ScrollView', Text:'Text', View:'View'},
    '@getpaseo/plugin/client':{useRpc:definition => handlers[definition.name]},
    '@getpaseo/plugin/client/ui':{Modal:withModal ? Modal : undefined, copyText:async value => {calls.push(['copy', value]); return copyText(value);}, useToast:() => toast},
    './admin-icon':adminIcon, './theme-tokens':themeTokens, ...contracts};
  common['./experience-client'] = load('client/experience-client.ts', {...common, ...sharedDeps});
  const {CleanupScreen} = load('client/maintenance-screens.tsx', {...common, './ui-kit':load('client/ui-kit.tsx', common)});
  const props = {theme, layout:{compact:false}, go:id => went.push(id)};
  function render() {
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0;
      const tree = CleanupScreen(props);
      const effects = queued.splice(0);
      if (effects.length) {effects.forEach(effect => effect()); continue;}
      const nodes = flat(tree);
      const pressables = nodes.filter(node => node?.type === 'Pressable');
      const label = node => node.accessibilityLabel ?? words(node.children);
      const texts = nodes.filter(node => node?.type === 'Text').map(node => words(node.children));
      return {nodes, texts, text:texts.join('\n'), modal:nodes.find(node => node?.type === 'Modal'),
        button:name => pressables.find(node => label(node) === name), buttons:name => pressables.filter(node => label(node) === name),
        starting:prefix => pressables.find(node => label(node).startsWith(prefix)),
        checkboxes:nodes.filter(node => node?.accessibilityRole === 'checkbox')};
    }
    throw Error('effects did not settle');
  }
  async function settle() {
    for (let round = 0; round < 6; round++) {await new Promise(resolve => setImmediate(resolve)); render();}
    return render();
  }
  function unmount() {for (const effect of ran.values()) effect.dispose?.(); ran.clear();}
  function remount() {unmount(); slots.length = 0; queued.length = 0;}
  return {render, settle, calls, toasts, went, unmount, remount};
}

const now = new Date(2026, 10, 25, 12, 0).getTime();
const item = (key, operation, relativePath) => ({key, observedAt:now, actions:[{action:'end-run', operation, relativePath}]});
const group = (kind, items) => ({kind, count:items.length, dates:[now], items});
const initial = {reviewHash:'a'.repeat(64), cleanableCount:3, serviceRunning:false, checkedAt:now,
  groups:[group('run-not-ended', [item('a', 'update', 'runs/a.json'), item('b', 'delete', 'runs/b.json')]), group('mcp-notice-residue', [item('c', 'update', 'runs/c.json')])],
  blocked:[{key:'private', reason:'SESSION_RUNNING', sessionTitle:'测试会话', canOpenSessions:true, count:1}],
  history:[{id:'old', completedAt:now, cleanedCount:2, backupPath:'C:/backup', status:'partial'}]};
const diag = {code:'PROBE_FAILED', message:'Probe failed'};

function screen(t, options) {
  const h = cleanupScreen(options);
  t.after(h.unmount);
  return h;
}
async function open(t, {data = initial, result = {ok:true, cleanedCount:3, skipped:[]}, refreshed = data, copyText} = {}) {
  const h = screen(t, {previews:[data, refreshed], apply:result, copyText});
  return {h, view:await h.settle()};
}
async function confirm(h, view) {
  view.starting('清理选中的 ').onPress();
  view = h.render();
  assert.match(view.modal.title, /^本次清理 \d+ 项？$/);
  assert.equal(view.modal.open, true);
  assert.equal(view.modal.children.type, 'ModalContent');
  view.button('清理').onPress();
  return h.settle();
}

test('按组选择、详情、宿主弹窗确认，清理传入当前预览的哈希和键', async t => {
  t.mock.timers.enable({apis:['Date'], now});
  const {h, view: first} = await open(t);
  let view = first;
  assert.ok(view.button('清理选中的 3 项'));
  assert.ok(view.texts.includes('发现 3 项可清理的旧记录'));
  assert.ok(view.texts.includes('2 项 · 今天 12:00 · 会更新记录、会删除记录'));
  assert.deepEqual(view.checkboxes.map(node => [node.accessibilityLabel, node.accessibilityState.checked]),
    [['全选', true], ['已结束的旧会话记录', true], ['旧会话提示', true]]);
  view.checkboxes[2].onPress();
  view = h.render();
  assert.ok(view.button('清理选中的 2 项'));
  assert.equal(view.checkboxes[0].accessibilityState.checked, false);
  assert.ok(view.texts.includes('已选 2 项'));
  view.buttons('查看本次变化')[1].onPress();
  view = h.render();
  assert.doesNotMatch(view.text, /runs\/[ab]\.json/);
  view.buttons('查看技术详情')[0].onPress();
  view = h.render();
  assert.match(view.text, /update · end-run · runs\/a\.json/);
  assert.match(view.text, /delete · end-run · runs\/b\.json/);
  assert.doesNotMatch(view.text, /runs\/c\.json/);
  view.button('清理选中的 2 项').onPress();
  view = h.render();
  assert.ok(view.texts.includes('计划更新 1 处，删除 1 处。清理前会保存受影响的记录，供恢复前核对。'));
  assert.deepEqual(h.calls, [['preview', {}]]);
  view.button('取消').onPress();
  assert.equal(h.render().modal, undefined);
  await confirm(h, h.render());
  assert.deepEqual(h.calls.slice(1), [['apply', {reviewHash:initial.reviewHash, selectedKeys:['a', 'b']}], ['preview', {refresh:true}]]);
});

test('M1 无落盘的备份失败和各类部分完成分别显示准确结果并刷新', async t => {
  const partial = {cleanedKeys:['a'], remainingKeys:['b', 'c']};
  for (const [result, message] of [
    [{ok:false, code:'BACKUP_FAILED'}, '这次未清理。请先检查备份位置是否可用。'],
    [{ok:false, code:'LOCK_BUSY', cleanedKeys:['a'], remainingKeys:['b', 'c']}, '已清理 1 项。剩 2 项未完成。'],
    ...['APPLY_FAILED', 'BACKUP_FAILED', 'STATE_DRIFT'].map(code => [
      {ok:false, code, ...partial}, '已清理 1 项。剩 2 项未完成。',
    ]),
  ]) {
    const h = screen(t, {previews:[initial], apply:result});
    const view = await confirm(h, await h.settle());
    assert.ok(view.texts.includes(message), message);
    assert.deepEqual(h.calls.at(-1), ['preview', {refresh:true}]);
  }
});

test('预览变更后用新分组项目，阻塞提示可回状态屏，记录可复制并有提示', async t => {
  const refreshed = {...initial, cleanableCount:1, groups:[group('run-not-ended', [item('new', 'delete', 'runs/new.json')])]};
  const {h, view: first} = await open(t, {refreshed});
  let view = first;
  assert.ok(view.texts.includes('另有 1 条暂时不能清理'));
  assert.ok(!view.texts.includes('「测试会话」正在使用这项记录，暂时不能清理。请在 Paseo 结束对应会话后重新检查。'));
  view.starting('另有 ').onPress();
  view = h.render();
  assert.ok(view.texts.includes('「测试会话」正在使用这项记录，暂时不能清理。请在 Paseo 结束对应会话后重新检查。'));
  assert.equal(view.button('状态与会话'), undefined);
  assert.deepEqual(h.went, []);
  view.button('复制本机位置').onPress();
  await h.settle();
  assert.deepEqual(h.calls.filter(call => call[0] === 'copy'), [['copy', 'C:/backup']]);
  assert.deepEqual(h.toasts, [['已复制备份位置', 'success']]);
  view = h.render();
  view.button('查看本次变化').onPress();
  view = await h.settle();
  assert.deepEqual(h.calls.filter(call => call[0] === 'preview'), [['preview', {}], ['preview', {refresh:true}]]);
  assert.match(view.text, /会删除记录/);
  view.buttons('查看技术详情')[0].onPress();
  view = h.render();
  assert.match(view.text, /runs\/new\.json/);
  await confirm(h, view);
  assert.deepEqual(h.calls.find(call => call[0] === 'apply')[1].selectedKeys, ['new']);
});

test('读取失败不提供清理，空态显示无记录', async t => {
  const missing = await open(t, {data:diag});
  assert.ok(missing.view.texts.includes('暂时读不到要清理的记录'));
  assert.equal(missing.view.starting('清理选中的 '), undefined);
  const empty = await screen(t, {previews:[{...initial, cleanableCount:0, groups:[], blocked:[], history:[]}], apply:null}).settle();
  assert.ok(empty.texts.includes('本次没发现可清理的旧记录'));
  assert.ok(empty.texts.includes('还没有读到清理记录'));
  assert.equal(empty.starting('清理选中的 '), undefined);
});

test('每类失败均显示固定文案并重新预览，不暴露错误代码或详情', async t => {
  const messages = [
    ['SELECTION_INVALID', '有几项记录需要一起清理。请重新检查，再确认选中的记录。'],
    ...['STALE_PREVIEW', 'STATE_DRIFT', 'SERVICE_STATE_CHANGED'].map(code => [code, '记录已有变化，请重新检查并确认这次要清理的内容。']),
    ['RUN_PROCESS_ALIVE', '有会话还没完全退出。请确认它已结束，再重新检查。'],
    ['LOCK_BUSY', '另一项操作正在使用这些记录，请稍后重新检查。'],
    ['APPLY_FAILED', '清理结果尚未确认。请先核对清理记录和最新检查结果，再决定是否重试。'],
    ...['TYPE', 'PROBE_FAILED', 'unknown'].map(code => [code, '清理结果尚未确认。请先核对清理记录和最新检查结果，再决定是否重试。']),
  ];
  for (const [code, message] of messages) {
    const result = ['TYPE', 'PROBE_FAILED', 'unknown'].includes(code) ? {code, message:'secret error'} : {ok:false, code};
    const h = screen(t, {previews:[initial], apply:result});
    const view = await confirm(h, await h.settle());
    assert.ok(view.texts.includes(message), code);
    assert.ok(!view.text.includes(code), code);
    assert.ok(!view.text.includes('secret error'));
    assert.deepEqual(h.calls.at(-1), ['preview', {refresh:true}]);
  }
});

test('取消、空选和请求期间均不会重复提交', async t => {
  let resolve;
  const h = screen(t, {previews:[initial], apply:new Promise(done => {resolve = done;})});
  let view = await h.settle();
  view.button('清理选中的 3 项').onPress();
  h.render().button('取消').onPress();
  assert.deepEqual(h.calls.filter(call => call[0] === 'apply'), []);
  view = h.render();
  view.checkboxes[0].onPress();
  view = h.render();
  assert.equal(view.button('清理选中的 0 项').disabled, true);
  assert.ok(view.checkboxes.every(node => node.accessibilityState.checked === false));
  view.checkboxes[1].onPress();
  view = h.render();
  view.button('清理选中的 2 项').onPress();
  const press = h.render().button('清理');
  press.onPress();
  press.onPress();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  view = h.render();
  assert.equal(view.modal, undefined);
  assert.equal(view.button('清理选中的 2 项').disabled, true);
  assert.equal(view.button('清理选中的 2 项').accessibilityState.busy, true);
  resolve({ok:true, cleanedCount:2, skipped:[]});
  view = await h.settle();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  assert.deepEqual(h.calls.at(-1), ['preview', {refresh:true}]);
  assert.equal(view.button('清理选中的 2 项').disabled, false);
});

test('跳过项、全部阻塞原因和清理记录不显示内部字段', async t => {
  const blocked = [
    {reason:'SESSION_RUNNING', sessionTitle:null, canOpenSessions:true, count:1},
    {reason:'SESSION_RUNNING', sessionTitle:'已停服', canOpenSessions:false, count:1},
    {reason:'PROCESS_ALIVE_OR_UNCONFIRMED', sessionTitle:null, canOpenSessions:false, count:1},
    {reason:'SESSION_START_FAILED', sessionTitle:null, canOpenSessions:true, count:1},
    {reason:'DELIVERY_UNCONFIRMED', sessionTitle:null, canOpenSessions:false, count:1},
    {reason:'SERVICE_RUNNING_GLOBAL_LEDGER', sessionTitle:null, canOpenSessions:false, count:1},
    {reason:'LEGACY_TAKEOVER_PENDING', sessionTitle:null, canOpenSessions:false, count:1},
    {reason:'NEEDS_MANUAL_REVIEW', sessionTitle:null, canOpenSessions:false, count:3},
  ].map((row, index) => ({...row, key:'secret-key-' + index}));
  const data = {...initial, blocked, history:[...initial.history, {id:'new', completedAt:now + 60000, cleanedCount:1, backupPath:'D:/backup', status:'done'}]};
  const {h, view: first} = await open(t, {data, result:{ok:true, cleanedCount:1, skipped:blocked}, copyText:async () => {throw Error('denied');}});
  let view = first;
  assert.ok(view.texts.includes('另有 10 条暂时不能清理'));
  view.starting('另有 ').onPress();
  view = h.render();
  for (const phrase of ['有一个会话正在使用这项记录，暂时不能清理。请在 Paseo 结束对应会话后重新检查。',
    '「已停服」正在使用这项记录，暂时不能清理。请在 Paseo 结束对应会话后重新检查。',
    '还不能确认旧终端已退出。请在工作区核对，再重新检查。',
    '有一个会话上次没能启动，请先收起失败会话，再重新检查。', '有消息还没确认送到，请回原会话核对，再重新检查。',
    '后台服务还在用这项记录。等后台停止后再检查。', '旧终端还在切换，请等切换完成后重新检查。', '有 3 项旧记录需要人工核对，请复制诊断摘要。']) {
    assert.ok(view.texts.includes(phrase), phrase);
  }
  assert.equal(view.buttons('状态与会话').length, 1);
  view.button('状态与会话').onPress();
  assert.deepEqual(h.went, ['terminal-claude-status']);
  assert.ok(view.button('复制诊断摘要'));
  assert.ok(view.texts.indexOf('清理 1 项') < view.texts.indexOf('清理 2 项'));
  assert.ok(view.texts.includes('部分完成'));
  view.buttons('复制本机位置')[0].onPress();
  view = await h.settle();
  assert.ok(view.nodes.some(node => node?.type === 'Text' && node.selectable && node.children === 'D:/backup'));
  assert.deepEqual(h.toasts, [['请选中并复制备份位置', 'warning']]);
  view = await confirm(h, view);
  assert.ok(view.texts.includes('已清理 1 项。这次跳过了 10 项。'));
  for (const secret of ['secret-key', 'a'.repeat(64), 'end-run', 'C:/backup', 'denied']) assert.equal(view.text.includes(secret), false, secret);
});

test('读取中及诊断错误禁止提交并允许重新检查', async t => {
  let resolve;
  const loading = screen(t, {previews:[() => new Promise(done => {resolve = done;})], apply:null});
  let view = loading.render();
  assert.ok(view.texts.includes('正在检查旧记录…'));
  assert.equal(view.starting('清理选中的 '), undefined);
  resolve(initial);
  const error = screen(t, {previews:[diag, initial], apply:null});
  view = await error.settle();
  view.button('重新检查').onPress();
  view = await error.settle();
  assert.deepEqual(error.calls, [['preview', {}], ['preview', {refresh:true}]]);
  assert.ok(view.button('清理选中的 3 项'));
});

test('复制成功给出宿主提示，预览失败仍保留清理结果与重新检查入口', async t => {
  const {h, view} = await open(t);
  view.button('复制本机位置').onPress();
  const after = await h.settle();
  assert.deepEqual(h.toasts, [['已复制备份位置', 'success']]);
  assert.ok(!after.nodes.some(node => node?.selectable));
  const failing = screen(t, {previews:[initial, diag], apply:{ok:false, code:'BACKUP_FAILED'}});
  const result = await confirm(failing, await failing.settle());
  assert.ok(result.texts.includes('这次未清理。请先检查备份位置是否可用。'));
  assert.ok(result.texts.includes('暂时读不到要清理的记录'));
  assert.ok(result.button('重新检查'));
});

test('复制失败只展开对应那条记录的完整位置，可手动选中', async t => {
  const data = {...initial, history:[...initial.history, {id:'new', completedAt:now + 60000, cleanedCount:1, backupPath:'D:/backup', status:'done'}]};
  const {h, view} = await open(t, {data, copyText:async value => {if (value === 'C:/backup') throw Error('denied');}});
  view.buttons('复制本机位置')[1].onPress();
  const after = await h.settle();
  assert.deepEqual(after.nodes.filter(node => node?.selectable).map(node => node.children), ['C:/backup']);
  assert.deepEqual(h.toasts, [['请选中并复制备份位置', 'warning']]);
});

test('清理确认用宿主弹窗，勾选框是原生组件而不是字符', () => {
  const source = readFileSync(new URL('client/maintenance-screens.tsx', product), 'utf8');
  const kit = readFileSync(new URL('client/ui-kit.tsx', product), 'utf8');
  assert.match(source, /<ConfirmDialog tokens=\{tokens\} title=\{`本次清理 \$\{confirm\.selectedKeys\.length\} 项？`\} onClose=/);
  assert.match(kit, /import \{Icon, Modal, SettingsCard, SettingsSection\} from "@getpaseo\/plugin\/client\/ui"/);
  assert.match(kit, /<Modal title=\{title\} open onOpenChange=/);
  assert.match(kit, /<Modal\.Content>/);
  assert.doesNotMatch(source + kit, /[\u2610\u2611\u2612\u2713\u2714]/);
  assert.match(kit, /accessibilityRole="checkbox"[^>]*accessibilityState=\{\{checked, disabled\}\}/);
  assert.match(kit, /<Glyph name="Check"/);
});

const cleaned = {...initial, cleanableCount:0, groups:[], blocked:[]};
const done = '已清理 3 项。';

test('清理进行中离开再回来，按钮仍为忙碌且不会重复提交，完成后在新页面显示结果并刷新列表', async t => {
  let resolve;
  const h = screen(t, {previews:[initial, initial, cleaned], apply:new Promise(finish => {resolve = finish;})});
  await h.settle();
  h.render().button('清理选中的 3 项').onPress();
  h.render().button('清理').onPress();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  h.remount();
  let view = await h.settle();
  assert.equal(view.button('清理选中的 3 项').disabled, true);
  view.button('清理选中的 3 项').onPress();
  h.render().button('清理').onPress();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  resolve({ok:true, cleanedCount:3, skipped:[]});
  view = await h.settle();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  assert.deepEqual(h.calls.filter(call => call[0] === 'preview').at(-1), ['preview', {refresh:true}]);
  assert.ok(view.texts.includes(done), view.text);
  assert.ok(view.texts.includes('本次没发现可清理的旧记录'), view.text);
  assert.equal(view.starting('清理选中的 '), undefined);
});

test('清理在离开期间完成，回到清理屏时显示一次结果和最新列表，再次进入不重复显示', async t => {
  let resolve;
  const h = screen(t, {previews:[initial, cleaned], apply:new Promise(finish => {resolve = finish;})});
  await h.settle();
  h.render().button('清理选中的 3 项').onPress();
  h.render().button('清理').onPress();
  h.unmount();
  resolve({ok:true, cleanedCount:3, skipped:[]});
  for (let round = 0; round < 6; round++) await new Promise(next => setImmediate(next));
  assert.deepEqual(h.calls.map(call => call[0]), ['preview', 'apply', 'preview']);
  assert.deepEqual(h.calls.at(-1), ['preview', {refresh:true}]);
  h.remount();
  let view = await h.settle();
  assert.ok(view.texts.includes(done), view.text);
  assert.ok(view.texts.includes('本次没发现可清理的旧记录'), view.text);
  h.remount();
  view = await h.settle();
  assert.ok(!view.texts.includes(done), view.text);
  assert.ok(view.texts.includes('本次没发现可清理的旧记录'), view.text);
});

test('宿主没有弹窗组件时，确认框退回为页内确认区，仍可取消和确认', async t => {
  const h = screen(t, {previews:[initial], apply:{ok:true, cleanedCount:3, skipped:[]}, withModal:false});
  await h.settle();
  h.render().button('清理选中的 3 项').onPress();
  let view = h.render();
  assert.equal(view.modal, undefined);
  const inline = view.nodes.find(node => node?.accessibilityViewIsModal);
  assert.ok(inline);
  assert.ok(view.texts.includes('本次清理 3 项？'));
  view.button('取消').onPress();
  view = h.render();
  assert.equal(view.nodes.find(node => node?.accessibilityViewIsModal), undefined);
  view.button('清理选中的 3 项').onPress();
  h.render().button('清理').onPress();
  view = await h.settle();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
});
