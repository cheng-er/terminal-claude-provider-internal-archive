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

test('missing RPC export or surface context opens static diagnostic without writes', t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'p32-rpc-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const before=fs.readdirSync(dir), writes=[];
  for(const useRpc of [undefined,()=>{throw Error('useRpc must run inside a contributed plugin surface');}]) {
    const deps={react:{Component,lazy:()=>deps['./client/admin-screen'].default,Suspense:'Suspense'},'react/jsx-runtime':{jsx:element,jsxs:element,Fragment:'Fragment'},
      'react-native':{Text:'Text',View:'View',ScrollView:'ScrollView'},
      '@getpaseo/plugin/client':{useRpc},'@getpaseo/plugin':{defineRpc(){},defineSettings(){},settingsRpc(){}},zod:require('zod'),
      './client/admin-screen':{default:()=>{writes.push('screen mounted');throw Error('unavailable');}},
      './admin-screen':{default:()=>{writes.push('screen mounted');throw Error('unavailable');}},
      './client/admin-icon':{adminIcon:'icon'}};
    let screen;
    loader(deps)('index.client.tsx').default({addSettingsScreen(value){screen=value.Component;},addCommandCenterItem(){}});
    const text=render(element(screen,{theme:{colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff'}},layout:{compact:true}}));
    assert.ok(text.includes('设置和诊断暂时读不到：宿主 RPC 不可用'));
    assert.ok(text.some(s=>typeof s==='string' && s.includes('重启 Paseo')));
  }
  assert.deepEqual(writes,[]);
  assert.deepEqual(fs.readdirSync(dir),before);
});

test('healthy RPC opens the existing screen and unrelated render failures are not hidden',()=>{
  for(const fail of [false,true]){
    let calls=0;
    const deps={react:{Component,lazy:()=>deps['./client/admin-screen'].default,Suspense:'Suspense'},'react/jsx-runtime':{jsx:element,jsxs:element,Fragment:'Fragment'},
      'react-native':{Text:'Text',View:'View',ScrollView:'ScrollView'},
      '@getpaseo/plugin/client':{useRpc:()=>()=>{calls++;}},'@getpaseo/plugin':{defineRpc(){},defineSettings(){},settingsRpc(){}},zod:require('zod'),
      './client/admin-screen':{default:()=>{if(fail)throw Error('unexpected failure');return element('Text',{children:'settings available'});}},
      './client/admin-icon':{adminIcon:'icon'}};
    let screen;loader(deps)('index.client.tsx').default({addSettingsScreen(value){screen=value.Component;},addCommandCenterItem(){}});
    const draw=()=>render(element(screen,{theme:{colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff'}},layout:{compact:true}}));
    if(fail)assert.throws(draw,/unexpected failure/);else assert.ok(draw().includes('settings available'));
    assert.equal(calls,0);
  }
});

test('missing defineRpc export renders static diagnosis before loading RPC contracts',()=>{
  let screens=0;
  const deps={react:{Component,lazy:()=>()=>{screens++;return null;},Suspense:'Suspense'},
    'react/jsx-runtime':{jsx:element,jsxs:element,Fragment:'Fragment'},
    'react-native':{Text:'Text',View:'View',ScrollView:'ScrollView'},
    '@getpaseo/plugin':{defineSettings(){},settingsRpc(){}},'@getpaseo/plugin/client':{useRpc:()=>()=>{}},zod:require('zod'),
    './client/admin-screen':{default:()=>{screens++;return null;}},'./client/admin-icon':{adminIcon:'icon'}};
  let screen;loader(deps)('index.client.tsx').default({addSettingsScreen(value){screen=value.Component;},addCommandCenterItem(){}});
  const output=render(element(screen,{theme:{colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff'}},layout:{compact:true}}));
  assert.ok(output.includes('设置和诊断暂时读不到：宿主 RPC 不可用'));
  assert.equal(screens,0);
});

test('an unexpected RPC hook failure is not misreported as missing context',()=>{
  const deps={react:{Component,lazy:()=>()=>null,Suspense:'Suspense'},
    'react/jsx-runtime':{jsx:element,jsxs:element,Fragment:'Fragment'},
    'react-native':{Text:'Text',View:'View',ScrollView:'ScrollView'},
    '@getpaseo/plugin':{defineRpc(){},defineSettings(){},settingsRpc(){}},
    '@getpaseo/plugin/client':{useRpc:()=>{throw Error('unexpected hook failure');}},zod:require('zod'),
    './client/admin-icon':{adminIcon:'icon'}};
  let screen;loader(deps)('index.client.tsx').default({addSettingsScreen(value){screen=value.Component;},addCommandCenterItem(){}});
  assert.throws(()=>render(element(screen,{theme:{colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff'}},layout:{compact:true}})),/unexpected hook failure/);
});
