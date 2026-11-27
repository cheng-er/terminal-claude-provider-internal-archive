import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const requireFromPlugin = createRequire(path.resolve('deploy/plugin-p1/package.json'));
const ts = requireFromPlugin('typescript');
const {z} = requireFromPlugin('zod');
function compile(file) {
  const source = fs.readFileSync(path.resolve('stage/terminal-chat', file), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX},
  }).outputText;
  return vm.runInThisContext('(function(exports,require){' + code + '\n})');
}
function load(compiled, deps) {
  const output = {};
  compiled(output, name => {
    assert.ok(name in deps, name);
    return deps[name];
  });
  return output;
}
const adminCode = compile('client/admin-screen.tsx');
const cleanupCode = compile('client/cleanup-tab.tsx');
const contract = load(compile('shared/cleanup-contract.ts'), {
  zod: {z},
  '@getpaseo/plugin': {defineRpc: rpc => rpc},
});
const overview = {
  status: 'ok', reasons: [], sessions: {running: 2}, paseo: {version: '0.17.4', tested: true},
  claude: {version: '2.0', usable: true}, plugin: {installedAt: null, commit: null},
  service: {running: false, since: null}, checkedAt: Date.now(),
};
function preview(size, hash = 'a') {
  const items = Array.from({length: size}, (_, index) => ({
    key: hash + (index + 1).toString(16).padStart(63, '0'),
    observedAt: null,
    actions: [{action: 'end-run', operation: 'update', relativePath: 'runs/' + index + '.json'}],
  }));
  return contract.cleanupPreviewDataSchema.parse({
    reviewHash: hash.repeat(64), cleanableCount: size, serviceRunning: false, checkedAt: 0,
    groups: size ? [{kind: 'run-not-ended', count: size, dates: [], items}] : [], blocked: [], history: [],
  });
}
function frame() {
  return {slots: [], cursor: 0, effects: new Map(), queued: []};
}
function harness(t, {previews, applyReply = {ok:false,code:'APPLY_FAILED'}}) {
  const calls = [];
  const root = frame();
  let cleanup = null;
  let current = root;
  let sawCleanup;
  const react = {
    useState(initial) {
      const store = current.slots;
      const at = current.cursor++;
      if (!(at in store)) store[at] = typeof initial === 'function' ? initial() : initial;
      return [store[at], input => { store[at] = typeof input === 'function' ? input(store[at]) : input; }];
    },
    useRef(initial) {
      return current.slots[current.cursor++] ??= {current: initial};
    },
    useCallback(fn, deps) {
      const at = current.cursor++;
      const last = current.slots[at];
      if (!last || deps.some((item, index) => item !== last.deps[index])) current.slots[at] = {fn, deps};
      return current.slots[at].fn;
    },
    useEffect(fn, deps) {
      const at = current.cursor++;
      const previous = current.effects.get(at);
      if (!previous || deps.some((item, index) => item !== previous.deps[index])) {
        const target = current;
        current.queued.push(() => {
          previous?.dispose?.();
          target.effects.set(at, {deps, dispose: fn()});
        });
      }
    },
  };
  const native = Object.fromEntries(['Image','Pressable','ScrollView','View','Text','Modal'].map(name => [name,name]));
  const handlers = {
    overview: async input => { calls.push(['overview', input]); return overview; },
    'cleanup.preview': async input => { calls.push(['preview', input]); return previews.shift() ?? preview(0); },
    'cleanup.apply': async input => {
      calls.push(['apply', input]);
      const checked = contract.cleanupApplyInputSchema.safeParse(input);
      return checked.success ? applyReply : {code:'TYPE',message:'Invalid input'};
    },
  };
  const jsx = (type, props) => {
    if (type === Cleanup) {
      sawCleanup = true;
      cleanup ??= frame();
      current = cleanup;
      current.cursor = 0;
      try { return type(props); }
      finally { current = root; }
    }
    return typeof type === 'function' ? type(props) : {type, ...props};
  };
  const common = {
    react, 'react/jsx-runtime': {jsx, jsxs:jsx, Fragment:'Fragment'}, 'react-native': native,
    '@getpaseo/plugin/client': {Modal:{}, useRpc: rpc => handlers[rpc.name]},
    '@getpaseo/plugin/client/ui': {Modal:{}},
    '../shared/cleanup-contract': contract,
    '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}},runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}},
  };
  const Cleanup = load(cleanupCode, common).default;
  const Screen = load(adminCode, {
    ...common, './cleanup-tab': {default: Cleanup}, '../shared/admin-contract': {overviewRpc:{name:'overview'}},
    './sessions-tab':{}, './settings-screen':{}, './versions-tab':{}, './admin-icon':{},
  }).default;
  const flat = node => Array.isArray(node) ? node.flatMap(flat) :
    node && typeof node === 'object' ? [node, ...(node.type === 'Modal' && !node.visible ? [] : flat(node.children))] : [node];
  const label = children => flat(children).filter(value => ['string','number'].includes(typeof value)).join('');
  function render() {
    for (let pass = 0; pass < 5; pass++) {
      root.cursor = 0;
      sawCleanup = false;
      const nodes = flat(Screen({theme:{colors:{}},layout:{compact:false}}));
      if (!sawCleanup) cleanup = null;
      const effects = [...root.queued.splice(0), ...(cleanup?.queued.splice(0) ?? [])];
      if (effects.length) { effects.forEach(effect => effect()); continue; }
      return {
        text: label(nodes),
        button(name) {
          return nodes.find(node => node?.accessibilityRole === 'button' && label(node.children) === name);
        },
        tab(name) {
          return nodes.find(node => node?.accessibilityRole === 'tab' && label(node.children).trim().startsWith(name));
        },
      };
    }
    throw new Error('Effects did not settle');
  }
  t.after(() => { for (const effect of root.effects.values()) effect.dispose?.(); });
  return {render, calls};
}
const tick = () => new Promise(resolve => setImmediate(resolve));
async function open(h) {
  h.render();
  await tick();
  h.render().tab('清理').onPress();
  return h.render();
}
function apply(h, page, count) {
  page.button('清理选中的 ' + count + ' 项').onPress();
  h.render().button('清理').onPress();
}
const diag = {code:'PROBE_FAILED',message:'Probe failed'};
for (const state of ['预览不可用', '清理结果']) {
  test(state + '的「重新检查」并行发起两个 RPC', async t => {
    const h = harness(t, {previews: state === '预览不可用' ? [diag, preview(2)] : [preview(2), preview(2), preview(2)]});
    let page = await open(h);
    if (state === '清理结果') { apply(h, page, 2); await tick(); page = h.render(); }
    const start = h.calls.length;
    page.button('重新检查').onPress();
    assert.deepEqual(h.calls.slice(start), [['overview',{}],['preview',{refresh:true}]]);
  });
}
test('apply 在途时切走再切回仍禁止第二次提交', async t => {
  let finish;
  const applyReply = new Promise(resolve => { finish = resolve; });
  const h = harness(t, {previews:[preview(2),preview(0),preview(0)], applyReply});
  apply(h, await open(h), 2);
  h.render().tab('概览').onPress();
  h.render().tab('清理').onPress();
  const page = h.render();
  const button = page.button('清理选中的 2 项');
  if (button && !button.disabled) apply(h, page, 2);
  finish({ok:false, code:'LOCK_BUSY'});
  await tick();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
});
test('刷新后从同一份预览取新哈希、新键和新按钮数字', async t => {
  const h = harness(t, {previews:[preview(3),preview(1,'b')]});
  const page = await open(h);
  page.button('先看会改哪些').onPress();
  await tick();
  const current = h.render();
  assert.match(current.text, /会修改 runs\/0.json/);
  apply(h, current, 1);
  const input = h.calls.find(call => call[0] === 'apply')[1];
  assert.deepEqual(input, {reviewHash:'b'.repeat(64), selectedKeys:['b' + '1'.padStart(63,'0')]});
  await tick();
});
test('预览允许一个分组有 501 项，确认生成的请求必须符合 apply 契约', async t => {
  const h = harness(t, {previews:[preview(501)]});
  const page = await open(h);
  apply(h, page, 501);
  const input = h.calls.find(call => call[0] === 'apply')[1];
  const checked = contract.cleanupApplyInputSchema.safeParse(input);
  await tick();
  assert.equal(checked.success, true, JSON.stringify(checked.error?.issues));
});

