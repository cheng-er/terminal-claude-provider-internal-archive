import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const product = new URL('../../stage/terminal-chat/', import.meta.url);

function page({items, cleanup, navigation, now, blockedIds = []}) {
  const source = readFileSync(new URL('client/sessions-tab.tsx', product), 'utf8');
  const code = ts.transpileModule(source, {compilerOptions:{
    module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX,
  }}).outputText;
  const calls = [];
  const state = [];
  const effects = [];
  let index = 0;
  const jsx = (type, props) => typeof type === 'function' ? type(props) : {type, ...props};
  const read = async () => ({items, checkedAt:now});
  const blockers = async () => ({blockedIds});
  const archive = async input => {
    calls.push(input);
    items = items.filter(row => row.id !== input.id);
    return {ok:true};
  };
  const dependencies = {
    react:{
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], value => {state[slot] = value;}];
      },
      useRef(initial) {
        const slot = index++;
        return state[slot] ??= {current:initial};
      },
      useEffect(effect) {if (!effects.length) effects.push(effect);},
      useCallback(callback) {return callback;},
    },
    'react/jsx-runtime':{jsx,jsxs:jsx},
    'react-native':{Pressable:'Pressable',Text:'Text',View:'View',ScrollView:'ScrollView',Modal:'Modal'},
    '@getpaseo/plugin/client':{useRpc:rpc => ({list:read, archive, blockers})[rpc]},
    '../shared/sessions-contract':{sessionsListRpc:'list',sessionsArchiveRpc:'archive',sessionsArchiveBlockersRpc:'blockers'},
  };
  const exports = {};
  vm.runInThisContext('(function(exports,require){' + code + '\n})')(exports, name => {
    assert.ok(Object.hasOwn(dependencies, name), name);
    return dependencies[name];
  });
  const props = {theme:{colors:{}},layout:{compact:false},now,openCleanup:cleanup,navigation};
  function render() {
    index = 0;
    const tree = exports.default(props);
    const flatten = node => Array.isArray(node) ? node.flatMap(flatten)
      : node && typeof node === 'object' ? [node, ...flatten(node.children)] : [node];
    const nodes = flatten(tree);
    return {
      text:nodes.filter(value => typeof value === 'string').join(' '),
      buttons:nodes.filter(node => node?.type === 'Pressable'),
    };
  }
  return {render, calls, async mount() {
    render();
    effects[0]();
    await Promise.resolve();
    await Promise.resolve();
  }};
}

const now = new Date(2026, 10, 24, 20, 20).getTime();
const items = [
  {id:'run',title:'正在处理',state:'running',startedAt:new Date(2026, 10, 24, 9, 5).getTime(),agentRef:{agentId:'run'}},
  {id:'no-ref',title:'引用缺失',state:'running',startedAt:null,agentRef:null},
  {id:'bad',title:'昨日启动',state:'failed',startedAt:new Date(2026, 10, 23, 9, 9).getTime(),agentRef:null},
  {id:'gone',title:null,state:'leftover',startedAt:null,agentRef:null},
];
const button = (rendered, name) => rendered.buttons.find(node => node.accessibilityLabel === name);

test('三个筛选显示计数，打开只传现有引用，清理入口依赖宿主页签', async () => {
  const opened = [], selected = [];
  const view = page({items, now, navigation:{openAgent:ref => opened.push(ref)}});
  await view.mount();
  const full = view.render();
  assert.match(full.text, /全部 4.*运行中 2.*有问题 2/);
  assert.match(full.text, /今天 09:05/);
  assert.match(full.text, /11 月 23 日/);
  assert.match(full.text, /（原会话已不在）/);
  assert.equal(full.buttons.filter(node => node.accessibilityLabel === '打开').length, 1);
  button(full, '打开').onPress();
  assert.deepEqual(opened, [{agentId:'run'}]);
  assert.equal(button(full, '去清理'), undefined);
  button(full, '运行中 2').onPress();
  assert.doesNotMatch(view.render().text, /昨日启动|原会话已不在/);
  button(view.render(), '有问题 2').onPress();
  assert.doesNotMatch(view.render().text, /正在处理|引用缺失/);
  assert.match(view.render().text, /昨日启动.*原会话已不在/);
  const linked = page({items, now, cleanup:() => selected.push('cleanup')});
  await linked.mount();
  button(linked.render(), '去清理').onPress();
  assert.deepEqual(selected, ['cleanup']);
});

test('归档先确认，取消不发请求，成功后刷新列表', async () => {
  const view = page({items:[items[2]],now});
  await view.mount();
  button(view.render(), '归档').onPress();
  assert.match(view.render().text, /归档「昨日启动」？会关掉这个会话，对话记录会留着。/);
  assert.deepEqual(view.calls, []);
  button(view.render(), '取消').onPress();
  assert.deepEqual(view.calls, []);
  button(view.render(), '归档').onPress();
  await view.render().buttons.filter(node => node.accessibilityLabel === '归档').at(-1).onPress();
  assert.deepEqual(view.calls, [{id:'bad'}]);
  assert.match(view.render().text, /还没有会话/);
});

test('有子会话的归档按钮置灰并展示裁定文案', async () => {
  const view = page({items:[items[2]],now,blockedIds:['bad']});
  await view.mount();
  assert.equal(button(view.render(), '归档').disabled, true);
  assert.match(view.render().text, /这个会话下面还有子会话，请到 Paseo 里处理/);
  assert.deepEqual(view.calls, []);
});
