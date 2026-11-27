import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../../stage/terminal-chat/client/admin-screen.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const data = {status:'ok',reasons:[],sessions:{running:2},paseo:{version:'0.17.4',tested:true},claude:{version:'2.0',usable:true},plugin:{installedAt:null,commit:null},service:{running:false,since:null},checkedAt:Date.now()};
const preview = count => ({reviewHash:'a'.repeat(64),cleanableCount:count,groups:[],blocked:[],history:[]});
const deferred = () => {let resolve; const promise = new Promise(done=>{resolve=done;});return {promise,resolve};};

function shell() {
  const slots=[],calls=[],effects=[];
  let cursor=0, selectedPage, selectedProps;
  const read = input => {const request=deferred(); calls.push({rpc:'overview',input,...request}); return request.promise;};
  const clean = input => {const request=deferred(); calls.push({rpc:'preview',input,...request}); return request.promise;};
  const jsx=(type,props)=>typeof type==='function'?type(props):{type,...props};
  const component = name => props => {selectedPage=name;selectedProps=props;return {type:name,children:null};};
  const deps={
    react:{useState(initial){const slot=cursor++;if(!(slot in slots)) slots[slot]=typeof initial==='function'?initial():initial;return [slots[slot],value=>{slots[slot]=typeof value==='function'?value(slots[slot]):value;}];},useRef(initial){const slot=cursor++;return slots[slot] ??= {current:initial};},useCallback:fn=>fn,useEffect(fn){if(effects.length<2)effects.push(fn);}},
    'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'Fragment'},
    'react-native':{Image:'Image',Pressable:'Pressable',ScrollView:'ScrollView',Text:'Text',View:'View'},
    '@getpaseo/plugin/client':{useRpc:rpc=>rpc==='overview'?read:clean,Modal:{}},
    '@getpaseo/plugin/client/ui':{Modal:{}},
    '../shared/admin-contract':{overviewRpc:'overview'},'../shared/cleanup-contract':{cleanupPreviewRpc:'preview'},'./admin-icon':{},
    '../shared/settings-contract': {runtimeSettingsRpc:{read:{name:'settings.runtime.read'}},runtimeDiagnosticsRpc:{name:'settings.runtime.diagnostics'}},
    './sessions-tab':{default:component('sessions')},'./cleanup-tab':{default:component('cleanup')},'./settings-screen':{default:component('settings')},'./versions-tab':{default:component('versions')},
  };
  const exports={}; vm.runInThisContext('(function(exports,require){'+code+'\n})')(exports,name=>{assert.ok(name in deps,name);return deps[name];});
  const flat=node=>Array.isArray(node)?node.flatMap(flat):node && typeof node==='object'?[node,...flat(node.children)]:[node];
  function render(){cursor=0;selectedPage='overview';selectedProps=null;const tree=exports.default({theme:{colors:{}},layout:{compact:false}});const nodes=flat(tree);return {nodes,text:nodes.filter(n=>typeof n==='string'||typeof n==='number').join(' '),page:selectedPage,props:selectedProps,press:label=>nodes.find(n=>n?.type==='Pressable'&&flat(n.children).includes(label))};}
  function mount(){render();const cleanup=effects.map(effect=>effect());return ()=>cleanup.forEach(dispose=>dispose?.());}
  return {render,mount,calls};
}

async function flush(){await Promise.resolve();await Promise.resolve();}

test('打开和重新检查并行发起，概览不等待清理预览，三处共用预览', async t=>{
  const h=shell(); const cleanup=h.mount();t.after(cleanup);
  assert.deepEqual(h.calls.map(c=>[c.rpc,c.input]),[['overview',{}],['preview',{}]]);
  h.calls[0].resolve(data);await flush();
  let view=h.render();assert.match(view.text,/2 个会话/);assert.match(view.text,/待清理.*—/);assert.doesNotMatch(view.text,/去清理 →/);
  h.calls[1].resolve(preview(3));await flush();view=h.render();
  assert.match(view.text,/清理\s+3/);assert.match(view.text,/待清理.*3 项/);
  view.press('去清理 →').onPress();view=h.render();assert.equal(view.page,'cleanup');assert.equal(view.props.cleanup.cleanableCount,3);
  view.nodes.find(n=>n?.accessibilityRole==='tab'&&n.children?.children?.includes?.('概览'))?.onPress();
  view.props.onSwitchTab('overview');view=h.render();view.press('重新检查').onPress();
  assert.deepEqual(h.calls.slice(2).map(c=>[c.rpc,c.input]),[['overview',{}],['preview',{refresh:true}]]);
  h.calls[2].resolve(data);h.calls[3].resolve(preview(0));await flush();view=h.render();
  assert.match(view.text,/待清理.*0 项/);assert.equal(view.press('去清理 →'),undefined);assert.ok(view.nodes.some(n=>n?.accessibilityRole==='tab' && n.children?.children==='清理'));
});

test('预览诊断失败时卡片和徽章不显示旧数字，重试可恢复', async t=>{
  const h=shell();const cleanup=h.mount();t.after(cleanup);h.calls[0].resolve(data);h.calls[1].resolve({code:'PROBE_FAILED',message:'secret'});await flush();
  let view=h.render();assert.match(view.text,/待清理.*—.*读取失败/);assert.doesNotMatch(view.text,/secret|清理 0|去清理 →/);
  view.press('重新检查').onPress();h.calls[2].resolve(data);h.calls[3].resolve(preview(2));await flush();view=h.render();assert.match(view.text,/清理\s+2/);
});
