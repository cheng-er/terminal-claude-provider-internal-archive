import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const root = new URL('../../stage/terminal-chat/', import.meta.url);
const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const ts = require('typescript');
const element = (type, props) => ({type, props:props??{}});
class Component {constructor(props){this.props=props;this.state={};}}
const SCREEN_IDS=['terminal-claude-status','terminal-claude-settings','terminal-claude-cleanup','terminal-claude-versions'];
function render(item) {
  if(item==null || typeof item === 'boolean')return [];
  if(Array.isArray(item))return item.flatMap(render);
  if(typeof item!=='object')return [item];
  if(typeof item.type === 'function') {
    if(item.type.prototype instanceof Component) {
      const instance=new item.type(item.props);
      try {return render(instance.render());}
      catch(error) {instance.state=item.type.getDerivedStateFromError(error);return render(instance.render());}
    }
    return render(item.type(item.props));
  }
  return render(item.props.children);
}
function loader(deps) {
  const cache=new Map();
  function load(file) {
    if(cache.has(file))return cache.get(file);
    const source=fs.readFileSync(new URL(file,root),'utf8');
    const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
    const mod={exports:{}};cache.set(file,mod.exports);
    vm.runInThisContext('(function(exports,require){'+code+'\n})')(mod.exports,name=>{
      assert.ok(Object.hasOwn(deps,name),name);return deps[name];
    });
    return mod.exports;
  }
  return load;
}
const adminIcon=loader({})('client/admin-icon.ts');
const theme={colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff',surface1:'#eee',border:'#ccc'}};
function contribute(deps) {
  const screens=new Map();
  loader({'react-native':{Text:'Text',View:'View',ScrollView:'ScrollView',Pressable:'Pressable'},'react/jsx-runtime':{jsx:element,jsxs:element,Fragment:'Fragment'},
    zod:require('zod'),'./client/admin-icon':adminIcon,...deps,react:{useState:initial=>[initial,()=>{}],...deps.react}})('index.client.tsx').default({
    addSettingsScreen(value){screens.set(value.id,value.Component);},addCommandCenterItem(){},
  });
  assert.deepEqual([...screens.keys()],SCREEN_IDS);
  return screens;
}
const draw=screen=>render(element(screen,{theme,layout:{compact:true}}));

test('missing RPC export or surface context opens static diagnostic on every screen without writes', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p32-rpc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=fs.readdirSync(dir), writes=[];
  for(const useRpc of [undefined,()=>{throw Error('useRpc must run inside a contributed plugin surface');},()=>undefined]) {
    const mounted=()=>{writes.push('screen mounted');throw Error('unavailable');};
    const screens=contribute({react:{Component,lazy:()=>mounted,Suspense:'Suspense'},
      '@getpaseo/plugin/client':{useRpc},'@getpaseo/plugin':{defineRpc(){},defineSettings(){},settingsRpc(){}}});
    for(const [id,screen] of screens){
      const text=draw(screen);
      assert.ok(text.includes('插件页面连不上 Paseo'),id);
      assert.ok(text.includes('重开 Paseo，再打开「终端 Claude」设置。'),id);
    }
  }
  assert.deepEqual(writes,[]);
  assert.deepEqual(fs.readdirSync(dir),before);
});

test('healthy RPC opens the existing screen and unrelated render failures are not hidden',()=>{
  for(const fail of [false,true]){
    let calls=0;
    const seen=[];
    const screens=contribute({react:{Component,lazy:()=>props=>{seen.push(props.go);if(fail)throw Error('unexpected failure');return element('Text',{children:'screen available'});},Suspense:'Suspense'},
      '@getpaseo/plugin/client':{useRpc:()=>()=>{calls++;}},'@getpaseo/plugin':{defineRpc(){},defineSettings(){},settingsRpc(){}}});
    for(const screen of screens.values()){
      if(fail)assert.throws(()=>draw(screen),/unexpected failure/);else assert.ok(draw(screen).includes('screen available'));
    }
    assert.deepEqual(seen,[undefined,undefined,undefined,undefined]);
    assert.equal(calls,0);
  }
});

test('missing defineRpc, defineSettings or settingsRpc export renders static diagnosis before loading screens',()=>{
  for(const missing of ['defineRpc','defineSettings','settingsRpc']){
    let screens=0;
    const sdk={defineRpc(){},defineSettings(){},settingsRpc(){}};
    delete sdk[missing];
    const registered=contribute({react:{Component,lazy:()=>()=>{screens++;return null;},Suspense:'Suspense'},
      '@getpaseo/plugin':sdk,'@getpaseo/plugin/client':{useRpc:()=>()=>{}}});
    for(const screen of registered.values())assert.ok(draw(screen).includes('插件页面连不上 Paseo'),missing);
    assert.equal(screens,0,missing);
  }
});

test('an unexpected RPC hook failure is not misreported as missing context',()=>{
  const screens=contribute({react:{Component,lazy:()=>()=>null,Suspense:'Suspense'},
    '@getpaseo/plugin':{defineRpc(){},defineSettings(){},settingsRpc(){}},
    '@getpaseo/plugin/client':{useRpc:()=>{throw Error('unexpected hook failure');}}});
  for(const screen of screens.values())assert.throws(()=>draw(screen),/unexpected hook failure/);
});
