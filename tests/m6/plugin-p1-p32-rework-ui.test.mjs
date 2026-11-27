import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import test from 'node:test';

const dep=process.env.P32_PLUGIN_ROOT;
if(!dep)throw Error('P32_PLUGIN_ROOT must point to the isolated 0.18 SDK and React test dependencies');
const req=createRequire(path.join(dep,'package.json'));
const React=req('react'),renderer=req('react-test-renderer');
const {useRpc,PluginRpcProvider}=await import(pathToFileURL(path.join(dep,'node_modules/@getpaseo/plugin/dist/client/rpc-context.js')).href);
const external=['@getpaseo/plugin','@getpaseo/plugin/server','@getpaseo/plugin/server/provider','@getpaseo/plugin/server/usage','@getpaseo/plugin/server/acp','@getpaseo/plugin/client','@getpaseo/plugin/client/ui','@getpaseo/plugin/client/react-native','@tanstack/react-query','react','react/jsx-runtime','react-native','zod'];
const Modal=Object.assign(()=>null,{Content:()=>null});
const host={'@getpaseo/plugin':req('@getpaseo/plugin'),'@getpaseo/plugin/server':{},'@getpaseo/plugin/server/provider':{},'@getpaseo/plugin/server/usage':{},'@getpaseo/plugin/server/acp':{},'@getpaseo/plugin/client':{useRpc},'@getpaseo/plugin/client/ui':{Modal,copyText:async()=>{}},'@getpaseo/plugin/client/react-native':{},'@tanstack/react-query':{},react:React,'react/jsx-runtime':req('react/jsx-runtime'),'react-native':{Image:'Image',Pressable:'Pressable',TextInput:'TextInput',Modal:'Modal',Clipboard:{},ScrollView:'ScrollView',Text:'Text',View:'View'},zod:req('zod')};
const {build}=req('esbuild');
const built=await build({entryPoints:[path.resolve('stage/terminal-chat/index.client.tsx')],bundle:true,format:'cjs',jsx:'automatic',platform:'neutral',target:'es2020',mainFields:['module','main'],external,write:false,logLevel:'silent'});
const code='(function(require){const module={exports:{}};const exports=module.exports;'+built.outputFiles[0].text+';return module.exports;})';
const entry=vm.runInThisContext(code)(name=>{assert.ok(Object.hasOwn(host,name),name);return host[name];});
let Screen;entry.default({addSettingsScreen(value){Screen=value.Component;},addCommandCenterItem(){}});
const theme={colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff',surface1:'#eee',surface2:'#eee',border:'#ccc',accent:'#333',accentForeground:'#fff',destructive:'#900'}};
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const notice='设置和诊断暂时读不到：宿主 RPC 不可用';
const texts=tree=>tree.root.findAllByType('Text').flatMap(node=>node.children.filter(child=>typeof child==='string'));
async function mount(invoke){let tree;await renderer.act(async()=>{tree=renderer.create(React.createElement(PluginRpcProvider,{invoke},React.createElement(Screen,{theme,layout:{compact:true}})));});return tree;}

test('all read RPC requests rejected show the static diagnosis without writes',async()=>{
 const calls=[];const tree=await mount(async name=>{calls.push(name);throw Error('Unknown RPC method: '+name);});
 try{const text=texts(tree);assert.ok(text.includes(notice),JSON.stringify({calls,text}));assert.ok(text.some(t=>t.includes('重启 Paseo')));assert.deepEqual(calls.filter(name=>/\.(?:write|reset|apply|archive)$/.test(name)),[]);}
 finally{await renderer.act(async()=>tree.unmount());}
});

test('failing overview and cleanup alone do not hide available settings or report all RPC down',async()=>{
 const calls=[];const tree=await mount(async name=>{calls.push(name);if(name==='settings.runtime.read')return {status:'ready',revision:'fixture',values:{hiddenTerminal:true}};throw Error('Unknown RPC method: '+name);});
 try{assert.ok(!texts(tree).includes(notice),JSON.stringify(calls));assert.ok(calls.includes('settings.runtime.read'));assert.deepEqual(calls.filter(name=>/\.(?:write|reset|apply|archive)$/.test(name)),[]);}
 finally{await renderer.act(async()=>tree.unmount());}
});
