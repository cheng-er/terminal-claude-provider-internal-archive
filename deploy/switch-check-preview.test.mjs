import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {scratchBase} from './test-support.mjs';

const script=process.env.SWITCH_CHECK_PREVIEW??'D:/CCSwitch/RemoteAgent/jobs/collab-hardening-1101/m6-native-1111/switch-1115/check-preview.mjs';
const install='D:\\CCSwitch\\RemoteAgent\\terminal-chat';
const events=[['SessionStart','command'],['UserPromptSubmit','command'],['SessionEnd','command'],['MessageDisplay','http'],['Stop','http'],['StopFailure','http']];
function preview({remove=true,steps=true}={}){
  const p={
    phase:'preview',dryRun:true,reviewHash:'0123456789abcdef0123456789abcdef',
    steps:['suspend-owned-hooks','stop-verified-coordinator','lease-and-consistent-state-backup','replace-code-and-vendor','issue-365-day-TLS','migrate-runtime','write-provider-and-plugin',...(remove&&steps?['remove-global-hooks']:[]),'supersede-legacy-manifest','offline-verify'],
    targets:{
      codeFiles:Array.from({length:307},(_,i)=>({file:install+'\\file-'+String(i).padStart(3,'0')+'.mjs',sha256:'a'.repeat(64)})),
      plugin:{source:'directory',path:install+'\\provider',enabled:true},
      hooks:Object.fromEntries(['SessionStart','UserPromptSubmit','SessionEnd'].map(e=>[e,`"C:\\Program Files\\nodejs\\node.exe" "${install}\\hook\\register.mjs" --runtime "D:\\CCSwitch\\RemoteAgent\\terminal-chat-state\\terminal-chat-registry\\terminal-chat-runtime.json" --terminal-chat-owned-v1`])),
      manifest:{status:'superseded-by-m6-d1'},
      runtime:{nativeMcpHttpsPort:18470,paseoInstallRoot:'C:\\Program Files\\Paseo',claudePath:'C:\\Program Files\\nodejs\\node_global\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe',nativeMcpExistingServerNames:[],nativeMcpPrivateRoot:'D:\\CCSwitch\\RemoteAgent\\terminal-chat-private',hookPort:18468},
      provider:{command:['node','bridge.mjs']}
    },
    processes:[]
  };
  if(remove)p.targets.globalHooks={option:'remove',state:'present',entries:events.map(([event,type])=>({event,type,basis:'x',present:true,sha256:'b'.repeat(64)}))};
  return p;
}
function run(p,args=[]){
  fs.mkdirSync(scratchBase,{recursive:true});
  const root=fs.mkdtempSync(path.join(scratchBase,'check-preview-'));
  const file=path.join(root,'preview.json');fs.writeFileSync(file,JSON.stringify(p));
  try{return spawnSync(process.execPath,[script,file,...args],{encoding:'utf8',windowsHide:true});}
  finally{fs.rmSync(root,{recursive:true,force:true});}
}
const has=fs.existsSync(script);
test('check-preview remove 正例：显式 --expect remove 全部通过',{skip:!has},()=>{
  const result=run(preview(),['--expect','remove']);assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/全部 OK/);
});
test('check-preview remove 反例：缺 globalHooks 不放行',{skip:!has},()=>{
  const p=preview();delete p.targets.globalHooks;const result=run(p,['--expect','remove']);assert.equal(result.status,1);assert.match(result.stdout,/NG/);
});
test('check-preview remove 反例：keep 预览混进来不放行',{skip:!has},()=>{
  const result=run(preview({remove:false}),['--expect','remove']);assert.equal(result.status,1);assert.match(result.stdout,/NG/);
});
test('check-preview remove 反例：少一个事件不放行',{skip:!has},()=>{
  const p=preview();p.targets.globalHooks.entries=p.targets.globalHooks.entries.filter(x=>x.event!=='Stop');const result=run(p,['--expect','remove']);assert.equal(result.status,1);assert.match(result.stdout,/NG/);
});
test('check-preview remove 反例：哈希格式不对不放行',{skip:!has},()=>{
  const p=preview();p.targets.globalHooks.entries[0].sha256='not-a-sha';const result=run(p,['--expect','remove']);assert.equal(result.status,1);assert.match(result.stdout,/NG/);
});
test('check-preview remove 反例：steps 缺 remove-global-hooks 不放行',{skip:!has},()=>{
  const result=run(preview({remove:true,steps:false}),['--expect','remove']);assert.equal(result.status,1);assert.match(result.stdout,/NG/);
});
test('check-preview remove 反例：runtime hookPort 不是切换前值不放行',{skip:!has},()=>{
  const p=preview();p.targets.runtime.hookPort=18469;const result=run(p,['--expect','remove']);assert.equal(result.status,1);assert.match(result.stdout,/NG/);
});
test('check-preview 未声明期望模式时 remove 预览不放行',{skip:!has},()=>{
  const result=run(preview());assert.equal(result.status,1);assert.match(result.stdout,/期望模式|NG/);
});
test('check-preview keep 正例与旧调用兼容',{skip:!has},()=>{
  for(const args of [['--expect','keep'],[]]){
    const result=run(preview({remove:false}),args);assert.equal(result.status,0,result.stdout+result.stderr);assert.match(result.stdout,/全部 OK/);
  }
});
