import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {fixture,options,repo} from './test-support.mjs';
import * as m from './engine.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const commandEvents=['SessionStart','UserPromptSubmit','SessionEnd'];
const httpEvents=['MessageDisplay','Stop','StopFailure'];
const otherEvents=['Notification','PermissionRequest','PreToolUse','PostToolUse','SubagentStart','SubagentStop','TeammateIdle','PostToolUseFailure','PostCompact','Elicitation','ElicitationResult','PostToolBatch'];
const ownedCommand=s=>`"${process.execPath}" "${path.join(s.install,'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
const httpHook=(port,event)=>({type:'http',url:`http://127.0.0.1:${port}/terminal-chat/${event}`,headers:{'X-Paseo-Terminal-Id':'$PASEO_TERMINAL_ID'},allowedEnvVars:['PASEO_TERMINAL_ID'],timeout:1});
const ownedLike=h=>h?.type==='command'&&(h.command??'').includes('--terminal-chat-owned-v1')||h?.type==='http'&&/\/terminal-chat\//.test(h.url??'');

function settingsFor(s,owned){
  const port=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  const command={type:'command',command:ownedCommand(s),timeout:1};
  const hooks={
    SessionStart:[{hooks:[...(owned?[command]:[])]},{hooks:[{type:'command',command:'echo ss-other',timeout:1}]}],
    UserPromptSubmit:[{hooks:[...(owned?[command]:[]),{type:'command',command:'echo ups-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo ups-2',timeout:1}]}],
    SessionEnd:[{hooks:[...(owned?[command]:[]),{type:'command',command:'echo se-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo se-2',timeout:1}]}],
    MessageDisplay:owned?[{hooks:[httpHook(port,'MessageDisplay')]}]:[],
    Stop:[...(owned?[{hooks:[httpHook(port,'Stop')]}]:[]),{hooks:[{type:'command',command:'echo stop-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo stop-2',timeout:1}]}],
    StopFailure:[...(owned?[{hooks:[httpHook(port,'StopFailure')]}]:[]),{hooks:[{type:'command',command:'echo sf-other',timeout:1}]},{matcher:'',hooks:[{type:'command',command:'echo sf-2',timeout:1}]}],
    Notification:[{matcher:'permission_prompt',hooks:[{type:'command',command:'echo notify',timeout:1}]}],
    PermissionRequest:[{hooks:[{type:'command',command:'echo perm-1',timeout:1}]},{hooks:[{type:'command',command:'echo perm-2',timeout:1}]}],
    PreToolUse:[{matcher:'AskUserQuestion',hooks:[{type:'command',command:'echo pre-1',timeout:1}]},{hooks:[{type:'command',command:'echo pre-2',timeout:1}]}],
    PostToolUse:[{hooks:[{type:'command',command:'echo post-1',timeout:1}]},{hooks:[{type:'command',command:'echo post-2',timeout:1}]}],
    SubagentStart:[{hooks:[{type:'command',command:'echo sub-start',timeout:1}]}],
    SubagentStop:[{hooks:[{type:'command',command:'echo sub-stop',timeout:1}]}],
    TeammateIdle:[{hooks:[{type:'command',command:'echo idle',timeout:1}]}],
    PostToolUseFailure:[{hooks:[{type:'command',command:'echo post-failure',timeout:1}]}],
    PostCompact:[{hooks:[{type:'command',command:'echo compact',timeout:1}]}],
    Elicitation:[{hooks:[{type:'command',command:'echo elicitation',timeout:1}]}],
    ElicitationResult:[{hooks:[{type:'command',command:'echo elicitation-result',timeout:1}]}],
    PostToolBatch:[{hooks:[{type:'command',command:'echo batch',timeout:1}]}]
  };
  for(const event of Object.keys(hooks))if(!hooks[event].length)delete hooks[event];
  return {env:{KEEP:'settings-secret-sentinel'},model:'claude-opus-5-5',hooks,subagentPromptCacheTtl:1,theme:'dark',untouched:{keep:true}};
}
function writeSettings(s,owned=true){fs.writeFileSync(s.settings,JSON.stringify(settingsFor(s,owned)));return fs.readFileSync(s.settings);}
function parsedSettings(s){return JSON.parse(fs.readFileSync(s.settings,'utf8'));}
function flattened(settings,owned){const out=[];for(const [event,groups]of Object.entries(settings.hooks??{}))for(const group of groups){const {hooks,...scope}=group;for(const hook of hooks)if(ownedLike(hook)===owned)out.push({event,scope,hook});}return out;}
function withoutHooks(settings){const {hooks,...rest}=settings;return rest;}
function assertNoEmptyGroups(settings){for(const [event,groups]of Object.entries(settings.hooks??{}))for(const group of groups)assert.ok(group.hooks.length>0,`${event} has an empty group`);}

