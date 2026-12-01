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
const Modal=Object.assign(({children})=>children,{Content:({children})=>children});
const toasts=[];
const host={'@getpaseo/plugin':req('@getpaseo/plugin'),'@getpaseo/plugin/server':{},'@getpaseo/plugin/server/provider':{},'@getpaseo/plugin/server/usage':{},'@getpaseo/plugin/server/acp':{},'@getpaseo/plugin/client':{useRpc},'@getpaseo/plugin/client/ui':{Modal,copyText:async()=>{}},'@getpaseo/plugin/client/react-native':{},'@tanstack/react-query':{},react:React,'react/jsx-runtime':req('react/jsx-runtime'),'react-native':{ActivityIndicator:'ActivityIndicator',Image:'Image',Pressable:'Pressable',TextInput:'TextInput',Modal:'Modal',Clipboard:{},ScrollView:'ScrollView',Text:'Text',View:'View'},zod:req('zod')};
const {build}=req('esbuild');
host['@getpaseo/plugin/client/ui'].useToast=()=>({show:message=>toasts.push(message)});
const built=await build({entryPoints:[path.resolve('stage/terminal-chat/index.client.tsx')],bundle:true,format:'cjs',jsx:'automatic',platform:'neutral',target:'es2020',mainFields:['module','main'],external,write:false,logLevel:'silent'});
const code='(function(require){const module={exports:{}};const exports=module.exports;'+built.outputFiles[0].text+';return module.exports;})';
const entry=vm.runInThisContext(code)(name=>{assert.ok(Object.hasOwn(host,name),name);return host[name];});
const Screens=new Map();entry.default({addSettingsScreen(value){Screens.set(value.id,value.Component);return ()=>{};},addCommandCenterItem(){return ()=>{};}});
const theme={colors:{foreground:'#000',foregroundMuted:'#555',surface0:'#fff',surface1:'#eee',surface2:'#eee',border:'#ccc',accent:'#333',accentForeground:'#fff',destructive:'#900'}};
globalThis.IS_REACT_ACT_ENVIRONMENT=true;
const texts=tree=>tree.root.findAllByType('Text').map(node=>node.children.filter(child=>typeof child==='string'||typeof child==='number').join(''));
async function mount(invoke,id){
 const Screen=Screens.get(id);assert.ok(Screen,id);
 let tree;await renderer.act(async()=>{tree=renderer.create(React.createElement(PluginRpcProvider,{invoke},React.createElement(Screen,{theme,layout:{compact:true}})));});
 for(let round=0;round<6;round++)await renderer.act(async()=>{await new Promise(resolve=>setImmediate(resolve));});
 return tree;
}

const versionsReply={commit:{value:null,reason:'COMMIT_UNAVAILABLE'},installedAt:{value:null,reason:'INSTALL_TIME_UNAVAILABLE'},
 rollback:{value:null,reason:'ROLLBACK_UNDETERMINED'},latestChange:{value:null,reason:'CHANGE_RECORD_UNAVAILABLE'},backups:{value:[],reason:null}};
const validReply={ok:true,runId:'run-1',cleanedCount:1,backupPath:'C:/state/cleanup/runs/run-1/backup',completedAt:1,skipped:[]};

