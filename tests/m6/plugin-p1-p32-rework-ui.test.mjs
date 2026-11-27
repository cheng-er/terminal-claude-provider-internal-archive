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

async function settingsCase(failure){
 const calls=[],now=new Date().toISOString();
 const diagnostics={expectedRevision:'fixture',pending:{status:'ready',error:null,issues:[]},active:{status:'applied',revision:'fixture'},diagnostics:[],generatedAt:now};
 const overview={status:'attention',reasons:['PASEO_UNTESTED'],service:{running:true,since:null},plugin:{commit:null,installedAt:null},paseo:{version:'0.18.0',tested:false},claude:{version:null,usable:true},sessions:{running:0},checkedAt:0};
 const invoke=async name=>{calls.push(name);if(name===failure)throw Error('Unknown RPC method: '+name);
   if(name==='overview')return overview;
   if(name==='settings.runtime.read')return {status:'ready',revision:'fixture',values:{hiddenTerminal:true}};
   if(name==='settings.runtime.diagnostics')return diagnostics;
   if(name==='settings.runtime.candidates')return {status:'ok',candidates:[{field:'claudePath',value:'fixture-claude',source:'path',exists:true}],generatedAt:now};
   throw Error('Unknown RPC method: '+name);
 };
 const tree=await mount(invoke);
 const button=tree.root.findAllByType('Pressable').find(node=>node.findAllByType('Text').some(child=>child.children.includes('设置')));
 assert.ok(button,'settings tab');await renderer.act(async()=>{button.props.onPress();});
 return {tree,calls};
}

test('missing candidates retains successful applied diagnosis and explains candidate failure',async()=>{
 const {tree,calls}=await settingsCase('settings.runtime.candidates');
 try{const text=texts(tree);assert.ok(text.includes('当前设置已生效'),JSON.stringify(text));assert.ok(text.includes('自动查找失败，请手动填写。'));assert.deepEqual(calls.filter(name=>/\.(?:write|reset|apply|archive)$/.test(name)),[]);}
 finally{await renderer.act(async()=>tree.unmount());}
});

test('missing diagnostics leaves successful candidates and marks only diagnosis unavailable',async()=>{
 const {tree,calls}=await settingsCase('settings.runtime.diagnostics');
 try{const text=texts(tree);assert.ok(text.includes('fixture-claude'),JSON.stringify(text));assert.ok(text.includes('读取设置诊断失败，请重试。'));assert.deepEqual(calls.filter(name=>/\.(?:write|reset|apply|archive)$/.test(name)),[]);}
 finally{await renderer.act(async()=>tree.unmount());}
});

test('missing saved settings does not suppress successful read-only diagnostics',async()=>{
 const {tree,calls}=await settingsCase('settings.runtime.read');
 try{assert.ok(texts(tree).includes('生效状态'),JSON.stringify(texts(tree)));assert.ok(calls.includes('settings.runtime.diagnostics'));assert.deepEqual(calls.filter(name=>/\.(?:write|reset|apply|archive)$/.test(name)),[]);}
 finally{await renderer.act(async()=>tree.unmount());}
});
