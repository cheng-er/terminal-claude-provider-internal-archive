import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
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

const SCREEN_IDS = ['terminal-claude-status', 'terminal-claude-settings', 'terminal-claude-cleanup', 'terminal-claude-versions'];
const iconModule = load('client/admin-icon.ts', {});

function entry() {
  const factories = [];
  const screens = {
    status: {__esModule: true, default: function StatusScreen() {}},
    settings: {__esModule: true, default: function SettingsScreen() {}},
    maintenance: {__esModule: true, CleanupScreen: function CleanupScreen() {}, VersionsScreen: function VersionsScreen() {}},
  };
  const module = load('index.client.tsx', {
    react: {Component: class {}, Suspense: 'Suspense', lazy: factory => {factories.push(factory); return 'Lazy' + factories.length;}},
    'react/jsx-runtime': {jsx: (type, props) => ({type, props}), jsxs: (type, props) => ({type, props})},
    'react-native': {ScrollView: 'ScrollView', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client': {useRpc: () => () => {}},
    '@getpaseo/plugin': require('@getpaseo/plugin'), zod: require('zod'),
    './client/admin-icon': iconModule,
    './client/status-screen': screens.status,
    './client/settings-screen': screens.settings,
    './client/maintenance-screens': screens.maintenance,
  });
  return {module, factories, screens};
}

test('overview 采用封闭字段、真实版本与原因优先级', () => {
  const {overviewRpc, overviewStatus, TESTED_PASEO_VERSIONS} = load('shared/admin-contract.ts', {
    zod: require('zod'), '@getpaseo/plugin': {defineRpc: value => value},
  });
  assert.deepEqual(TESTED_PASEO_VERSIONS, ['0.16.2', '0.17.4', '0.18.0', '0.18.2']);
  assert.equal(overviewRpc.name, 'overview');
  assert.equal(overviewStatus([]), 'ok');
  assert.equal(overviewStatus(['PASEO_UNTESTED']), 'attention');
  for (const reason of ['CLAUDE_UNUSABLE', 'SERVICE_DOWN', 'PROVIDER_UNAVAILABLE']) {
    assert.equal(overviewStatus(['PASEO_UNTESTED', reason]), 'unavailable');
  }
  const dto = {status:'attention', reasons:['PASEO_UNTESTED'], plugin:{commit:null, installedAt:null},
    paseo:{version:'0.18.1', tested:false}, claude:{version:'2.1.331', usable:true},
    service:{running:true,since:0}, sessions:{running:0}, checkedAt:1};
  assert.deepEqual(overviewRpc.output.parse(dto), dto);
  assert.equal(overviewRpc.output.safeParse({...dto, raw:'private'}).success, false);
  assert.equal(overviewRpc.output.safeParse({...dto, paseo:{version:'secret', tested:false}}).success, false);
  assert.equal(overviewRpc.output.safeParse({...dto, status:'ok'}).success, false);
  assert.deepEqual(overviewRpc.output.parse({code:'TYPE',message:'Invalid input'}), {code:'TYPE',message:'Invalid input'});
});

test('四个设置屏按固定顺序注册，编号、标题、图标与组件一一对应', async () => {
  const {module: {SCREENS}, factories, screens} = entry();
  assert.deepEqual(SCREENS.map(screen => screen.id), SCREEN_IDS);
  assert.deepEqual(SCREENS.map(screen => screen.title), ['状态与会话', '设置', '清理与维护', '版本与更新']);
  assert.equal(SCREENS[0].icon, iconModule.adminIcon);
  assert.deepEqual(SCREENS.slice(1).map(screen => screen.icon), ['SlidersHorizontal', 'Trash2', 'History']);
  assert.deepEqual(Object.values(iconModule.SCREEN_IDS), SCREEN_IDS);
  assert.deepEqual(SCREENS.map(screen => screen.Component), ['Lazy1', 'Lazy2', 'Lazy3', 'Lazy4']);
  const loaded = await Promise.all(factories.map(factory => factory()));
  assert.deepEqual(loaded.map(value => value.default), [
    screens.status.default, screens.settings.default, screens.maintenance.CleanupScreen, screens.maintenance.VersionsScreen,
  ]);
});

test('设置区与命令面板进入同一状态屏，切屏走宿主 openSettings，并按序释放注册', () => {
  const {adminIcon: icon, headerIcon} = iconModule;
  assert.equal(icon.svg, readFileSync(new URL('provider/icon.svg', root), 'utf8').trim());
  assert.equal(headerIcon, undefined);
  const {module: {default: contribute, SCREENS}} = entry();
  const settings = [], opened = [], removed = [];
  let command;
  const client = {
    addSettingsScreen(value) {settings.push(value); return () => removed.push(value.id);},
    addCommandCenterItem(value) {command = value; return () => removed.push('command');},
    openSettings(id) {opened.push(id);},
  };
  const cleanup = contribute(client);
  assert.deepEqual(settings.map(value => [value.id, value.title, value.icon]), SCREENS.map(value => [value.id, value.title, value.icon]));
  const gos = settings.map((value, index) => {
    assert.equal(typeof value.Component, 'function');
    assert.notEqual(value.Component, SCREENS[index].Component);
    const boundary = value.Component({theme: {colors: {}}, layout: {compact: true}});
    assert.deepEqual(boundary.props.theme, {colors: {}});
    const probe = boundary.props.children;
    const content = probe.type(probe.props);
    assert.equal(content.type, 'Suspense');
    assert.equal(content.props.children.type, SCREENS[index].Component);
    assert.deepEqual(content.props.children.props.layout, {compact: true});
    return content.props.children.props.go;
  });
  assert.equal(new Set(gos).size, 1);
  gos[0]('terminal-claude-cleanup');
  assert.deepEqual(opened, ['terminal-claude-cleanup']);
  assert.equal(command.title, '终端 Claude');
  assert.equal(command.id, 'terminal-claude-status');
  command.onSelect({openSettings: id => opened.push('command:' + id)});
  assert.deepEqual(opened, ['terminal-claude-cleanup', 'command:terminal-claude-status']);
  cleanup();
  assert.deepEqual(removed, ['command', ...[...SCREEN_IDS].reverse()]);
  client.openSettings = () => {throw Error('host navigation failed');};
  assert.equal(gos[0]('terminal-claude-versions'), false);
  delete client.openSettings;
  assert.equal(gos[0]('terminal-claude-versions'), false);
  settings.length = 0;
  const withoutNavigation = contribute(client);
  const probe = settings[0].Component({theme: {colors: {}}, layout: {compact: true}}).props.children;
  assert.equal(probe.type(probe.props).props.children.props.go, undefined);
  withoutNavigation();
});

function statusScreen({overview}) {
  const slots = [];
  let cursor = 0;
  const queued = [];
  const ran = new Map();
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
      if (!slots[at] || deps.some((item, index) => item !== slots[at].deps[index])) slots[at] = {fn, deps};
      return slots[at].fn;
    },
    useEffect(fn, deps) {
      const at = cursor++;
      const last = ran.get(at);
      if (!last || deps.some((item, index) => item !== last.deps[index])) queued.push(() => {last?.dispose?.(); ran.set(at, {deps, dispose: fn()});});
    },
  };
  const jsx = (type, props) => typeof type === 'function' ? type(props) : {type, ...props};
  const common = {react, 'react/jsx-runtime': {jsx, jsxs: jsx, Fragment: 'Fragment'},
    'react-native': {ActivityIndicator: 'ActivityIndicator', Pressable: 'Pressable', ScrollView: 'ScrollView', Text: 'Text', View: 'View'},
    '@getpaseo/plugin/client/ui': {Modal: {Content: 'ModalContent'}}};
  const themeTokens = load('client/theme-tokens.ts', {});
  const contract = {zod: require('zod'), '@getpaseo/plugin': require('@getpaseo/plugin')};
  const handlers = {
    overview: async () => overview(),
    'sessions.list': async () => ({items: [], checkedAt: 0}),
    'cleanup.preview': async () => ({code: 'PROBE_FAILED', message: 'Probe failed'}),
    'settings.runtime.read': async () => ({status: 'ready', revision: 'r', values: {}}),
    'settings.runtime.diagnostics': async () => ({}),
  };
  common['@getpaseo/plugin/client'] = {useRpc: rpc => handlers[rpc.name] ?? (handlers[rpc.name] = async () => ({}))};
  common['./experience-client'] = load('client/experience-client.ts', {...common, ...contract});
  const kit = load('client/ui-kit.tsx', {...common, './admin-icon': iconModule, './theme-tokens': themeTokens});
  const {default: Screen} = load('client/status-screen.tsx', {...common,
    '../shared/admin-contract': load('shared/admin-contract.ts', contract),
    '../shared/cleanup-contract': load('shared/cleanup-contract.ts', contract),
    '../shared/settings-contract': load('shared/settings-contract.ts', contract),
    '../shared/sessions-contract': load('shared/sessions-contract.ts', contract),
    './ui-kit': kit, './theme-tokens': themeTokens,
  });
  const flat = node => node == null || typeof node === 'boolean' ? [] : Array.isArray(node) ? node.flatMap(flat)
    : typeof node === 'object' ? [node, ...flat(node.children)] : [node];
  const render = () => {
    for (let pass = 0; pass < 10; pass++) {
      cursor = 0;
      const tree = Screen({theme: {colors: {}}, layout: {compact: true}});
      const effects = queued.splice(0);
      if (!effects.length) {
        return flat(tree).filter(node => node?.type === 'Text').map(node => flat(node.children).filter(value => typeof value !== 'object').join(''));
      }
      effects.forEach(effect => effect());
    }
    throw Error('effects did not settle');
  };
  return {render, unmount() {for (const effect of ran.values()) effect.dispose?.();}};
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('后台服务一行分别显示停机、读不到状态、运行时长与整体读取失败', async t => {
  t.mock.timers.enable({apis: ['Date', 'setInterval'], now: new Date(2026, 10, 24, 12, 0).getTime()});
  const now = Date.now();
  for (const [running, value, detail] of [[false, '没有运行', null], [null, '读不到状态', null], [true, '运行中', '已持续 不到 1 分钟']]) {
    const screen = statusScreen({overview: () => ({status: 'ok', reasons: [], service: {running, since: running ? now : null},
      plugin: {commit: null, installedAt: null}, paseo: {version: '0.17.4', tested: true}, claude: {version: '2.1.0', usable: true},
      sessions: {running: 0}, checkedAt: now})});
    screen.render();
    await settle();
    const text = screen.render();
    screen.unmount();
    assert.equal(text[text.indexOf('后台服务') + 1], value, String(running));
    if (detail) assert.equal(text[text.indexOf('后台服务') + 2], detail);
    else assert.notEqual(text[text.indexOf('后台服务') + 2]?.startsWith('已持续'), true);
  }
  const failed = statusScreen({overview: () => {throw Error('private');}});
  failed.render();
  await settle();
  const text = failed.render();
  failed.unmount();
  assert.equal(text[text.indexOf('后台服务') + 1], '读取失败');
  assert.ok(text.includes('暂时读不到运行状态'));
  assert.ok(!text.some(line => line.includes('private')));
});