test('500 项边界对照，确认请求通过 apply 契约', async t => {
  const h = harness(t, {previews:[preview(500)]});
  const page = await open(h);
  apply(h, page, 500);
  const input = h.calls.find(call => call[0] === 'apply')[1];
  await tick();
  assert.equal(contract.cleanupApplyInputSchema.safeParse(input).success, true);
});
test('R2 在途切页保持禁用，成功结果在重挂载后仍显示', async t => {
  let finish;
  const reply = new Promise(resolve => {finish = resolve;});
  const h = harness(t, {previews:[preview(2),preview(0)], applyReply:reply});
  apply(h, await open(h), 2);
  h.render().tab('概览').onPress();
  h.render().tab('清理').onPress();
  let page = h.render();
  assert.equal(page.button('清理选中的 2 项').disabled, true);
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  finish({ok:true,cleanedCount:2,skipped:[]});
  await tick();
  page = h.render();
  assert.match(page.text, /已清理 2 项，备份在下面的清理记录里。/);
});

test('R3 多组按顺序截到 500，单组 501 与 500 边界确认提示正确', async t => {
  const first = preview(300, 'a').groups[0];
  const second = {...preview(300, 'b').groups[0],kind:'mcp-notice-residue'};
  const twoGroups = {...preview(0),cleanableCount:600,groups:[first,second]};
  for (const [input, count, expected] of [
    [preview(501),501,preview(501).groups[0].items.slice(0,500).map(item => item.key)],
    [twoGroups,600,[...first.items.map(item => item.key),...second.items.slice(0,200).map(item => item.key)]],
    [preview(500),500,preview(500).groups[0].items.map(item => item.key)],
  ]) {
    const h = harness(t, {previews:[input,preview(0)]});
    const page = await open(h);
    page.button('清理选中的 ' + count + ' 项').onPress();
    const confirm = h.render();
    const notice = '一次最多清理 500 项，这次先清前 500 项，剩下的清完后再点一次。';
    assert.equal(confirm.text.includes(notice),count > 500);
    confirm.button('清理').onPress();
    const sent = h.calls.find(call => call[0] === 'apply')[1];
    assert.deepEqual(sent.selectedKeys,expected);
    assert.equal(contract.cleanupApplyInputSchema.safeParse(sent).success,true);
    await tick();
    assert.deepEqual(h.calls.at(-1),['preview',{refresh:true}]);
  }
});

