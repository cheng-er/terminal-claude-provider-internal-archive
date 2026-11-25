import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const source = readFileSync(new URL('../../stage/terminal-chat/client/cleanup-tab.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022, jsx:ts.JsxEmit.ReactJSX}}).outputText;
const now = new Date(2026,10,25,12,0).getTime();
const item = (key, operation, relativePath) => ({key, observedAt:now, actions:[{operation, relativePath}]});
const group = (kind, items) => ({kind, count:items.length, dates:[now], items});
const initial = {reviewHash:'a'.repeat(64), cleanableCount:3, groups:[group('run-not-ended',[item('a','update','runs/a.json'),item('b','delete','runs/b.json')]),group('mcp-notice-residue',[item('c','update','runs/c.json')])], blocked:[{key:'private',reason:'SESSION_RUNNING',sessionTitle:'测试会话',canOpenSessions:true,count:1}], history:[{id:'old', completedAt:now, cleanedCount:2, backupPath:'C:/backup',status:'partial'}]};

function harness({data=initial, result={ok:true,cleanedCount:3,skipped:[]}, refreshed=data}={}) {
  const slots=[], effects=[], calls=[], switches=[], copies=[];
  let cursor=0, props, component;
  const jsx=(type, values) => typeof type === 'function' ? type(values) : {type,...values};
  const deps={
    react:{useState(value){const i=cursor++; if (!(i in slots)) slots[i]=typeof value==='function'?value():value; return [slots[i], next => {slots[i]=typeof next==='function'?next(slots[i]):next;}];},
      useRef(value){const i=cursor++; return slots[i] ??= {current:value};},
      useEffect(fn, list){const i=cursor++; if (!slots[i] || list.some((v,j)=>v!==slots[i][j])) {slots[i]=list; effects.push(fn);}}},
    'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'Fragment'},
    'react-native':{View:'View',Text:'Text',Pressable:'Pressable',Modal:'Modal'},
    '@getpaseo/plugin/client':{copyText:async path=>copies.push(path),useRpc:()=>async input=>{calls.push(['apply',input]); return result;}},
    '../shared/cleanup-contract':{cleanupApplyRpc:'apply'},
  };
  const exports={};
  vm.runInThisContext('(function(exports,require){'+code+'\n})')(exports,name=>{assert.ok(name in deps,name);return deps[name];});
  component=exports.default;
  props={theme:{colors:{}},cleanup:data,cleanupBusy:false,now,onSwitchTab:id=>switches.push(id),refreshCleanup:async refresh=>{calls.push(['refresh',refresh]); props.cleanup=refreshed; return refreshed;}};
  function render(){
    cursor=0;
    let tree=component(props);
    if(effects.length){effects.splice(0).forEach(fn=>fn());cursor=0;tree=component(props);}
    const flat=node=>Array.isArray(node)?node.flatMap(flat):node && typeof node==='object'?[node,...flat(node.children)]:[node];
    const nodes=flat(tree);
    const text=nodes.filter(node=>typeof node==='string'||typeof node==='number').join(' ');
    const press=label=>nodes.find(node=>node?.type==='Pressable' && flat(node.children).includes(label));
    return {nodes,text,press};
  }
  return {render,calls,switches,copies,props};
}

test('按组选择、详情、确认和清理传入最新预览', async () => {
  const h=harness(); let v=h.render();
  assert.match(v.text,/清理选中的  3  项/);
  const checks=v.nodes.filter(node=>node?.accessibilityRole==='checkbox');
  checks[1].onPress(); v=h.render();
  assert.match(v.text,/清理选中的  2  项/);
  v.press('详情').onPress(); v=h.render();
  assert.match(v.text,/修改\s+runs\/a.json/);
  v.press('清理选中的 ').onPress(); v=h.render();
  assert.match(v.text,/清理前会自动备份/);
  assert.deepEqual(h.calls,[]);
  await v.press('清理').onPress();
  assert.deepEqual(h.calls,[['apply',{reviewHash:initial.reviewHash,selectedKeys:['a','b']}],['refresh',true]]);
});

test('备份失败显示裁定文案并刷新，锁忙部分完成显示数量', async () => {
  for (const [result, message] of [
    [{ok:false,code:'BACKUP_FAILED'},'备份没能完成，清理已停下。请点「重新检查」看看现在的情况。'],
    [{ok:false,code:'LOCK_BUSY',cleanedKeys:['a'],remainingKeys:['b','c']},'已清理 1 项，还有 2 项因为有别的操作在进行没做，稍后再点一次清理。'],
  ]) {
    const h=harness({result}); let v=h.render(); v.press('清理选中的 ').onPress(); v=h.render(); await v.press('清理').onPress();
    assert.match(h.render().text,new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
    assert.deepEqual(h.calls.at(-1),['refresh',true]);
  }
});

test('检查后使用新分组项目，阻塞提示可前往会话且记录可复制', async () => {
  const refreshed={...initial,cleanableCount:1,groups:[group('run-not-ended',[item('new','delete','runs/new.json')])]};
  const h=harness({refreshed}); let v=h.render();
  v.press('另有 ').onPress(); v=h.render();
  assert.match(v.text,/测试会话/);
  v.nodes.find(node=>node?.accessibilityRole==='link').onPress();
  assert.deepEqual(h.switches,['sessions']);
  await v.press('复制备份位置').onPress();
  assert.deepEqual(h.copies,['C:/backup']);
  await v.press('先看会改哪些').onPress(); v=h.render();
  assert.match(v.text,/runs\/new.json/);
  v.press('清理选中的 ').onPress(); v=h.render(); await v.press('清理').onPress();
  assert.deepEqual(h.calls.find(call=>call[0]==='apply')[1].selectedKeys,['new']);
});

test('读取失败不提供清理，空态显示无记录', () => {
  const missing=harness({data:null}); assert.match(missing.render().text,/暂时读不到要清理的记录/);
  const empty=harness({data:{...initial,cleanableCount:0,groups:[],blocked:[],history:[]}});
  assert.match(empty.render().text,/现在没有要清理的旧记录/);
  assert.match(empty.render().text,/还没有清理记录/);
});
