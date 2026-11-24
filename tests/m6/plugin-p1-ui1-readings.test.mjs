import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(new URL('../../deploy/plugin-p1/package.json',import.meta.url));
registerHooks({resolve(spec,context,next) {
  if (spec==='zod' || spec==='@getpaseo/plugin') return {url:pathToFileURL(require.resolve(spec)).href,shortCircuit:true};
  return next(spec,context);
}});
const readings = () => import('../../stage/terminal-chat/server/admin-readings.mjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui1-readings-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const registry = path.join(root,'registry');
  fs.mkdirSync(path.join(registry,'managed'),{recursive:true});
  const put = (file, value) => fs.writeFileSync(file,JSON.stringify(value));
  const exe = path.join(root,'claude.exe');
  fs.writeFileSync(exe,'fixture');
  put(path.join(root,'package.json'),{name:'@anthropic-ai/claude-code',version:'2.1.331'});
  const runtimeFile = path.join(registry,'terminal-chat-runtime.json');
  put(runtimeFile,{claudePath:exe,claudeMinVersion:'2.1.323'});
  put(path.join(root,'terminal-chat-activation.json'),{v:1,kind:'terminal-chat-activation',commit:'f'.repeat(40),committedAt:42,registry,installPath:root});
  const since = Date.now()-30000;
  put(path.join(registry,'coordinator.lock'),{pid:process.pid,token:'fixture',startedAt:new Date(since).toISOString()});
  put(path.join(registry,'bindings.json'),{v:1,bindings:{t:{managed:true,archived:false}}});
  put(path.join(registry,'managed','terminal-a.json'),{acpSessionId:'terminal-a',state:'running',agentId:'a',runId:'r',terminalId:'t',workspaceId:'w'});
  put(path.join(registry,'t.json'),{v:1,ended:false,terminalId:'t',runId:'r',managedAgentId:'a',managedSessionId:'terminal-a',workspaceId:'w'});
  return {root,registry,exe,put,since,trusted:{registry,runtimeFile,pluginRoot:root,protectedRoots:[path.join(root,'private'),registry,root]}};
}

test('真实活动记录、心跳及本次激活记录生成只读概览', async t=>{
  const {collectOverview}=await readings();
  const {trusted,since}=fixture(t);
  const view=await collectOverview(trusted,'0.16.2',true);
  assert.equal(view.status,'ok');
  assert.deepEqual(view.reasons,[]);
  assert.deepEqual(view.claude,{version:'2.1.331',usable:true});
  assert.deepEqual(view.service,{running:true,since});
  assert.deepEqual(view.sessions,{running:1});
  assert.deepEqual(view.plugin,{commit:'f'.repeat(40),installedAt:42});
  assert.deepEqual(view.paseo,{version:'0.16.2',tested:true});
  const changed=await collectOverview(trusted,'0.17.4',true);
  assert.equal(changed.status,'attention');
  assert.deepEqual(changed.reasons,['PASEO_UNTESTED']);
});

test('失效租约、归档记录和最低版本均按现有记录判断', async t=>{
  const {collectOverview}=await readings();
  const {root,registry,exe,put,trusted}=fixture(t);
  const stale = new Date(Date.now()-60000);
  fs.utimesSync(path.join(registry,'coordinator.lock'),stale,stale);
  put(path.join(registry,'bindings.json'),{v:1,bindings:{t:{managed:true,archived:true}}});
  put(trusted.runtimeFile,{claudePath:exe,claudeMinVersion:'2.1.340'});
  fs.unlinkSync(path.join(root,'terminal-chat-activation.json'));
  const before=fs.readFileSync(trusted.runtimeFile);
  const result=await collectOverview(trusted,null,false);
  assert.equal(result.status,'unavailable');
  assert.deepEqual(new Set(result.reasons),new Set(['CLAUDE_UNUSABLE','SERVICE_DOWN','PROVIDER_UNAVAILABLE','PASEO_UNTESTED']));
  assert.deepEqual(result.sessions,{running:0});
  assert.deepEqual(result.service,{running:false,since:null});
  assert.deepEqual(result.plugin,{commit:null,installedAt:null});
  assert.equal(result.paseo.version,null);
  assert.deepEqual(fs.readFileSync(trusted.runtimeFile),before);
});

test('读取所选 PATH 候选的文件或包版本，拒绝非候选路径', async t=>{
  const {candidateVersion}=await readings();
  const {exe,root}=fixture(t);
  assert.deepEqual(candidateVersion(exe,[root],[]),{version:'2.1.331',reason:null});
  assert.deepEqual(candidateVersion(exe,[],[]),{version:null,reason:'VERSION_UNAVAILABLE'});
  assert.deepEqual(candidateVersion(exe,[root],[root]),{version:null,reason:'VERSION_UNAVAILABLE'});
});

test('原 Claude 版本导出与服务器导出指向同一实现', async ()=>{
  const legacy=await import('../../stage/terminal-chat/claude-version.mjs');
  const moved=await import('../../stage/terminal-chat/server/claude-version.mjs');
  assert.equal(legacy.readClaudeFileVersion,moved.readClaudeFileVersion);
  assert.equal(legacy.readClaudePackageVersion,moved.readClaudePackageVersion);
});