test('R4 概览去清理链接使用渲染稿绿色', async t => {
  const h = harness(t, {previews:[preview(2)]});
  h.render(); await tick();
  const link = h.render().button('去清理 →');
  assert.equal(link.children.style.color,'#20744A');
});

test('R2 返回失败或抛错后解除在途状态并保留提示', async t => {
  for (const reject of [false, true]) {
    let finish, fail;
    const reply = new Promise((resolve, rejectPromise) => {finish = resolve; fail = rejectPromise;});
    const h = harness(t, {previews:[preview(2),preview(2)], applyReply:reply});
    apply(h, await open(h), 2);
    h.render().tab('概览').onPress();
    h.render().tab('清理').onPress();
    assert.equal(h.render().button('清理选中的 2 项').disabled,true);
    if (reject) fail(new Error('private failure')); else finish({ok:false,code:'APPLY_FAILED'});
    await tick();
    const page=h.render();
    assert.equal(page.button('清理选中的 2 项').disabled,false);
    assert.match(page.text,/清理没能完成，请点「重新检查」看看现在的情况。/);
    assert.doesNotMatch(page.text,/private failure/);
    assert.deepEqual(h.calls.at(-1),['preview',{refresh:true}]);
  }
});

test('R3 首批 500 后刷新并可用新预览清理剩余一项', async t => {
  const remainder = preview(1,'b');
  const h = harness(t, {previews:[preview(501),remainder,preview(0)], applyReply:{ok:true,cleanedCount:1,skipped:[]}});
  apply(h, await open(h), 501);
  await tick();
  let page = h.render();
  assert.ok(page.button('清理选中的 1 项'));
  apply(h, page, 1);
  await tick();
  const calls = h.calls.filter(call => call[0] === 'apply');
  assert.equal(calls.length,2);
  assert.equal(calls[0][1].selectedKeys.length,500);
  assert.deepEqual(calls[1][1],{reviewHash:'b'.repeat(64),selectedKeys:[remainder.groups[0].items[0].key]});
});
