import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(new URL('../../deploy/plugin-p1/package.json',import.meta.url));
const urls=new Map(['zod','@getpaseo/plugin'].map(name=>[name,pathToFileURL(require.resolve(name)).href]));
registerHooks({resolve(spec,context,next) {
  if (urls.has(spec)) return {url:urls.get(spec),shortCircuit:true};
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
  const changed=await collectOverview(trusted,'0.19.0',true);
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
  assert.deepEqual(new Set(result.reasons),new Set(['CLAUDE_UNUSABLE','SERVICE_STATUS_UNAVAILABLE','PROVIDER_UNAVAILABLE','PASEO_UNTESTED']));
  assert.deepEqual(result.sessions,{running:0});
  assert.deepEqual(result.service,{running:null,since:null});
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

test('宿主注册的 overview 在真实临时文件上执行 status 并返回封闭模型', async t=>{
  const {registerAdminReadings}=await readings();
  const {trusted}=fixture(t);
  const registered=new Map();
  let checked=0;
  const provider={async status(){checked++;return {available:false,diagnostic:'private text'};}};
  const same=registerAdminReadings({handle(rpc,call){registered.set(rpc.name,call);}},()=>trusted,provider);
  assert.equal(same,provider);
  const view=await registered.get('overview')({});
  assert.equal(checked,1);
  assert.equal(view.sessions.running,1);
  assert.equal(view.reasons.includes('PROVIDER_UNAVAILABLE'),true);
  assert.equal(JSON.stringify(view).includes('private text'),false);
  assert.deepEqual(await registered.get('settings.runtime.candidate-version')({selected:'not a candidate'}), {version:null,reason:'VERSION_UNAVAILABLE'});
});

test('后台仅在确认锁缺失时为停机，读取异常与损坏均为未知', async t => {
  const {collectOverview} = await readings();
  const {registry,trusted} = fixture(t);
  const lock = path.join(registry,'coordinator.lock');
  const service = () => collectOverview(trusted,null,true).service;
  fs.unlinkSync(lock);
  assert.deepEqual(service(),{running:false,since:null});
  fs.writeFileSync(lock,JSON.stringify({pid:process.pid,token:'lease',startedAt:new Date().toISOString()}));
  const read = fs.readFileSync;
  const bytes = fs.statSync(lock);
  const mock = t.mock.method(fs,'readFileSync',function(file,...args) {
    if (typeof file === 'number' && fs.fstatSync(file).ino === bytes.ino) {
      throw Object.assign(new Error('private access error'),{code:'EACCES'});
    }
    return read.call(this,file,...args);
  });
  assert.deepEqual(service(),{running:null,since:null});
  mock.mock.restore();
  fs.writeFileSync(lock,'invalid');
  assert.deepEqual(service(),{running:null,since:null});
  fs.unlinkSync(lock);
  assert.deepEqual(collectOverview({...trusted,registry:path.join(registry,'absent')},null,true).service,{running:null,since:null});
});

test('版本门以只读快照记录最后一次判定，仅在判定时读取宿主', async () => {
  const {qualifyHost,lastHostQualification} = await import('../../stage/terminal-chat/runtime/host-version-gate.ts?ui1-readings');
  assert.equal(lastHostQualification(),null);
  let reads = 0;
  const client = {
    getLastServerInfoMessage(){reads++;return {version:'0.17.4',serverId:'local',permissions:['daemon.read'],protocolVersion:1};},
    async getDaemonStatus(){return {serverId:'local'};},
  };
  const decision = await qualifyHost(client);
  const snapshot = lastHostQualification();
  assert.equal(snapshot.decision,decision);
  assert.equal(snapshot.version,'0.17.4');
  assert.ok(Number.isSafeInteger(snapshot.checkedAt));
  assert.ok(Object.isFrozen(snapshot));
  assert.equal(reads,1);
  await qualifyHost({...client,getLastServerInfoMessage(){return null;}});
  assert.equal(lastHostQualification().version,null);
  assert.equal(lastHostQualification().decision,'no_server_info');
});

test('F-06 readModelCatalogStatus 返回封闭只读诊断且不泄露路径，overview 仍严守 schema', async t => {
  const {readModelCatalogStatus, registerAdminReadings} = await readings();
  const {overviewSchema} = await import('../../stage/terminal-chat/shared/admin-contract.ts');
  assert.deepEqual(readModelCatalogStatus(null), {
    source: 'vendor',
    reason: 'not-initialized',
    paseoVersion: null,
    claudeVersion: null,
    manifestCount: null,
    catalogCount: null,
  });
  assert.ok(Object.isFrozen(readModelCatalogStatus(null)));

  const leaked = readModelCatalogStatus({
    source: 'vendor',
    reason: 'MODEL_CATALOG_ROOT_INVALID',
    paseoVersion: '0.18.0.0',
    claudeVersion: '2.1.330',
    manifestCount: 5,
    catalogCount: 3,
    installRoot: 'C:\\Users\\secret\\AppData\\Local\\Programs\\Paseo',
    error: 'ENOENT C:\\Users\\secret\\private.txt',
    entry: '/secret/entry.js',
    sha256: 'deadbeef',
  });
  assert.deepEqual(leaked, {
    source: 'vendor',
    reason: 'MODEL_CATALOG_ROOT_INVALID',
    paseoVersion: '0.18.0',
    claudeVersion: '2.1.330',
    manifestCount: 5,
    catalogCount: 3,
  });
  assert.equal(JSON.stringify(leaked).includes('secret'), false);

  const arbitrary = readModelCatalogStatus({
    source: 'vendor',
    reason: 'C:\\Users\\secret\\raw error',
    paseoVersion: 'bad<script>',
    claudeVersion: '../evil',
    manifestCount: -1,
    catalogCount: 'NaN',
  });
  assert.deepEqual(arbitrary, {
    source: 'vendor',
    reason: 'READ_FAILED',
    paseoVersion: null,
    claudeVersion: null,
    manifestCount: null,
    catalogCount: null,
  });

  const installed = readModelCatalogStatus({
    source: 'installed',
    reason: 'ignored-reason',
    paseoVersion: '0.18.0',
    claudeVersion: '2.1.330',
    manifestCount: 6,
    catalogCount: 4,
    installRoot: 'D:\\fake-paseo-install',
  });
  assert.deepEqual(installed, {
    source: 'installed',
    reason: null,
    paseoVersion: '0.18.0',
    claudeVersion: '2.1.330',
    manifestCount: 6,
    catalogCount: 4,
  });

  const {trusted} = fixture(t);
  const registered = new Map();
  registerAdminReadings({handle(rpc, call){registered.set(rpc.name, call);}}, () => trusted, {status: async () => ({available: true})});
  const view = await registered.get('overview')({});
  assert.deepEqual(overviewSchema.parse(view), view);
});

test('Claude 可执行文件硬链接可正常读版本，但符号链接与 JSON 状态文件硬链接仍拒绝', {skip:process.platform!=='win32'}, async t => {
  const {collectOverview, candidateVersion} = await readings();
  const {root, registry, exe, put, trusted} = fixture(t);
  const hardlinkExe = path.join(root, 'claude-hardlink.exe');
  fs.linkSync(exe, hardlinkExe);
  assert.equal(fs.lstatSync(exe).nlink, 2);

  const view = collectOverview(trusted, '0.18.0', true);
  assert.equal(view.status, 'ok');
  assert.deepEqual(view.reasons, []);
  assert.deepEqual(view.claude, {version: '2.1.331', usable: true});
  assert.deepEqual(candidateVersion(exe, [root], []), {version: '2.1.331', reason: null});

  const symlinkExe = path.join(root, 'claude.cmd');
  fs.symlinkSync(exe, symlinkExe, 'file');
  put(trusted.runtimeFile, {claudePath: symlinkExe, claudeMinVersion: '2.1.323'});
  const symView = collectOverview(trusted, '0.18.0', true);
  assert.equal(symView.claude.usable, false);
  assert.equal(symView.reasons.includes('CLAUDE_UNUSABLE'), true);
  assert.deepEqual(candidateVersion(symlinkExe, [root], []), {version: null, reason: 'VERSION_UNAVAILABLE'});

  put(trusted.runtimeFile, {claudePath: exe, claudeMinVersion: '2.1.323'});
  const lockHardlink = path.join(registry, 'coordinator.lock.hardlink');
  fs.linkSync(path.join(registry, 'coordinator.lock'), lockHardlink);
  const lockView = collectOverview(trusted, '0.18.0', true);
  assert.deepEqual(lockView.service, {running: null, since: null});
  assert.equal(lockView.reasons.includes('SERVICE_STATUS_UNAVAILABLE'), true);
});
