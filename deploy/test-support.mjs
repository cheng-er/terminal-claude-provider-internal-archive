import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {loadReviewedRegistry, relocateReviewedCli, resolveReviewedHost} from './reviewed-paseo.mjs';
export const repo=path.resolve(import.meta.dirname,'..');
export const scratchBase=path.resolve(process.env.M6_D1_TEST_SCRATCH ?? 'D:/CCSwitch/tmp/m6-d1');
export const fixedRegistryDir=path.join(import.meta.dirname,'test-fixtures','reviewed-host','registry');
export function makeReviewedHost(root,version='0.17.4'){
  const paseoInstallRoot=path.join(root,'paseo-host'),registryDir=path.join(root,'test-reviewed-registry');
  fs.cpSync(path.join(path.dirname(fixedRegistryDir),version),paseoInstallRoot,{recursive:true});
  fs.mkdirSync(registryDir,{recursive:true});
  for(const entry of loadReviewedRegistry({registryDir:fixedRegistryDir})){
    entry.cli=relocateReviewedCli(entry.cli,paseoInstallRoot,root);
    fs.writeFileSync(path.join(registryDir,entry.version+'.json'),JSON.stringify(entry,null,2)+'\n');
  }
  return {paseoInstallRoot,registryDir};
}
export const reviewedHostOptions=spec=>({registryDir:path.join(spec.rehearsalRoot,'test-reviewed-registry')});
// The tested deploy command must still reject a Paseo shell; only the test
// process removes inherited product environment before creating children.
for(const key of Object.keys(process.env))if(/^(PASEO_|TERMINAL_CHAT_|CLAUDE_)/i.test(key))delete process.env[key];
export function ownRoot(t){
  const root=path.join(scratchBase,randomUUID()),owner=randomUUID();fs.mkdirSync(root,{recursive:true});
  fs.writeFileSync(path.join(root,'.m6-d1-test-owner'),owner,{flag:'wx'});
  t.after(()=>{
    const resolved=fs.realpathSync(root);
    if(path.dirname(resolved).toLowerCase()!==scratchBase.toLowerCase()||fs.lstatSync(root).isSymbolicLink()||fs.readFileSync(path.join(root,'.m6-d1-test-owner'),'utf8')!==owner)throw Error('UNSAFE_TEST_CLEANUP');
    fs.rmSync(resolved,{recursive:true,force:true});
    if(fs.existsSync(root))throw Error('TEST_CLEANUP_FAILED');
  });return root;
}
export async function copyTree(src,dst){
  const dirs=[],files=[];
  function scan(curSrc,curDst){
    const dirStat=fs.lstatSync(curSrc);
    if(dirStat.isSymbolicLink()||!dirStat.isDirectory())throw Error('UNSAFE_COPY_TREE_ENTRY');
    dirs.push(curDst);
    for(const entry of fs.readdirSync(curSrc,{withFileTypes:true})){
      const s=path.join(curSrc,entry.name),d=path.join(curDst,entry.name);
      if(entry.isSymbolicLink())throw Error('UNSAFE_COPY_TREE_ENTRY');
      const st=fs.lstatSync(s);
      if(st.isSymbolicLink())throw Error('UNSAFE_COPY_TREE_ENTRY');
      if(st.isDirectory())scan(s,d);
      else if(st.isFile())files.push([s,d]);
      else throw Error('UNSAFE_COPY_TREE_ENTRY');
    }
  }
  scan(src,dst);
  for(const dir of dirs)fs.mkdirSync(dir,{recursive:true});
  for(let i=0;i<files.length;i+=32){
    const settled=await Promise.allSettled(files.slice(i,i+32).map(([s,d])=>fs.promises.copyFile(s,d)));
    const failed=settled.find(row=>row.status==='rejected');
    if(failed)throw failed.reason;
  }
}
export function copyDeployWithRegistry(root,registryDir){
  const deploy=path.join(root,'deploy');
  fs.mkdirSync(deploy,{recursive:true});
  for(const name of fs.readdirSync(import.meta.dirname)){
    if((name.endsWith('.mjs')&&!name.endsWith('.test.mjs'))||['candidate-manifest.json','terminal-chat-deploy.ps1'].includes(name)){
      fs.copyFileSync(path.join(import.meta.dirname,name),path.join(deploy,name));
    }
  }
  fs.cpSync(path.join(import.meta.dirname,'maintenance'),path.join(deploy,'maintenance'),{recursive:true});
  fs.cpSync(path.join(repo,'stage','terminal-chat'),path.join(root,'stage','terminal-chat'),{recursive:true});
  fs.cpSync(registryDir,path.join(deploy,'reviewed-paseo'),{recursive:true});
  return deploy;
}
export const options={registryDir:fixedRegistryDir,rehearsal:true,existingServerNames:[],boundaries:{inventory:()=>[],ports:()=>({listening:[],reserved:[]})}};
export function fixture(t){
  const root=ownRoot(t),s=Object.fromEntries(['home','state','registry','install','backup','evidence','privateRoot'].map(k=>[k,path.join(root,k)]));
  for(const k of ['home','state','registry','install','evidence'])fs.mkdirSync(s[k],{recursive:true});
  Object.assign(s,{source:path.join(repo,'stage/terminal-chat'),oldRuntime:path.join(s.state,'terminal-chat-runtime.json'),settings:path.join(s.home,'settings.json'),config:path.join(s.home,'config.json'),legacyManifest:path.join(s.state,'backup-manifest.json'),reviewedCli:path.join(root,'reviewed-cli.json'),nodePath:process.execPath,claudePath:process.execPath,claudeMinVersion:'2.1.323',rehearsalRoot:root,paseoInstallRoot:makeReviewedHost(root).paseoInstallRoot});
  fs.writeFileSync(path.join(s.install,'bridge.mjs'),'old code\r\n');
  fs.writeFileSync(s.oldRuntime,JSON.stringify({registry:s.registry,url:'ws://127.0.0.1:29660/ws',hookPort:28468,managedEnabled:true,hiddenTerminal:true,claudePath:process.execPath}));
  const command=`"${process.execPath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`,provider={extends:'acp',command:[process.execPath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  fs.writeFileSync(s.settings,JSON.stringify({hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,[{hooks:[{type:'command',command,timeout:1}]}]]))}));
  fs.writeFileSync(s.config,JSON.stringify({daemon:{mcp:{injectIntoAgents:true}},agents:{providers:{'terminal-claude':provider}},plugins:{'better-paseo':{enabled:true}}}));
  fs.writeFileSync(s.legacyManifest,JSON.stringify({v:1,status:'active',targets:[s.settings,s.config,s.oldRuntime],owned:{command,provider}}));
  fs.writeFileSync(path.join(s.registry,'bindings.json'),JSON.stringify({v:1,bindings:{}}));
  const {entry}=resolveReviewedHost({paseoInstallRoot:s.paseoInstallRoot},reviewedHostOptions(s));
  fs.writeFileSync(s.reviewedCli,JSON.stringify(entry.cli,null,2)+'\n');
  return s;
}
