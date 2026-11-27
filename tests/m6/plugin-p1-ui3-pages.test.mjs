import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const node = (type, props) => ({type, ...props});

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

function all(node) {
  if (node == null || typeof node === 'boolean') return [];
  if (Array.isArray(node)) return node.flatMap(all);
  return [node, ...all(node.children)];
}

const theme = {colors: {foreground: '#111', foregroundMuted: '#71717a', border: '#ccc', surface1: '#fff'}};

test('管理页从概览查看办法切到版本页签，忽略未知页签', () => {
  const states = [];
  let index = 0;
  let switchTab;
  const content = ({onSwitchTab}) => {switchTab = onSwitchTab; return '版本资料组件';};
  const overview = {status: 'attention', paseo: {version: '0.17.4'}, reasons: ['PASEO_UNTESTED'],
    plugin: {}, claude: {}, service: {}, sessions: {}, checkedAt: 0};
  const jsx = (type, props) => typeof type === 'function' ? type(props) : node(type, props);
  const {default: AdminScreen} = load('client/admin-screen.tsx', {
    react: {
      useState(initial) {
        const slot = index++;
        if (!Object.hasOwn(states, slot)) states[slot] = initial === null ? overview : typeof initial === 'function' ? initial() : initial;
        return [states[slot], value => {states[slot] = typeof value === 'function' ? value(states[slot]) : value;}];
      },
      useEffect() {},
      useRef: value => ({current: value}),
      useCallback: callback => callback,
    },
    'react/jsx-runtime': {jsx, jsxs: jsx},
    'react-native': {Pressable: 'Pressable', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {useRpc: () => async () => ({})},
    '@getpaseo/plugin/client/ui': {Modal: {Content: 'ModalContent'}},
    '../shared/admin-contract': {}, '../shared/cleanup-contract': {}, '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}},runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}}, './admin-icon': {}, './settings-screen': {},
    './cleanup-tab': {},
    './sessions-tab': {},
    './versions-tab': {default: content},
  });
  const show = () => {
    index = 0;
    return all(AdminScreen({theme, layout: {compact: true}}));
  };
  const tabs = show().filter(item => item.accessibilityRole === 'tab');
  assert.equal(tabs.at(-1).children.children, '版本与备份');
  const click = name => show().find(item => item.type === 'Pressable' && item.children.children === name).onPress();
  click('查看办法');
  click('去版本与备份');
  assert.ok(show().includes('版本资料组件'));
  switchTab('unknown-tab');
  assert.ok(show().includes('版本资料组件'));
  switchTab('overview');
  assert.ok(show().some(item => item.accessibilityRole === 'tab' && item.children.children === '概览' && item.accessibilityState.selected));
});

test('版本卡片显示本地日期、短提交号、当天与往日安装文案和三种退回提示', () => {
  let model;
  const {default: VersionsTab} = load('client/versions-tab.tsx', {
    react: {useState: () => [model, () => {}], useEffect() {}},
    'react/jsx-runtime': {jsx: node, jsxs: node},
    'react-native': {Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {useRpc: () => () => {}},
    '@getpaseo/plugin/client/ui': {copyText: async () => {}},
    '../shared/versions-contract': {},
  });
  const installed = new Date(2026, 10, 23, 19, 5).getTime();
  const show = now => all(VersionsTab({theme, layout: {compact: true}, now}));
  for (const [rollback, expected] of [['available', '可以退回'], ['switched', '不能一键退回'], [null, '不确定']]) {
    model = {commit: {value: 'a1b2c3d'.repeat(6)}, installedAt: {value: installed}, rollback: {value: rollback},
      latestChange: {value: 'updated'}, backups: {value: null}};
    const sameDay = show(installed);
    assert.ok(sameDay.includes('11 月 23 日版'));
    assert.ok(sameDay.includes('今天 19:05 装上'));
    assert.ok(sameDay.includes(expected));
    assert.ok(sameDay.includes('这里看不到记录'));
    const hash = sameDay.find(item => item.children === 'a1b2c3d');
    assert.equal(hash.style.color, theme.colors.foregroundMuted);
    assert.equal(hash.style.fontSize, 12);
    assert.ok(show(new Date(2026, 10, 24).getTime()).includes('11 月 23 日 装上'));
  }
  model = null;
  const absent = show(installed);
  assert.ok(absent.includes('—'));
  assert.equal(absent.filter(value => value === '这里看不到记录').length, 2);
});

test('查看办法从提醒打开，展示对应文案并调用切换页签回调', () => {
  let open = false;
  const {OverviewWarningHelp} = load('client/admin-screen.tsx', {
    react: {useState: () => [open, value => {open = value;}]},
    'react/jsx-runtime': {jsx: node, jsxs: node},
    'react-native': {Pressable: 'Pressable', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {},
    '@getpaseo/plugin/client/ui': {Modal: {Content: 'ModalContent'}},
    '../shared/admin-contract': {}, '../shared/cleanup-contract': {}, '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}},runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}}, './admin-icon': {}, './settings-screen': {},
    './cleanup-tab': {},
    './sessions-tab': {},
    './versions-tab': {},
  });
  let navigated = 0;
  const show = (version, messages) => all(OverviewWarningHelp({theme, version, messages, onSwitchTab(id) {
    assert.equal(id, 'versions');
    navigated++;
  }}));
  const button = (items, text) => items.find(item => item.type === 'Pressable' && item.children.children === text);
  button(show('0.17.4', []), '查看办法').onPress();
  const untested = show('0.17.4', []);
  assert.ok(untested.some(item => item.title === 'Paseo 自动升级到了 0.17.4' && item.open));
  assert.ok(untested.includes('终端 Claude 还没在这个版本上测试过。目前能用；如果用着出问题，先在「版本与备份」里看怎么恢复。'));
  button(untested, '知道了').onPress();
  assert.equal(open, false);
  button(show(null, ['后台服务没有运行']), '查看办法').onPress();
  const unavailable = show(null, ['后台服务没有运行']);
  assert.ok(unavailable.some(item => item.title === '终端 Claude 暂时用不了' && item.open));
  assert.ok(unavailable.includes('后台服务没有运行'));
  assert.ok(unavailable.includes('如果一直这样，可以在「版本与备份」里看怎么恢复。'));
  button(unavailable, '去版本与备份').onPress();
  assert.equal(open, false);
  assert.equal(navigated, 1);
});

test('恢复步骤复制成功后短暂反馈，失败时可手动选中文案', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let rejected = false;
  let copied;
  let status = 'idle';
  let settleFeedback;
  const {default: VersionsTab} = load('client/versions-tab.tsx', {
    react: {
      useState: initial => initial === null ? [null, () => {}] : [status, value => {status = value;}],
      useEffect(effect, deps) {if (deps.includes('copied')) settleFeedback = effect;},
    },
    'react/jsx-runtime': {jsx: node, jsxs: node},
    'react-native': {Pressable: 'Pressable', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {
      useRpc: () => () => {},
    },
    '@getpaseo/plugin/client/ui': {
      async copyText(text) {
        if (rejected) throw new Error('private fixture detail');
        copied = text;
      },
    },
    '../shared/versions-contract': {},
  });
  const show = () => all(VersionsTab({theme, layout: {compact: true}, now: 0}));
  const click = name => show().find(item => item.type === 'Pressable' && item.children.children === name).onPress();
  await click('复制恢复步骤');
  assert.match(copied, /关掉 Paseo[\s\S]+robocopy[\s\S]+terminal-chat-state[\s\S]+\/MIR[\s\S]+config\.json[\s\S]+settings\.json[\s\S]+重新打开 Paseo/);
  assert.match(copied, /<备份目录>/);
  assert.doesNotMatch(copied, /[a-z]:[\\/]|\.paseo|20261123|agent|归档/i);
  assert.ok(show().includes('已复制'));
  settleFeedback();
  t.mock.timers.tick(2000);
  assert.ok(show().includes('复制恢复步骤'));
  rejected = true;
  await click('复制恢复步骤');
  const failure = show();
  assert.ok(failure.includes('复制失败，请手动选中'));
  assert.ok(failure.some(item => item.selectable === true && item.children === copied));
  assert.ok(!failure.includes('private fixture detail'));
});
