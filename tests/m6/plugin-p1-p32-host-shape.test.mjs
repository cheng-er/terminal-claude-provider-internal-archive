import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const repo=path.resolve(import.meta.dirname,'../..'), stage=path.join(repo,'stage/terminal-chat');
const depRoot=process.env.P32_PLUGIN_ROOT ?? path.join(repo,'deploy/plugin-p1');
const req=createRequire(path.join(depRoot,'package.json'));
const local=createRequire(path.join(repo,'deploy/plugin-p1/package.json'));
const ts=local('typescript');
const external=['@getpaseo/plugin','@getpaseo/plugin/server','@getpaseo/plugin/server/provider',
  '@getpaseo/plugin/server/usage','@getpaseo/plugin/server/acp','@getpaseo/plugin/client',
  '@getpaseo/plugin/client/ui','@getpaseo/plugin/client/react-native','@tanstack/react-query',
  'react','react/jsx-runtime','react-native','zod'];
const Modal=Object.assign(()=>null,{Content:()=>null});
const UI_0174=['Modal','copyText','useToast','Icon','SettingsSection','SettingsCard','SettingsInput','SettingsSwitch'];
const factories=[];
const host={
  '@getpaseo/plugin':req('@getpaseo/plugin'),
  '@getpaseo/plugin/server':{},'@getpaseo/plugin/server/provider':{},'@getpaseo/plugin/server/usage':{},'@getpaseo/plugin/server/acp':{},
  '@getpaseo/plugin/client':{useRpc:()=>async()=>({})},
  '@getpaseo/plugin/client/ui':{Modal,copyText:async()=>{},useToast:()=>({show(){}}),Icon:()=>null,SettingsSection:()=>null,SettingsCard:()=>null,SettingsInput:()=>null,SettingsSwitch:()=>null},
  '@getpaseo/plugin/client/react-native':{},'@tanstack/react-query':{},
  react:{Component:class {},Suspense:"Suspense",lazy:factory=>{factories.push(factory);return ()=>null;},useState(){},useEffect(){},useRef(){},useCallback(){},useMemo(){}},
  'react/jsx-runtime':{jsx(){},jsxs(){},Fragment:'Fragment'},
  'react-native':{ActivityIndicator:'ActivityIndicator',Image:'Image',View:'View',Text:'Text',Pressable:'Pressable',ScrollView:'ScrollView',TextInput:'TextInput',Modal:'Modal',Clipboard:{}},
  zod:req('zod'),
};
if(process.env.P32_SHAPE_MUTATE==='useRpc')delete host['@getpaseo/plugin/client'].useRpc;

test('bundle externals and host stubs match and imported host exports exist',async()=>{
  assert.deepEqual(Object.keys(host).sort(),[...external].sort());
  const sourceFiles=[path.join(stage,'index.client.tsx'),...fs.readdirSync(path.join(stage,'client')).filter(f=>/\.tsx?$/.test(f)).map(f=>path.join(stage,'client',f))];
  for(const file of sourceFiles){
    const source=ts.createSourceFile(file,fs.readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
    for(const statement of source.statements){
      if(!ts.isImportDeclaration(statement)||!statement.importClause||statement.importClause.isTypeOnly)continue;
      const spec=statement.moduleSpecifier.text, named=statement.importClause.namedBindings;
      if(!Object.hasOwn(host,spec)||!named||!ts.isNamedImports(named))continue;
      for(const part of named.elements){
        if(part.isTypeOnly)continue;
        const name=(part.propertyName??part.name).text;
        assert.ok(Object.hasOwn(host[spec],name),`${path.basename(file)} ${spec} missing ${name}`);
      }
    }
  }
  assert.equal(typeof host['@getpaseo/plugin/client/ui'].Modal.Content,'function');
  assert.deepEqual(Object.keys(host['@getpaseo/plugin/client/ui']),UI_0174);
  let loaded;
  if(process.env.P32_PLUGIN_ROOT){
    const {build}=req('esbuild');
    const built=await build({entryPoints:[path.join(stage,'index.client.tsx')],bundle:true,format:'cjs',jsx:'automatic',platform:'neutral',target:'es2020',mainFields:['module','main'],external,write:false,metafile:true,logLevel:'silent'});
    for(const output of Object.values(built.metafile.outputs))for(const item of output.imports)if(item.external)assert.ok(Object.hasOwn(host,item.path),item.path);
    const code='(function(require){const module={exports:{}};const exports=module.exports;'+built.outputFiles[0].text+';return module.exports;})';
    loaded=vm.runInThisContext(code)(name=>{assert.ok(Object.hasOwn(host,name),name);return host[name];});
    console.log('host-shape: verified esbuild client bundle');
  } else {
    const cache=new Map();
    const load=file=>{
      if(cache.has(file))return cache.get(file).exports;
      const module={exports:{}};cache.set(file,module);
      const source=fs.readFileSync(file,'utf8');
      const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
      vm.runInThisContext('(function(module,exports,require){'+code+'\n})')(module,module.exports,name=>{
        if(Object.hasOwn(host,name))return host[name];
        assert.ok(name.startsWith('.'),name);
        const base=path.resolve(path.dirname(file),name);
        const resolved=[base,base+'.ts',base+'.tsx',base+'.js',base+'.mjs'].find(candidate=>fs.existsSync(candidate)&&fs.statSync(candidate).isFile());
        assert.ok(resolved,name);return load(resolved);
      });
      return module.exports;
    };
    loaded=load(path.join(stage,'index.client.tsx'));
    console.log('host-shape: verified source graph; set P32_PLUGIN_ROOT for esbuild bundle verification');
  }
  const registered=[],opened=[];let command;
  const release=loaded.default({addSettingsScreen(value){registered.push(value);return ()=>{};},addCommandCenterItem(value){command=value;return ()=>{};}});
  assert.deepEqual(registered.map(value=>[value.id,value.title]),[
    ['terminal-claude-status','状态与会话'],['terminal-claude-settings','设置'],['terminal-claude-cleanup','清理与维护'],['terminal-claude-versions','版本与更新'],
  ]);
  for(const value of registered)assert.equal(typeof value.Component,'function',value.id);
  assert.equal(typeof registered[0].icon.svg,'string');
  command.onSelect({openSettings:id=>opened.push(id)});
  assert.deepEqual(opened,['terminal-claude-status']);
  assert.equal(typeof release,'function');release();
  assert.equal(factories.length,4);
  const screens=await Promise.all(factories.map(factory=>factory()));
  for(const screen of screens)assert.equal(typeof screen.default,'function');
});