test('缺省不带 globalHooks 时与 d5e11f8 一致：三条 command 留在全局，http 不动',async t=>{
  const s=fixture(t);const original=writeSettings(s,true),before=parsedSettings(s),oldHookPort=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  await m.preflight(s,options);const p=await m.preview(s,options);
  assert.equal(p.targets.globalHooks,undefined);
  assert.deepEqual(Object.keys(p.targets.hooks).sort(),[...commandEvents].sort());
  await m.apply(s,{...options,reviewHash:p.reviewHash});
  const after=parsedSettings(s);
  assert.equal(flattened(after,true).length,6);
  assert.equal(flattened(after,false).length,24);
  assert.deepEqual(flattened(after,false),flattened(before,false));
  const runtime=JSON.parse(fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json'),'utf8'));
  assert.equal(runtime.hookPort,oldHookPort);
  assert.equal((await m.verify(s,options)).ok,true);
  const r=await m.rollback(s,options);await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),original);
});

test('globalHooks=remove 移除 6 条并保留 24 条、hookPort、verify 和原字节回退',async t=>{
  const s=fixture(t);const original=writeSettings(s,true),before=parsedSettings(s),oldHookPort=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8')).hookPort;
  s.globalHooks='remove';
  const pf=await m.preflight(s,options);assert.equal(pf.ok,true);
  const p=await m.preview(s,options);
  assert.equal(p.targets.globalHooks.option,'remove');assert.equal(p.targets.globalHooks.entries.length,6);
  for(const event of commandEvents){
    const entry=p.targets.globalHooks.entries.find(x=>x.event===event);
    assert.equal(entry.type,'command');assert.match(entry.basis,/--terminal-chat-owned-v1/);assert.match(entry.sha256,/^[a-f0-9]{64}$/);
  }
  for(const event of httpEvents){
    const entry=p.targets.globalHooks.entries.find(x=>x.event===event);
    assert.equal(entry.type,'http');assert.match(entry.basis,/terminal-chat/);assert.match(entry.sha256,/^[a-f0-9]{64}$/);
    const originalHook=before.hooks[event].flatMap(g=>g.hooks).find(h=>ownedLike(h));
    assert.equal(entry.sha256,sha(Buffer.from(JSON.stringify(originalHook))));
  }
  await m.apply(s,{...options,reviewHash:p.reviewHash});
  const after=parsedSettings(s);
  assert.equal(flattened(after,true).length,0);
  assert.equal(flattened(after,false).length,24);
  assert.deepEqual(flattened(after,false),flattened(before,false));
  assert.deepEqual(withoutHooks(after),withoutHooks(before));
  assert.equal(after.hooks.MessageDisplay,undefined);
  assert.equal(after.hooks.Stop.length,2);assert.equal(after.hooks.StopFailure.length,2);
  assertNoEmptyGroups(after);
  assert.deepEqual(Object.keys(after.hooks),Object.keys(before.hooks).filter(e=>after.hooks[e]));
  const runtime=JSON.parse(fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json'),'utf8'));
  assert.equal(runtime.hookPort,oldHookPort);
  const v=await m.verify(s,options);assert.equal(v.ok,true);assert.equal(v.globalHooks.privateHookSettings,true);
  const r=await m.rollback(s,options);await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),original);
  assert.equal(flattened(parsedSettings(s),true).length,6);
});

