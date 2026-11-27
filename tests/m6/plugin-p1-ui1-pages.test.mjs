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

test('overview 采用封闭字段、真实版本与原因优先级', () => {
  const {overviewRpc, overviewStatus, TESTED_PASEO_VERSIONS} = load('shared/admin-contract.ts', {
    zod: require('zod'), '@getpaseo/plugin': {defineRpc: value => value},
  });
  assert.deepEqual(TESTED_PASEO_VERSIONS, ['0.16.2']);
  assert.equal(overviewRpc.name, 'overview');
  assert.equal(overviewStatus([]), 'ok');
  assert.equal(overviewStatus(['PASEO_UNTESTED']), 'attention');
  for (const reason of ['CLAUDE_UNUSABLE', 'SERVICE_DOWN', 'PROVIDER_UNAVAILABLE']) {
    assert.equal(overviewStatus(['PASEO_UNTESTED', reason]), 'unavailable');
  }
  const dto = {status:'attention', reasons:['PASEO_UNTESTED'], plugin:{commit:null, installedAt:null},
    paseo:{version:'0.17.4', tested:false}, claude:{version:'2.1.331', usable:true},
    service:{running:true,since:0}, sessions:{running:0}, checkedAt:1};
  assert.deepEqual(overviewRpc.output.parse(dto), dto);
  assert.equal(overviewRpc.output.safeParse({...dto, raw:'private'}).success, false);
  assert.equal(overviewRpc.output.safeParse({...dto, paseo:{version:'secret', tested:false}}).success, false);
  assert.deepEqual(overviewRpc.output.parse({code:'TYPE',message:'Invalid input'}), {code:'TYPE',message:'Invalid input'});
});

test('页签顺序与独立设置页共用同一外壳', () => {
  const source = readFileSync(new URL('client/admin-screen.tsx', root), 'utf8');
  assert.match(source, /id: "overview", title: "概览", Component: Overview/);
  assert.match(source, /id: "settings", title: "设置", Component: SettingsScreen/);
  assert.match(source, /tabs\.map\(/);
});

test('设置区与命令面板进入同一页面并释放注册', () => {
  const {adminIcon: icon, headerIcon} = load('client/admin-icon.ts', {});
  assert.equal(icon.svg, readFileSync(new URL('provider/icon.svg',root),'utf8').trim());
  assert.match(decodeURIComponent(headerIcon), /#D97757/);
  assert.match(decodeURIComponent(headerIcon), /#1F1E1D/);
  const screen = () => {};
  const {default: contribute} = load('index.client.tsx', {
    react:{Component:class {},Suspense:'Suspense',lazy:()=>screen}, 'react/jsx-runtime':{jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})},
    'react-native':{ScrollView:'ScrollView',Text:'Text',View:'View'}, '@getpaseo/plugin/client':{useRpc:()=>()=>{}},
    '@getpaseo/plugin':require('@getpaseo/plugin'), zod:require('zod'), './client/admin-icon': {adminIcon:icon},
  });
  let settings, command, opened;
  const removed = [];
  const cleanup = contribute({
    addSettingsScreen(value) {settings=value; return () => removed.push('settings');},
    addCommandCenterItem(value) {command=value; return () => removed.push('command');},
  });
  assert.equal(settings.title, '终端 Claude');
  assert.equal(command.title, settings.title);
  assert.equal(typeof settings.Component, 'function');
  const boundary=settings.Component({theme:{colors:{}},layout:{compact:true}});
  const probe=boundary.props.children, content=probe.type(probe.props);
  assert.equal(content.type,'Suspense');
  assert.equal(content.props.children.type,screen);
  assert.deepEqual(settings.icon, icon);
  command.onSelect({openSettings:id => {opened=id;}});
  assert.equal(opened, settings.id);
  cleanup();
  assert.deepEqual(removed, ['command','settings']);
});

test('后台状态行分别显示停机、读取失败和运行时长', () => {
  let model;
  const node = (type, props) => typeof type === 'function' ? type(props) : props.children;
  const {default: screen} = load('client/admin-screen.tsx', {
    react: {
      useState: value => [value === null ? model : typeof value === 'function' ? value() : value, () => {}],
      useEffect() {}, useRef: value => ({current:value}), useCallback: callback => callback,
    },
    'react/jsx-runtime': {jsx:node,jsxs:node},
    'react-native': {}, '@getpaseo/plugin/client': {useRpc:() => () => {}},
    '@getpaseo/plugin/client/ui': {Modal: {Content: 'ModalContent'}},
    '../shared/admin-contract': {}, '../shared/cleanup-contract': {}, '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}},runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}}, './admin-icon': {}, './settings-screen': {},
    './cleanup-tab': {},
    './sessions-tab': {},
    './versions-tab': {},
  });
  for (const [running, expected] of [[false,'没有运行'],[null,'状态读取失败'],[true,'运行中 · 已持续 0 分钟']]) {
    const now = Date.now();
    model = {status:'unavailable',reasons:[],service:{running,since:running ? now : null},
      plugin:{},paseo:{},claude:{},sessions:{},checkedAt:now};
    const text = screen({theme:{colors:{}},layout:{compact:true}}).flat(Infinity);
    assert.equal(text[text.indexOf('后台服务') + 1],expected);
  }
});