async function switchAway(reply){
 let complete,cleaned=false;
 const pending=new Promise(resolve=>{complete=resolve;});
 const calls=[];
 const preview=()=>({reviewHash:'a'.repeat(64),cleanableCount:Number(!cleaned),serviceRunning:false,checkedAt:0,
   groups:cleaned?[]:[{kind:'run-not-ended',count:1,dates:[],items:[{key:'b'.repeat(64),observedAt:null,actions:[{action:'end-run',operation:'update',relativePath:'runs/example.json'}]}]}],
   blocked:[],history:[]});
 const invoke=async(name,args)=>{calls.push([name,args]);
   if(name==='cleanup.preview')return preview();
   if(name==='cleanup.apply')return pending;
   if(name==='versions')return versionsReply;
   throw Error('Unknown RPC method: '+name);};
 let tree=await mount(invoke,'terminal-claude-cleanup');
 const button=name=>tree.root.findAllByType('Pressable').find(node=>node.props.accessibilityLabel===name);
 await renderer.act(async()=>button('清理选中的 1 项').props.onPress());
 await renderer.act(async()=>button('清理').props.onPress());
 await renderer.act(async()=>tree.unmount());
 tree=await mount(invoke,'terminal-claude-versions');
 await renderer.act(async()=>tree.unmount());
 tree=await mount(invoke,'terminal-claude-cleanup');
 const disabled=button('清理选中的 1 项').props.disabled;
 cleaned=true;
 await renderer.act(async()=>complete(reply));
 for(let round=0;round<4;round++)await renderer.act(async()=>{await new Promise(resolve=>setImmediate(resolve));});
 const rendered=texts(tree);
 await renderer.act(async()=>tree.unmount());
 return {calls,rendered,disabled};
}

test('real bundle: cleanup finishing after the host switches screens shows the result and the refreshed list on the remounted screen',async()=>{
 const {calls,rendered,disabled}=await switchAway(validReply);
 assert.equal(disabled,true);
 assert.equal(calls.filter(([name])=>name==='cleanup.apply').length,1);
 assert.deepEqual(calls.filter(([name])=>name==='cleanup.preview').at(-1)[1],{refresh:true});
 assert.ok(rendered.includes('已清理 1 项。'),JSON.stringify(rendered));
 assert.ok(rendered.includes('本次没发现可清理的旧记录'),JSON.stringify(rendered));
});

test('real bundle: a success reply that breaks the apply contract is shown as the fixed failure text, list still refreshed',async()=>{
 const {rendered}=await switchAway({ok:true,cleanedCount:1,skipped:[]});
 assert.ok(rendered.includes('清理结果尚未确认。请先核对清理记录和最新检查结果，再决定是否重试。'),JSON.stringify(rendered));
 assert.ok(!rendered.some(line=>line.includes('已清理')));
 assert.ok(rendered.includes('本次没发现可清理的旧记录'),JSON.stringify(rendered));
});

test('M1 设置页区分实时设置、待部署设置和恢复后沿用运行配置',async()=>{
 const generatedAt=new Date().toISOString();
 let values={};
 const invoke=async(name,input)=>{
   switch(name){
     case 'settings.runtime.read': return {status:'ready',revision:'r',values};
     case 'settings.runtime.write':
       values=input.values;
       return {status:'saved',revision:'r',values};
     case 'settings.runtime.reset':
       values={};
       return {status:'saved',revision:'r',values};
     case 'settings.runtime.candidates': return {status:'none',candidates:[],generatedAt};
     case 'settings.runtime.diagnostics':
       return {expectedRevision:'r',pending:{status:'ready',error:null,issues:[]},generatedAt,diagnostics:[],
         active:{status:values.hiddenTerminal === true ? 'unapplied' : 'applied',revision:'r',appliedAt:null,
           reason:null,changedFields:values.hiddenTerminal === true ? ['hiddenTerminal'] : [],hiddenTerminal:false}};
     default: throw Error('Unknown RPC method: '+name);
   }
 };
 const tree=await mount(invoke,'terminal-claude-settings');
 async function press(label){
   const button=tree.root.findAllByType('Pressable').find(node=>node.props.accessibilityLabel===label);
   assert.ok(button,label);
   await renderer.act(async()=>button.props.onPress());
 }
 try{
   await press('空闲 1 小时后自动关闭后台终端');
   await press('保存');
   assert.equal(toasts.at(-1),'空闲关闭设置已更新。');
   await press('在后台隐藏终端窗口');
   await press('保存');
   assert.match(toasts.at(-1),/部署选项已保存，需重新部署/);
   assert.ok(texts(tree).includes('部署选项需重新部署'));
   await press('恢复默认');
   assert.match(toasts.at(-1),/已清除自定义设置.*运行中的部署选项仍沿用原值/);
   assert.ok(texts(tree).includes('部署选项已生效'));
 }finally{
   await renderer.act(async()=>tree.unmount());
 }
});
