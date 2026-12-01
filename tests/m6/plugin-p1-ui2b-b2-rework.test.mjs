import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const requireFromPlugin = createRequire(path.resolve('deploy/plugin-p1/package.json'));
const ts = requireFromPlugin('typescript');
const {z} = requireFromPlugin('zod');
const stage = path.resolve('stage/terminal-chat');
function compile(file) {
  const source = fs.readFileSync(path.join(stage, file), 'utf8');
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
const sharedDeps = {zod: {z}, '@getpaseo/plugin': {defineRpc: rpc => rpc}};
const contract = load(compile('shared/cleanup-contract.ts'), sharedDeps);
const versions = load(compile('shared/versions-contract.ts'), sharedDeps);
const themeTokens = load(compile('client/theme-tokens.ts'), {});
const adminIcon = load(compile('client/admin-icon.ts'), {});
const experienceCode = compile('client/experience-client.ts');
const kitCode = compile('client/ui-kit.tsx');
const screensCode = compile('client/maintenance-screens.tsx');
const theme = {colors: {foreground: '#111111', foregroundMuted: '#71717a', border: '#cccccc', surface0: '#fafafa', surface1: '#ffffff', surface2: '#eeeeee', accent: '#20744a', accentForeground: '#ffffff'}};

function preview(size, hash = 'a', blocked = []) {
  const items = Array.from({length: size}, (_, index) => ({
    key: hash + (index + 1).toString(16).padStart(63, '0'),
    observedAt: null,
    actions: [{action: 'end-run', operation: 'update', relativePath: 'runs/' + index + '.json'}],
  }));
  return contract.cleanupPreviewDataSchema.parse({
    reviewHash: hash.repeat(64), cleanableCount: size, serviceRunning: false, checkedAt: 0,
    groups: size ? [{kind: 'run-not-ended', count: size, dates: [], items}] : [], blocked, history: [],
  });
}
function harness(t, {previews, applyReply = {ok: false, code: 'APPLY_FAILED'}}) {
  const calls = [], slots = [], queued = [], ran = new Map(), went = [];
  let cursor = 0;
  const changed = (left, right) => left.some((item, index) => !Object.is(item, right[index]));
  const react = {
    useState(initial) {
      const at = cursor++;
      if (!(at in slots)) slots[at] = {value: typeof initial === 'function' ? initial() : initial};
      const slot = slots[at];
      slot.set ??= input => { slot.value = typeof input === 'function' ? input(slot.value) : input; };
      return [slot.value, slot.set];
    },
    useRef(initial) {
      return slots[cursor++] ??= {current: initial};
    },
    useCallback(fn, deps) {
      const at = cursor++;
      if (!slots[at] || changed(slots[at].deps, deps)) slots[at] = {fn, deps};
      return slots[at].fn;
    },
    useEffect(fn, deps) {
      const at = cursor++;
      const previous = ran.get(at);
      if (!previous || changed(previous.deps, deps)) queued.push(() => { previous?.dispose?.(); ran.set(at, {deps, dispose: fn()}); });
    },
  };
  const Modal = Object.assign(function Modal() {}, {Content: 'ModalContent'});
  const handlers = {
    'cleanup.preview': async input => { calls.push(['preview', input]); return previews.shift() ?? preview(0); },
    'cleanup.apply': async input => {
      calls.push(['apply', input]);
      const checked = contract.cleanupApplyInputSchema.safeParse(input);
      return checked.success ? applyReply : {code: 'TYPE', message: 'Invalid input'};
    },
  };
  const jsx = (type, props) => typeof type === 'function' && type !== Modal ? type(props) : {type: type === Modal ? 'Modal' : type, ...props};
  const common = {
    react, 'react/jsx-runtime': {jsx, jsxs: jsx, Fragment: 'Fragment'},
    'react-native': Object.fromEntries(['ActivityIndicator', 'Pressable', 'ScrollView', 'View', 'Text'].map(name => [name, name])),
    '@getpaseo/plugin/client': {useRpc: rpc => handlers[rpc.name]},
    '@getpaseo/plugin/client/ui': {Modal, copyText: async () => {}, useToast: () => ({show() {}})},
    '../shared/cleanup-contract': contract, '../shared/versions-contract': versions,
    './admin-icon': adminIcon, './theme-tokens': themeTokens,
  };
  common['./experience-client'] = load(experienceCode, {...common, ...sharedDeps});
  const {CleanupScreen} = load(screensCode, {...common, './ui-kit': load(kitCode, common)});
  const flat = node => node == null || typeof node === 'boolean' ? [] : Array.isArray(node) ? node.flatMap(flat) :
    typeof node === 'object' ? [node, ...flat(node.children)] : [node];
  const label = children => flat(children).filter(value => ['string', 'number'].includes(typeof value)).join('');
  function render() {
    for (let pass = 0; pass < 20; pass++) {
      cursor = 0;
      const nodes = flat(CleanupScreen({theme, layout: {compact: false}, go: id => went.push(id)}));
      const effects = queued.splice(0);
      if (effects.length) { effects.forEach(effect => effect()); continue; }
      const text = nodes.filter(node => node?.type === 'Text').map(node => label(node.children)).join('\n');
      return {
        nodes, text,
        button(name) {
          return nodes.find(node => node?.accessibilityRole === 'button' && (node.accessibilityLabel ?? label(node.children)) === name);
        },
      };
    }
    throw new Error('Effects did not settle');
  }
  const unmount = () => { for (const effect of ran.values()) effect.dispose?.(); ran.clear(); };
  t.after(unmount);
  return {render, calls, went, remount() { unmount(); slots.length = 0; queued.length = 0; }};
}
const tick = async () => { for (let round = 0; round < 4; round++) await new Promise(resolve => setImmediate(resolve)); };
async function open(h) {
  h.render();
  await tick();
  return h.render();
}
function apply(h, page, count) {
  page.button('清理选中的 ' + count + ' 项').onPress();
  h.render().button('清理').onPress();
}
const diag = {code: 'PROBE_FAILED', message: 'Probe failed'};
for (const state of ['预览不可用', '清理结果']) {
  test(state + '时的「重新检查」只发一次强制刷新的预览，不会提交清理', async t => {
    const h = harness(t, {previews: state === '预览不可用' ? [diag, preview(2)] : [preview(2), preview(2), preview(2)]});
    let page = await open(h);
    if (state === '预览不可用') assert.match(page.text, /暂时读不到要清理的记录/);
    if (state === '清理结果') { apply(h, page, 2); await tick(); page = h.render(); assert.match(page.text, /清理结果尚未确认/); }
    const start = h.calls.length;
    page.button('重新检查').onPress();
    await tick();
    assert.deepEqual(h.calls.slice(start), [['preview', {refresh: true}]]);
    assert.ok(h.render().button('清理选中的 2 项'));
  });
}
test('apply 在途时清理按钮保持禁用，即使再次确认也只提交一次', async t => {
  let finish;
  const applyReply = new Promise(resolve => { finish = resolve; });
  const h = harness(t, {previews: [preview(2), preview(0)], applyReply});
  apply(h, await open(h), 2);
  const page = h.render();
  const button = page.button('清理选中的 2 项');
  assert.equal(button.disabled, true);
  if (button && !button.disabled) apply(h, page, 2);
  finish({ok: false, code: 'LOCK_BUSY'});
  await tick();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  assert.match(h.render().text, /另一项操作正在使用这些记录，请稍后重新检查。/);
});
test('刷新后从同一份预览取新哈希、新键和新按钮数字', async t => {
  const h = harness(t, {previews: [preview(3), preview(1, 'b')]});
  const page = await open(h);
  assert.ok(page.button('清理选中的 3 项'));
  page.button('查看本次变化').onPress();
  await tick();
  const current = h.render();
  assert.match(current.text, /会更新记录/);
  assert.doesNotMatch(current.text, /runs\/0.json/);
  assert.equal(current.button('清理选中的 3 项'), undefined);
  apply(h, current, 1);
  const input = h.calls.find(call => call[0] === 'apply')[1];
  assert.deepEqual(input, {reviewHash: 'b'.repeat(64), selectedKeys: ['b' + '1'.padStart(63, '0')]});
  await tick();
});
test('预览允许一个分组有 501 项，确认生成的请求必须符合 apply 契约', async t => {
  const h = harness(t, {previews: [preview(501)]});
  const page = await open(h);
  apply(h, page, 500);
  const input = h.calls.find(call => call[0] === 'apply')[1];
  const checked = contract.cleanupApplyInputSchema.safeParse(input);
  await tick();
  assert.equal(checked.success, true, JSON.stringify(checked.error?.issues));
});

test('500 项边界对照，确认请求通过 apply 契约', async t => {
  const h = harness(t, {previews: [preview(500)]});
  const page = await open(h);
  apply(h, page, 500);
  const input = h.calls.find(call => call[0] === 'apply')[1];
  await tick();
  assert.equal(contract.cleanupApplyInputSchema.safeParse(input).success, true);
});
test('R2 在途切页保持禁用，成功结果在重挂载后仍显示且列表刷新为已清理', async t => {
  let finish;
  const reply = new Promise(resolve => {finish = resolve;});
  const h = harness(t, {previews: [preview(2), preview(2), preview(0)], applyReply: reply});
  apply(h, await open(h), 2);
  h.remount();
  let page = await open(h);
  assert.equal(page.button('清理选中的 2 项').disabled, true);
  assert.equal(page.button('查看本次变化').disabled, true);
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  finish({ok: true, cleanedCount: 2, skipped: []});
  await tick();
  page = h.render();
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  assert.match(page.text, /已清理 2 项。/);
  assert.match(page.text, /本次没发现可清理的旧记录/);
  assert.equal(page.button('清理选中的 2 项'), undefined);
  assert.deepEqual(h.calls.at(-1), ['preview', {refresh: true}]);
});

test('R2 在途期间保持禁用，成功结果在刷新后的列表上方仍显示', async t => {
  let finish;
  const reply = new Promise(resolve => {finish = resolve;});
  const h = harness(t, {previews: [preview(2), preview(0)], applyReply: reply});
  apply(h, await open(h), 2);
  let page = h.render();
  assert.equal(page.button('清理选中的 2 项').disabled, true);
  assert.equal(page.button('查看本次变化').disabled, true);
  assert.equal(h.calls.filter(call => call[0] === 'apply').length, 1);
  finish({ok: true, cleanedCount: 2, skipped: []});
  await tick();
  page = h.render();
  assert.match(page.text, /已清理 2 项。/);
  assert.match(page.text, /本次没发现可清理的旧记录/);
  assert.deepEqual(h.calls.at(-1), ['preview', {refresh: true}]);
});

test('R3 多组按顺序截到 500，单组 501 与 500 边界确认提示正确', async t => {
  const first = preview(300, 'a').groups[0];
  const second = {...preview(300, 'b').groups[0], kind: 'mcp-notice-residue'};
  const twoGroups = {...preview(0), cleanableCount: 600, groups: [first, second]};
  for (const [input, count, expected] of [
    [preview(501), 501, preview(501).groups[0].items.slice(0, 500).map(item => item.key)],
    [twoGroups, 600, [...first.items.map(item => item.key), ...second.items.slice(0, 200).map(item => item.key)]],
    [preview(500), 500, preview(500).groups[0].items.map(item => item.key)],
  ]) {
    const h = harness(t, {previews: [input, preview(0)]});
    const page = await open(h);
    page.button('清理选中的 ' + Math.min(500, count) + ' 项').onPress();
    const confirm = h.render();
    assert.equal(confirm.nodes.find(node => node?.type === 'Modal')?.title, '本次清理 500 项？');
    assert.equal(confirm.text.includes('剩 ' + (count - 500) + ' 项待重新检查。'), count > 500);
    assert.match(confirm.text, /计划更新 500 处，删除 0 处/);
    confirm.button('清理').onPress();
    const sent = h.calls.find(call => call[0] === 'apply')[1];
    assert.deepEqual(sent.selectedKeys, expected);
    assert.equal(contract.cleanupApplyInputSchema.safeParse(sent).success, true);
    await tick();
    assert.deepEqual(h.calls.at(-1), ['preview', {refresh: true}]);
  }
});

test('R4 界面颜色全部来自宿主主题和主题令牌，不写死渲染稿色值', async t => {
  const client = path.join(stage, 'client');
  for (const file of [...fs.readdirSync(client).filter(name => name.endsWith('.tsx')).map(name => path.join(client, name)), path.join(stage, 'index.client.tsx')]) {
    const source = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /#ecf6f0|#fff6dc|#fff0ed|#1b6340|#20744A/i, path.basename(file));
    assert.doesNotMatch(source, /#[0-9a-f]{3,8}\b|rgba?\(/i, path.basename(file));
  }
  const blocked = [{key: 'k', reason: 'SESSION_START_FAILED', sessionTitle: null, canOpenSessions: true, count: 1}];
  const h = harness(t, {previews: [preview(2, 'a', blocked)]});
  const page = await open(h);
  page.button('另有 1 条暂时不能清理').onPress();
  const link = h.render().button('状态与会话');
  const text = link.children.find(node => node?.type === 'Text');
  assert.equal(text.style.color, theme.colors.foreground);
  assert.equal(link.style({pressed: false}).backgroundColor, 'transparent');
  link.onPress();
  assert.deepEqual(h.went, ['terminal-claude-status']);
  const primary = h.render().button('清理选中的 2 项');
  assert.equal(primary.style({pressed: false}).backgroundColor, theme.colors.accent);
  assert.equal(primary.children.find(node => node?.type === 'Text').style.color, theme.colors.accentForeground);
});

test('R2 返回失败或抛错后解除在途状态并保留提示', async t => {
  for (const reject of [false, true]) {
    let finish, fail;
    const reply = new Promise((resolve, rejectPromise) => {finish = resolve; fail = rejectPromise;});
    const h = harness(t, {previews: [preview(2), preview(2)], applyReply: reply});
    apply(h, await open(h), 2);
    assert.equal(h.render().button('清理选中的 2 项').disabled, true);
    if (reject) fail(new Error('private failure')); else finish({ok: false, code: 'APPLY_FAILED'});
    await tick();
    const page = h.render();
    assert.equal(page.button('清理选中的 2 项').disabled, false);
    assert.match(page.text, /清理结果尚未确认。请先核对清理记录和最新检查结果，再决定是否重试。/);
    assert.doesNotMatch(page.text, /private failure/);
    assert.deepEqual(h.calls.at(-1), ['preview', {refresh: true}]);
  }
});

test('R3 首批 500 后刷新并可用新预览清理剩余一项', async t => {
  const remainder = preview(1, 'b');
  const h = harness(t, {previews: [preview(501), remainder, preview(0)], applyReply: {ok: true, cleanedCount: 1, skipped: []}});
  apply(h, await open(h), 500);
  await tick();
  let page = h.render();
  assert.ok(page.button('清理选中的 1 项'));
  apply(h, page, 1);
  await tick();
  const calls = h.calls.filter(call => call[0] === 'apply');
  assert.equal(calls.length, 2);
  assert.equal(calls[0][1].selectedKeys.length, 500);
  assert.deepEqual(calls[1][1], {reviewHash: 'b'.repeat(64), selectedKeys: [remainder.groups[0].items[0].key]});
});
