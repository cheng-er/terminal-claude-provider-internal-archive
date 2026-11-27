import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const node = (type, props) => ({type, ...props});
const theme = {colors: {foreground: '#111111', foregroundMuted: '#71717a', border: '#cccccc', surface0: '#fafafa', surface1: '#ffffff'}};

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

function all(item) {
  if (item == null || typeof item === 'boolean') return [];
  if (Array.isArray(item)) return item.flatMap(all);
  return [item, ...all(item.children)];
}

function sheet(initial) {
  let index = 0;
  const values = [...initial];
  return {
    useState(value) {
      const slot = index++;
      if (!Object.hasOwn(values, slot)) values[slot] = value;
      return [values[slot], next => {values[slot] = typeof next === 'function' ? next(values[slot]) : next;}];
    },
    reset() {index = 0;},
  };
}

function adminScreen(data, {busy = false, now = Date.now()} = {}) {
  const state = sheet(['overview', data, busy, , , , , , , , , now]);
  const jsx = (type, props) => typeof type === 'function' ? type(props) : node(type, props);
  const {default: AdminScreen} = load('client/admin-screen.tsx', {
    react: {useState: state.useState, useEffect() {}, useRef: value => ({current: value}), useCallback: callback => callback},
    'react/jsx-runtime': {jsx, jsxs: jsx},
    'react-native': {Image: 'Image', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {useRpc: () => async () => ({})},
    '@getpaseo/plugin/client/ui': {Modal: {Content: 'ModalContent'}},
    '../shared/admin-contract': {}, '../shared/cleanup-contract': {}, '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}},runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}}, './admin-icon': {headerIcon: 'icon'}, './settings-screen': {},
    './cleanup-tab': {default: () => 'CleanupTabContent'},
    './sessions-tab': {default: () => 'SessionsTabContent'},
    './versions-tab': {default: () => 'VersionsTabContent'},
  });
  const show = () => {
    state.reset();
    return all(AdminScreen({theme, layout: {compact: true}}));
  };
  return {
    show,
    click(label) {
      const found = show().find(item => item.type === 'Pressable' && item.children.children === label);
      assert.ok(found, label);
      found.onPress();
      return show();
    },
  };
}

function sessionsTab(items, filter) {
  const state = sheet([items, null, filter, null, false, false, false]);
  const {default: SessionsTab} = load('client/sessions-tab.tsx', {
    react: {useState: state.useState, useEffect() {}, useRef: value => ({current: value}), useCallback: callback => callback},
    'react/jsx-runtime': {jsx: node, jsxs: node},
    'react-native': {Modal: {Content: 'ModalContent'}, Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {useRpc: () => async () => ({})},
    '../shared/sessions-contract': {},
  });
  return () => {
    state.reset();
    return all(SessionsTab({theme, now: 0, layout: {compact: true}, onSwitchTab() {}, hasCleanupTab: false}));
  };
}

const now = new Date(2026, 10, 24, 12, 0).getTime();
const untestedReason = '读不到 Paseo 的版本号，没法确认这个版本测试过，目前能用。';
const overview = {
  status: 'ok', reasons: [],
  plugin: {commit: null, installedAt: now},
  paseo: {version: '0.16.2', tested: true},
  claude: {version: '2.1.331', usable: true},
  service: {running: true, since: now},
  sessions: {running: 0}, checkedAt: now,
};

test('UIP-1 概览读到数据但安装时间为空时显示破折号，整体读取失败才提示读取失败', () => {
  const installedNull = adminScreen({...overview, plugin: {commit: null, installedAt: null}}, {now}).show().filter(item => typeof item === 'string');
  assert.equal(installedNull[installedNull.indexOf('插件版本') + 1], '—');
  const failed = adminScreen(null, {busy: false, now}).show().filter(item => typeof item === 'string');
  assert.equal(failed[failed.indexOf('插件版本') + 1], '读取失败');
});

test('UIP-2 后台服务持续时间按分钟小时天显示，零级省略且最多两级', () => {
  for (const [minutes, expected] of [[59, '59 分钟'], [120, '2 小时'], [125, '2 小时 5 分钟'], [25 * 60, '1 天 1 小时'], [1445, '1 天 5 分钟']]) {
    const shown = adminScreen({...overview, service: {running: true, since: now - minutes * 60000}}, {now}).show().filter(item => typeof item === 'string');
    assert.equal(shown[shown.indexOf('后台服务') + 1], '运行中 · 已持续 ' + expected, String(minutes));
  }
});

test('UIP-3 概览仅有未测试提醒且版本缺失时，查看办法弹窗沿用提醒条标题', () => {
  const screen = adminScreen({...overview, status: 'attention', reasons: ['PASEO_UNTESTED'], paseo: {version: null, tested: false}}, {now});
  const bar = screen.show().filter(item => typeof item === 'string');
  const modal = screen.click('查看办法').find(item => item.open === true && typeof item.title === 'string');
  assert.ok(modal);
  const texts = all(modal).filter(item => typeof item === 'string');
  const tail = '如果一直这样，可以在「版本与备份」里看怎么恢复。';
  assert.deepEqual({
    barReasonCount: bar.filter(item => item === untestedReason).length,
    barOrder: bar.includes(untestedReason) && bar.indexOf('无法读取 Paseo 版本') < bar.indexOf(untestedReason),
    modalTitle: modal.title,
    modalReasonCount: texts.filter(item => item === untestedReason).length,
    modalOrder: texts.includes(untestedReason) && texts.indexOf(untestedReason) < texts.indexOf(tail),
    oldTitleInModal: texts.includes('终端 Claude 暂时用不了'),
  }, {
    barReasonCount: 1,
    barOrder: true,
    modalTitle: '无法读取 Paseo 版本',
    modalReasonCount: 1,
    modalOrder: true,
    oldTitleInModal: false,
  });
});

test('UIP-3b 未测试提醒叠加其他原因且版本缺失时原因在前并保持两端一致', () => {
  const screen = adminScreen({...overview, status: 'unavailable', reasons: ['PASEO_UNTESTED', 'SERVICE_DOWN'],
    paseo: {version: null, tested: false}, service: {running: false, since: null}}, {now});
  const bar = screen.show().filter(item => typeof item === 'string');
  const modal = screen.click('查看办法').find(item => item.open === true && typeof item.title === 'string');
  assert.ok(modal);
  const texts = all(modal).filter(item => typeof item === 'string');
  const other = '后台服务没有运行';
  const tail = '如果一直这样，可以在「版本与备份」里看怎么恢复。';
  assert.deepEqual({
    barTitle: '终端 Claude 暂时用不了',
    barOrder: bar.includes(untestedReason) && bar.includes(other) &&
      bar.indexOf('终端 Claude 暂时用不了') < bar.indexOf(untestedReason) && bar.indexOf(untestedReason) < bar.indexOf(other),
    modalTitle: modal.title,
    modalReasonCount: texts.filter(item => item === untestedReason).length,
    modalOrder: texts.includes(untestedReason) && texts.indexOf(untestedReason) < texts.indexOf(other) &&
      texts.indexOf(other) < texts.indexOf(tail),
  }, {
    barTitle: '终端 Claude 暂时用不了',
    barOrder: true,
    modalTitle: '终端 Claude 暂时用不了',
    modalReasonCount: 1,
    modalOrder: true,
  });
});

test('UIP-4 首次安装记录有提交号时按更新记录同样样式显示七位', () => {
  const installed = new Date(2026, 10, 23, 19, 5).getTime();
  const make = commit => ({
    commit: {value: commit, reason: commit === null ? 'COMMIT_UNAVAILABLE' : null},
    installedAt: {value: installed, reason: null},
    rollback: {value: 'available', reason: null},
    latestChange: {value: 'installed', reason: null},
    backups: {value: null, reason: 'BACKUP_RECORDS_UNAVAILABLE'},
  });
  const render = model => {
    const state = sheet([model, 'idle']);
    const {default: VersionsTab} = load('client/versions-tab.tsx', {
      react: {useState: state.useState, useEffect() {}},
      'react/jsx-runtime': {jsx: node, jsxs: node},
      'react-native': {Pressable: 'Pressable', Text: 'Text', View: 'View'},
      '@getpaseo/plugin/client': {useRpc: () => async () => ({})},
      '@getpaseo/plugin/client/ui': {copyText: async () => {}},
      '../shared/versions-contract': {},
    });
    state.reset();
    return all(VersionsTab({theme, layout: {compact: true}, now: installed}));
  };
  const withCommit = render(make('a1b2c3d'.repeat(6)));
  assert.ok(withCommit.includes('首次安装，旧版终端 Claude 换成插件'));
  const hashes = withCommit.filter(item => item.children === 'a1b2c3d');
  assert.equal(hashes.length, 2);
  for (const hash of hashes) {
    assert.equal(hash.style.color, theme.colors.foregroundMuted);
    assert.equal(hash.style.fontSize, 12);
  }
  const withoutCommit = render(make(null));
  assert.ok(withoutCommit.includes('首次安装，旧版终端 Claude 换成插件'));
  assert.equal(withoutCommit.filter(item => item.children === 'a1b2c3d').length, 0);
});

test('UIP-5 会话状态文字使用与圆点相同的状态色', () => {
  const items = [
    {id: 'r', title: '运行', cwd: null, state: 'running', startedAt: null, agentRef: null},
    {id: 'f', title: '失败', cwd: null, state: 'failed', startedAt: null, agentRef: null},
    {id: 'l', title: '遗留', cwd: null, state: 'leftover', startedAt: null, agentRef: null},
  ];
  const shown = sessionsTab(items, 'all')();
  for (const label of ['运行中', '没能启动', '留下的旧记录']) {
    const index = shown.findIndex(item => item.type === 'Text' && item.children === label);
    assert.ok(index > 0, label);
    const dot = shown[index - 1];
    assert.equal(dot.style.borderRadius, 4);
    assert.equal(shown[index].style.color, dot.style.backgroundColor, label);
  }
});

test('UIP-6 当前筛选分组为空时区分总数与分组', () => {
  const running = {id: 'r', title: '运行', cwd: null, state: 'running', startedAt: null, agentRef: null};
  const filtered = sessionsTab([running], 'problems')();
  assert.ok(filtered.includes('这个分组里没有会话'));
  assert.ok(!filtered.includes('还没有会话'));
  const empty = sessionsTab([], 'all')();
  assert.ok(empty.includes('还没有会话'));
  assert.ok(!empty.includes('这个分组里没有会话'));
});
