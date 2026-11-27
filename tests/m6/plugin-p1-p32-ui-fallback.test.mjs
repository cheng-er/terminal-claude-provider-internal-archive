import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const element = (type, props) => ({type, ...props});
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
function all(value) {
  if (value == null || typeof value === 'boolean') return [];
  if (Array.isArray(value)) return value.flatMap(all);
  return [value, ...all(value.children)];
}
const theme = {colors: {foreground:'#111', foregroundMuted:'#777', border:'#ccc', surface1:'#fff'}};

test('missing host Modal.Content leaves help and navigation readable', () => {
  let open = false;
  const {OverviewWarningHelp} = load('client/admin-screen.tsx', {
    react: {useState: () => [open, value => {open = value;}]},
    'react/jsx-runtime': {jsx:element, jsxs:element, Fragment:'Fragment'},
    'react-native': {Pressable:'Pressable', Text:'Text', View:'View'},
    '@getpaseo/plugin/client': {}, '@getpaseo/plugin/client/ui': {Modal:()=>null},
    '../shared/admin-contract': {}, '../shared/cleanup-contract': {}, '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}}, runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}}, './admin-icon': {}, './settings-screen': {},
    './cleanup-tab': {}, './sessions-tab': {}, './versions-tab': {},
  });
  let destination;
  const show = () => all(OverviewWarningHelp({theme, version:null, messages:['service unavailable'], onSwitchTab:id => {destination=id;}}));
  show().find(item => item.type === 'Pressable').onPress();
  const expanded = show();
  assert.ok(expanded.includes('service unavailable'));
  assert.ok(!expanded.some(item => item && typeof item === 'object' && item.type === undefined));
  expanded.find(item => item.type === 'Pressable' && item.children.children === '去版本与备份').onPress();
  assert.equal(destination, 'versions');
});

test('rejected clipboard keeps selectable recovery steps and reports failure', async () => {
  let status='idle';
  const {default:VersionsTab} = load('client/versions-tab.tsx', {
    react: {useState: initial => initial === null ? [null,()=>{}] : [status,value=>{status=value;}], useEffect(){}},
    'react/jsx-runtime': {jsx:element, jsxs:element, Fragment:'Fragment'},
    'react-native': {Pressable:'Pressable',Text:'Text',View:'View'},
    '@getpaseo/plugin/client': {useRpc:()=>()=>{}},
    '@getpaseo/plugin/client/ui': {copyText:async()=>{throw Error('denied');}},
    '../shared/versions-contract': {},
  });
  const show=()=>all(VersionsTab({theme,layout:{compact:true},now:0}));
  await show().find(item=>item.type==='Pressable').onPress();
  assert.ok(show().includes('复制失败，请手动选中'));
  assert.ok(show().some(item=>item?.selectable===true && item.children.includes('robocopy')));
});