test('globalHooks=remove 对缺失、篡改、重复和未知选项阻断',async t=>{
  const cases=[
    ['缺失一条 http',s=>{const st=parsedSettings(s);st.hooks.MessageDisplay=[];fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOKS_INCOMPLETE'],
    ['缺失一条 command',s=>{const st=parsedSettings(s);st.hooks.SessionStart=st.hooks.SessionStart.slice(1);fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOKS_INCOMPLETE'],
    ['command 被改 timeout',s=>{const st=parsedSettings(s);st.hooks.SessionStart[0].hooks[0].timeout=2;fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOK_MODIFIED'],
    ['http 端口被改',s=>{const st=parsedSettings(s);st.hooks.MessageDisplay[0].hooks[0].url=st.hooks.MessageDisplay[0].hooks[0].url.replace(/:\d+\//,':28469/');fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOK_MODIFIED'],
    ['http header 被改',s=>{const st=parsedSettings(s);st.hooks.Stop[0].hooks[0].headers['X-Paseo-Terminal-Id']='changed';fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOK_MODIFIED'],
    ['重复 command 条目',s=>{const st=parsedSettings(s);st.hooks.SessionStart[0].hooks.push(structuredClone(st.hooks.SessionStart[0].hooks[0]));fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOK_DUPLICATE'],
    ['owned 条目出现在未知事件',s=>{const st=parsedSettings(s);st.hooks.Notification[0].hooks.push({type:'command',command:ownedCommand(s),timeout:1});fs.writeFileSync(s.settings,JSON.stringify(st));},'GLOBAL_HOOK_MODIFIED'],
    ['runtime hookPort 被改',s=>{const rt=JSON.parse(fs.readFileSync(s.oldRuntime,'utf8'));rt.hookPort+=1;fs.writeFileSync(s.oldRuntime,JSON.stringify(rt));},'GLOBAL_HOOK_MODIFIED']
  ];
  for(const [name,mutate,code]of cases)await t.test(name,async tt=>{
    const s=fixture(tt);writeSettings(s,true);s.globalHooks='remove';mutate(s);
    await assert.rejects(m.preflight(s,options),{code});
  });
  const s=fixture(t);writeSettings(s,true);s.globalHooks='off';assert.throws(()=>m.validate(s,options),/GLOBAL_HOOK_OPTION_INVALID/);
});

test('上一周期已移除全部 6 条时，remove 模式再部署与回退保持原字节',async t=>{
  const s=fixture(t);const original=writeSettings(s,false),before=parsedSettings(s);s.globalHooks='remove';
  assert.equal(flattened(before,true).length,0);
  assert.equal(flattened(before,false).length,24);
  const pf=await m.preflight(s,options);assert.equal(pf.ok,true);
  const p=await m.preview(s,options);
  assert.equal(p.targets.globalHooks.state,'absent');
  assert.equal(p.targets.globalHooks.entries.length,6);
  assert.ok(p.targets.globalHooks.entries.every(x=>x.present===false&&x.sha256===null));
  await m.apply(s,{...options,reviewHash:p.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),original);
  assert.equal((await m.verify(s,options)).ok,true);
  const r=await m.rollback(s,options);await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash});
  assert.deepEqual(fs.readFileSync(s.settings),original);
  const plain=fixture(t);writeSettings(plain,false);
  await assert.rejects(m.preflight(plain,options),/OWNED_HOOK_MISMATCH/);
});

test('verify -Online 与离线 verify 都不把全局钩子存在当成功条件',async t=>{
  const s=fixture(t);writeSettings(s,true);s.globalHooks='remove';
  await m.preflight(s,options);const p=await m.preview(s,options);await m.apply(s,{...options,reviewHash:p.reviewHash});
  const port=JSON.parse(fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json'),'utf8')).hookPort;
  const st=parsedSettings(s);st.hooks.MessageDisplay=[{hooks:[httpHook(port,'MessageDisplay')]}];fs.writeFileSync(s.settings,JSON.stringify(st));
  await assert.rejects(m.verify(s,{...options,online:true}),/GLOBAL_HOOKS_INCOMPLETE|GLOBAL_HOOK_MODIFIED/);
  await assert.rejects(m.verify(s,options),/VERIFY_FILE_CHANGED/);
});

test('remove 后 rollback 保留无关编辑并恢复六条 owned 钩子',async t=>{
  const s=fixture(t);const original=writeSettings(s,true),before=parsedSettings(s);s.globalHooks='remove';
  await m.preflight(s,options);const p=await m.preview(s,options);await m.apply(s,{...options,reviewHash:p.reviewHash});
  const st=parsedSettings(s);st.theme='edited-after-apply';st.hooks.SessionStart[0].hooks.push({type:'command',command:'echo keep',timeout:1});fs.writeFileSync(s.settings,JSON.stringify(st));
  const r=await m.rollback(s,options);await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash});
  const after=parsedSettings(s);
  assert.equal(after.theme,'edited-after-apply');
  assert.ok(after.hooks.SessionStart.flatMap(g=>g.hooks).some(h=>h.command==='echo keep'));
  assert.equal(flattened(after,true).length,6);
  assert.equal(flattened(after,false).length,25);
  const owned=flattened(after,true);
  for(const row of owned)assert.ok(flattened(before,true).some(x=>JSON.stringify(x)===JSON.stringify(row)),'restored owned hook must match the original');
});

test('remove 后 renew-tls 仍可运行且不改动已移除的全局 settings',async t=>{
  const s=fixture(t);writeSettings(s,true);s.globalHooks='remove';
  await m.preflight(s,options);const p=await m.preview(s,options);await m.apply(s,{...options,reviewHash:p.reviewHash});
  const settings=fs.readFileSync(s.settings),runtimeFile=path.join(s.registry,'terminal-chat-runtime.json'),before=fs.readFileSync(runtimeFile);
  const preview=await m.renewTls(s,options);await m.renewTls(s,{...options,apply:true,reviewHash:preview.reviewHash});
  assert.notDeepEqual(JSON.parse(fs.readFileSync(runtimeFile)).nativeMcpTlsRef,JSON.parse(before).nativeMcpTlsRef);
  assert.deepEqual(fs.readFileSync(s.settings),settings);
  assert.equal((await m.verify(s,options)).ok,true);
});

async function legacyEngine(root){
  const deploy=path.join(root,'legacy-deploy'),artifacts=path.join(root,'artifacts/m6/integrated-ebb9');
  let source;try{source=execFileSync('git',['-C',repo,'show','d5e11f8cab6ea86d81f279fc9e7ca0ab5c988811:deploy/engine.mjs'],{encoding:'utf8'});}catch{return null;}
  fs.mkdirSync(deploy,{recursive:true});fs.mkdirSync(artifacts,{recursive:true});
  fs.writeFileSync(path.join(deploy,'engine.mjs'),source);
  for(const file of ['platform.mjs','candidate-manifest.json'])fs.copyFileSync(path.join(repo,'deploy',file),path.join(deploy,file));
  fs.copyFileSync(path.join(repo,'artifacts/m6/integrated-ebb9/reviewed-cli.json'),path.join(artifacts,'reviewed-cli.json'));
  return import(pathToFileURL(path.join(deploy,'engine.mjs')).href+'?legacy=1');
}
test('缺省不带 globalHooks 时 preflight/preview 输出与 d5e11f8 完全相同',async t=>{
  const s=fixture(t);writeSettings(s,true);
  const legacy=await legacyEngine(s.rehearsalRoot);if(!legacy){t.skip('git baseline unavailable');return;}
  await legacy.preflight(s,options);const oldPreview=await legacy.preview(s,options);
  const oldPreflight=JSON.parse(fs.readFileSync(path.join(s.evidence,'preflight.json'),'utf8'));
  await m.preflight(s,options);const newPreview=await m.preview(s,options);
  const newPreflight=JSON.parse(fs.readFileSync(path.join(s.evidence,'preflight.json'),'utf8'));
  assert.deepEqual(newPreflight,oldPreflight);
  assert.deepEqual(newPreview,oldPreview);
  assert.equal(newPreview.targets.globalHooks,undefined);
});
test('缺省不带 globalHooks 时 apply 结果与 d5e11f8 一致',async t=>{
  const a=fixture(t),b=fixture(t);writeSettings(a,true);writeSettings(b,true);
  const legacy=await legacyEngine(a.rehearsalRoot);if(!legacy){t.skip('git baseline unavailable');return;}
  for(const [engine,s]of [[legacy,a],[m,b]]){await engine.preflight(s,options);const p=await engine.preview(s,options);await engine.apply(s,{...options,reviewHash:p.reviewHash});}
  const remap=(value,root)=>typeof value==='string'?value.replaceAll(root,'<ROOT>'):Array.isArray(value)?value.map(v=>remap(v,root)):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([k,v])=>[k,remap(v,root)])):value;
  const norm=(value,root)=>remap(value,root);
  assert.deepEqual(norm(JSON.parse(fs.readFileSync(b.settings,'utf8')),b.rehearsalRoot),norm(JSON.parse(fs.readFileSync(a.settings,'utf8')),a.rehearsalRoot));
  assert.deepEqual(norm(JSON.parse(fs.readFileSync(b.config,'utf8')),b.rehearsalRoot),norm(JSON.parse(fs.readFileSync(a.config,'utf8')),a.rehearsalRoot));
  const manifest=(file,root)=>{const value=norm(JSON.parse(fs.readFileSync(file,'utf8')),root);delete value.predecessorSha256;return value;};
  assert.deepEqual(manifest(b.legacyManifest,b.rehearsalRoot),manifest(a.legacyManifest,a.rehearsalRoot));
  const runtime=root=>{const r=norm(JSON.parse(fs.readFileSync(path.join(root,'registry/terminal-chat-runtime.json'),'utf8')),root);delete r.nativeMcpTlsRef;delete r.nativeMcpTlsVerification;return r;};
  assert.deepEqual(runtime(b.rehearsalRoot),runtime(a.rehearsalRoot));
  const txA=JSON.parse(fs.readFileSync(path.join(a.evidence,'transaction.json'),'utf8')),txB=JSON.parse(fs.readFileSync(path.join(b.evidence,'transaction.json'),'utf8'));
  assert.deepEqual(txB.ops.map(x=>x.label),txA.ops.map(x=>x.label));
  assert.equal('globalHooks'in txB,false);assert.equal('globalHooks'in txA,false);
  assert.deepEqual(m.tree(b.install),m.tree(b.source));assert.deepEqual(m.tree(a.install),m.tree(a.source));
});
