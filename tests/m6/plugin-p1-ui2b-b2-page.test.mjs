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

function harness({data=initial, result={ok:true,cleanedCount:3,skipped:[]}, refreshed=data, copyError=false}={}) {
  const slots=[], effects=[], calls=[], switches=[], copies=[];
  let cursor=0, props, component;
  const shared = {applying:false, pending:{current:false}, message:"", skipped:[]};
  const jsx=(type, values) => typeof type === 'function' ? type(values) : {type,...values};
  const deps={
    react:{useState(value){const i=cursor++; if (!(i in slots)) slots[i]=typeof value==='function'?value():value; return [slots[i], next => {slots[i]=typeof next==='function'?next(slots[i]):next;}];},
      useRef(value){const i=cursor++; return slots[i] ??= {current:value};},
      useEffect(fn, list){const i=cursor++; if (!slots[i] || list.some((v,j)=>v!==slots[i][j])) {slots[i]=list; effects.push(fn);}}},
    'react/jsx-runtime':{jsx,jsxs:jsx,Fragment:'Fragment'},
    'react-native':{View:'View',Text:'Text',Pressable:'Pressable',Modal:'Modal',Clipboard:{setString:path=>{if(copyError === true) return false; if(copyError !== 'silent') copies.push(path);},getString:async()=>copies.at(-1) ?? ''}},
    '@getpaseo/plugin/client':{useRpc:()=>async input=>{calls.push(['apply',input]); return result;}},
    '../shared/cleanup-contract':{cleanupApplyRpc:'apply'},
  };
  const exports={};
  vm.runInThisContext('(function(exports,require){'+code+'\n})')(exports,name=>{assert.ok(name in deps,name);return deps[name];});
  component=exports.default;
  props={theme:{colors:{}},cleanup:data,cleanupBusy:false,now,onSwitchTab:id=>switches.push(id),refreshCleanup:async refresh=>{calls.push(['refresh',refresh]); props.cleanup=refreshed; return refreshed;}};
  props.reload = () => {void props.refreshCleanup(true);};
  function render(){
    Object.assign(props, shared, {setApplying:value=>{shared.applying=value;}, setMessage:value=>{shared.message=value;}, setSkipped:value=>{shared.skipped=value;}});
    cursor=0;
    let tree=component(props);
    if(effects.length){effects.splice(0).forEach(fn=>fn());cursor=0;tree=component(props);}
    const flat=node=>Array.isArray(node)?node.flatMap(flat):node && typeof node==='object'?[node,...(node.type==='Modal' && !node.visible ? [] : flat(node.children))]:[node];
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

test('每类失败均显示固定文案并重新预览，不暴露错误代码或详情', async () => {
  const messages = [
    ['SELECTION_INVALID','选中的记录少了它要一起清的另一项，请把同一组一起勾上再清理。'],
    ...['STALE_PREVIEW','STATE_DRIFT','SERVICE_STATE_CHANGED'].map(code=>[code,'记录在这期间有变化，已经重新检查，请再确认一次。']),
    ['RUN_PROCESS_ALIVE','有会话还没完全退出，已经重新检查，请稍后再试。'],
    ['LOCK_BUSY','有别的操作在进行，稍后再试。'],
    ['APPLY_FAILED','清理没能完成，请点「重新检查」看看现在的情况。'],
    ...['TYPE','PROBE_FAILED','unknown'].map(code=>[code,'清理没能完成，请点「重新检查」看看现在的情况。']),
  ];
  for (const [code,message] of messages) {
    const result=['TYPE','PROBE_FAILED','unknown'].includes(code)?{code,message:'secret error'}:{ok:false,code};
    const h=harness({result});let view=h.render();view.press('清理选中的 ').onPress();view=h.render();view.press('清理').onPress();await Promise.resolve();await Promise.resolve();
    view=h.render();assert.ok(view.text.includes(message),code);assert.ok(!view.text.includes(code));assert.ok(!view.text.includes('secret error'));assert.deepEqual(h.calls.at(-1),['refresh',true]);
  }
});

test('取消、空选和请求期间均不会重复提交', async () => {
  let resolve;const pending=new Promise(done=>{resolve=done;});const h=harness({result:pending});let view=h.render();
  view.press('清理选中的 ').onPress();view=h.render();view.press('取消').onPress();assert.deepEqual(h.calls,[]);
  view=h.render();const checks=view.nodes.filter(node=>node?.accessibilityRole==='checkbox');checks.forEach(node=>node.onPress());view=h.render();assert.equal(view.press('清理选中的 ').disabled,true);
  view.nodes.find(node=>node?.accessibilityRole==='checkbox').onPress();view=h.render();view.press('清理选中的 ').onPress();view=h.render();const confirm=view.press('清理');confirm.onPress();confirm.onPress();
  assert.equal(h.calls.filter(call=>call[0]==='apply').length,1);view=h.render();assert.equal(view.press('清理选中的 ').disabled,true);
  resolve({ok:true,cleanedCount:2,skipped:[]});await Promise.resolve();await Promise.resolve();await Promise.resolve();assert.deepEqual(h.calls.at(-1),['refresh',true]);
});

test('跳过项、全部阻塞原因和备份历史不显示内部字段', async () => {
  const blocked=[
    {reason:'SESSION_RUNNING',sessionTitle:null,canOpenSessions:true,count:1},
    {reason:'PROCESS_ALIVE_OR_UNCONFIRMED',sessionTitle:null,canOpenSessions:true,count:1},
    {reason:'SESSION_START_FAILED',sessionTitle:null,canOpenSessions:true,count:1},
    {reason:'DELIVERY_UNCONFIRMED',sessionTitle:null,canOpenSessions:false,count:1},
    {reason:'SERVICE_RUNNING_GLOBAL_LEDGER',sessionTitle:null,canOpenSessions:false,count:1},
    {reason:'LEGACY_TAKEOVER_PENDING',sessionTitle:null,canOpenSessions:false,count:1},
    {reason:'NEEDS_MANUAL_REVIEW',sessionTitle:null,canOpenSessions:false,count:3},
  ].map((row,index)=>({...row,key:'secret-key-'+index}));
  const data={...initial,blocked,history:[...initial.history,{id:'new',completedAt:now+60000,cleanedCount:1,backupPath:'D:/backup',status:'done'}]};
  const h=harness({data,result:{ok:true,cleanedCount:1,skipped:blocked},copyError:true});let view=h.render();view.press('另有 ').onPress();view=h.render();
  for(const phrase of ['有一个会话还在运行','有一条会话可能还在运行','有一个会话上次没能启动','有消息还没确认','后台服务还在运行','有一条旧终端切换','有 3 条异常旧记录'])assert.ok(view.text.includes(phrase),phrase);
  assert.equal(view.nodes.filter(node=>node?.accessibilityRole==='link').length,3);
  assert.ok(view.text.indexOf('清理  1  项')<view.text.indexOf('清理  2  项'));
  view.press('复制备份位置').onPress();await Promise.resolve();view=h.render();assert.match(view.text,/D:\/backup/);assert.equal(view.nodes.some(node=>node?.selectable && node.children==='D:/backup'),true);
  view.press('清理选中的 ').onPress();view=h.render();view.press('清理').onPress();await Promise.resolve();await Promise.resolve();view=h.render();assert.match(view.text,/这次跳过了 9 条/);
  for(const secret of ['secret-key','a'.repeat(64),'end-run','C:/backup'])assert.equal(view.text.includes(secret),false,secret);
});

test('读取中及诊断错误禁止提交并允许重新检查', async () => {
  const loading=harness();loading.props.cleanupBusy=true;let view=loading.render();assert.match(view.text,/正在检查…/);assert.equal(view.press('清理选中的 '),undefined);
  const error=harness({data:null});view=error.render();view.press('重新检查').onPress();await Promise.resolve();assert.deepEqual(error.calls,[['refresh',true]]);
});

test('复制成功后按钮旁显示反馈，预览失败仍保留清理结果与重新检查入口', async () => {
  const copy=harness();let view=copy.render();view.press('复制备份位置').onPress();await Promise.resolve();view=copy.render();assert.ok(view.press('复制备份位置'));assert.match(view.text,/已复制/);
  const h=harness({result:{ok:false,code:'BACKUP_FAILED'},refreshed:null});view=h.render();view.press('清理选中的 ').onPress();view=h.render();view.press('清理').onPress();await Promise.resolve();await Promise.resolve();view=h.render();
  assert.match(view.text,/备份没能完成，清理已停下/);assert.match(view.text,/暂时读不到要清理的记录/);assert.ok(view.press('重新检查'));
});

test('剪贴板静默拒绝时不报告已复制，显示可选路径', async () => {
  const h=harness({copyError:'silent'});let view=h.render();view.press('复制备份位置').onPress();await Promise.resolve();await Promise.resolve();view=h.render();
  assert.doesNotMatch(view.text,/已复制/);assert.ok(view.nodes.some(node=>node?.selectable && node.children==='C:/backup'));
});
