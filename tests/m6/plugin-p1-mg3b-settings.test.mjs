import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fixture, options, reviewedHostOptions} from '../../deploy/test-support.mjs';
import * as engine from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {loadObject} from '../../deploy/plugin-migration-data.mjs';
import {pluginProvider} from '../../deploy/plugin-migration-activation-contract.mjs';
import {migrationApply, migrationPreview, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {cliStepFactory} from '../../deploy/plugin-migration-cli-steps.mjs';
import {gitInstallPath, legacyHistoryInput, withoutOwnedGlobalHooks, withPluginsEnabled} from './plugin-p1-mg3c-world.mjs';

const moduleUnderTest = () => import('../../deploy/plugin-migration-settings-steps.mjs');
const keys = ['claudePath','claudeMinVersion','paseoInstallRoot','hookPort','nativeMcpHttpsPort','hiddenTerminal','idleCloseTerminal'];
const defaults = Object.fromEntries(keys.map(key => [key, null]));
const exportName = 'export-settings', importName = 'import-settings';
const roundTrip = value => JSON.parse(JSON.stringify(value));
const bytes = file => fs.readFileSync(file);
const hostBytes = values => Buffer.from(JSON.stringify({version:1, values}));

// Paseo 0.16.2 plugins/settings/index.js:139-153
function writeHost(file, values) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const normalized = {
    claudePath:values.claudePath?.trim() ?? null, claudeMinVersion:values.claudeMinVersion?.trim() ?? null,
    paseoInstallRoot:values.paseoInstallRoot?.trim() ?? null, hookPort:values.hookPort ?? null,
    nativeMcpHttpsPort:values.nativeMcpHttpsPort ?? null, hiddenTerminal:values.hiddenTerminal ?? null,
    idleCloseTerminal:values.idleCloseTerminal ?? null
  };
  const tmp = file + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp,hostBytes(normalized),{flag:'wx',mode:0o600});
  fs.renameSync(tmp, file);
}

async function setup(t) {
  const api = await moduleUnderTest();
  const spec = fixture(t);
  spec.operation = 'update-plugin';
  const host = path.join(spec.home,'plugin-settings','terminal-claude-provider','runtime.json');
  const evidence = path.join(spec.evidence,'migration-settings-export.json');
  const runtime = path.join(spec.registry,'terminal-chat-runtime.json');
  const state = {running:true};
  const deps = {reviewedHostOptions:reviewedHostOptions(spec),pluginCli:{daemonStatus:async () => ({localDaemon:state.running?'running':'stopped'})}};
  const step = name => api.settingsStepFactory(name,{spec,deps});
  const exp = step(exportName), imp = step(importName);
  async function capture() {
    const plan = await exp.plan();
    await exp.apply(roundTrip(plan));
    return plan;
  }
  return {api,spec,host,evidence,runtime,state,deps,step,exp,imp,capture};
}

function migrationFields(spec) {
  Object.assign(spec,{stateRoot:spec.state,protectedPaths:[spec.registry],commit:'a'.repeat(40),
    remote:'https://example.org/plugin.git',pluginPath:'stage/terminal-chat',
    rollbackArtifact:{path:path.join(spec.evidence,'backup.bin'),sha256:sha('backup')}});
  fs.writeFileSync(spec.rollbackArtifact.path,'backup');
}

function writeRawHost(file, text) {
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,text);
}

function treeHash(spec) {
  const entries = [];
  function visit(file) {
    const stat = fs.lstatSync(file);
    entries.push([file,stat.isDirectory()?null:sha(bytes(file))]);
    if (stat.isDirectory()) for (const name of fs.readdirSync(file).sort()) visit(path.join(file,name));
  }
  for (const root of [spec.home,spec.registry,spec.evidence]) visit(root);
  return sha(JSON.stringify(entries));
}

test('factory and host export contract, read-only phases and retained evidence', async t => {
  const f = await setup(t);
  assert.equal(f.step('unknown'),null);
  assert.deepEqual(f.api.SETTINGS_KEYS,keys);
  assert.ok(Object.isFrozen(f.api.SETTINGS_KEYS));
  assert.deepEqual(f.api.RETIRED_SETTINGS_KEYS,['nativeMcpHttpsPort']);
  const values = {...defaults,hookPort:1,hiddenTerminal:true};
  writeHost(f.host,values);
  const initial = treeHash(f.spec), plan = await f.exp.plan();
  assert.equal(treeHash(f.spec),initial);
  assert.equal(plan.restore.exportFile.existed,false);
  await f.exp.apply(roundTrip(plan));
  const hostFile = {sha256:sha(bytes(f.host))};
  const expected = {source:'host-settings',values,valuesSha256:sha(JSON.stringify(values)),hostFile,revision:hostFile.sha256};
  assert.deepEqual(await f.api.readSettingsExport(f.spec),expected);
  assert.deepEqual(JSON.parse(bytes(f.evidence)),{version:1,kind:'terminal-chat-settings-export',
    operation:f.spec.operation,settingsId:'runtime',schemaVersion:1,...expected});
  const saved = treeHash(f.spec);
  assert.ok((await f.exp.verify(plan)).ok);
  assert.ok((await f.exp.final(plan)).ok);
  assert.deepEqual(await f.exp.rollback(null,plan),{ok:true,code:'SETTINGS_EXPORT_KEPT'});
  assert.equal(treeHash(f.spec),saved);
  writeHost(f.host,{});
  assert.equal((await f.exp.verify(plan)).code,'SETTINGS_EXPORT_DRIFT');
  assert.ok((await f.exp.final(plan)).ok);
  fs.appendFileSync(f.evidence,' ');
  assert.equal((await f.exp.final(plan)).code,'SETTINGS_EXPORT_DRIFT');
});

test('real engine runtime-derived export and migrate import after remove', async t => {
  const f = await setup(t);
  const s = f.spec;
  s.operation = 'migrate-plugin';
  await engine.preflight(s,options);
  const preview = await engine.preview(s,options);
  assert.ok((await engine.apply(s,{...options,reviewHash:preview.reviewHash})).ok);
  const runtime = JSON.parse(bytes(f.runtime));
  migrationFields(s);
  s.liveDirectoryPlugin = path.join(s.install,'provider');
  s.legacyHistory = legacyHistoryInput(s);
  const validated = validateMigrationSpec(s);
  assert.equal(runtime.paseoInstallRoot,s.paseoInstallRoot);
  assert.equal(validated.paseoInstallRoot,path.win32.normalize(runtime.paseoInstallRoot));
  const exp = f.api.settingsStepFactory(exportName,{spec:validated,deps:f.deps});
  const plan = await exp.plan();
  await exp.apply(roundTrip(plan));
  const expected = Object.fromEntries(keys.map(k => [k,runtime[k]??null]));
  assert.deepEqual(await f.api.readSettingsExport(s),{source:'runtime-derived',values:expected,
    valuesSha256:sha(JSON.stringify(expected)),hostFile:null,revision:'missing'});
  fs.appendFileSync(f.runtime,' ');
  assert.equal((await f.exp.verify(plan)).code,'SETTINGS_EXPORT_DRIFT');
  const p = await f.imp.plan();
  await f.imp.apply(p);
  assert.deepEqual(bytes(f.host),hostBytes({...expected,nativeMcpHttpsPort:null}));
  assert.ok((await f.imp.rollback(null,p)).ok);
  assert.equal(fs.existsSync(f.host),false);
});

for (const [key,value] of Object.entries({claudePath:'C:relative',claudeMinVersion:'v2.1',
  paseoInstallRoot:'\\\\?\\C:\\device',hookPort:0,nativeMcpHttpsPort:65536,hiddenTerminal:'true'})) {
  test('reject invalid '+key, async t => {
    const f = await setup(t);
    writeRawHost(f.host,hostBytes({[key]:value}));
    await assert.rejects(f.exp.plan(),{code:'SETTINGS_EXPORT_INVALID'});
  });
}
for (const value of [true, false, null]) {
  test('idleCloseTerminal ' + value + ' survives export, import and rollback', async t => {
    const f = await setup(t);
    writeHost(f.host,{nativeMcpHttpsPort:443,idleCloseTerminal:value});
    await f.capture();
    assert.equal(f.api.readSettingsExport(f.spec).values.idleCloseTerminal,value);
    const before = {...defaults,idleCloseTerminal:value === true ? false : true};
    writeHost(f.host,before);
    const plan = roundTrip(await f.imp.plan());
    assert.deepEqual(plan.summary.clearedKeys,['nativeMcpHttpsPort']);
    await f.imp.apply(plan);
    assert.ok((await f.imp.verify(plan)).ok);
    assert.deepEqual(bytes(f.host),hostBytes({...defaults,idleCloseTerminal:value}));
    assert.ok((await f.imp.rollback(null,plan)).ok);
    assert.deepEqual(bytes(f.host),hostBytes(before));
  });
}

for (const key of ['claudePath','paseoInstallRoot','claudeMinVersion']) {
  test('spec conflict '+key, async t => {
    const f = await setup(t);
    writeHost(f.host,{[key]:key==='claudeMinVersion'?'1.2.3-beta+rev':'C:\\other'});
    await assert.rejects(f.exp.plan(),{code:'SETTINGS_SPEC_CONFLICT'});
  });
}
test('bounded input, unsupported version, BOM and linked files', async t => {
  const f = await setup(t);
  writeHost(f.host,{});
  for (const bad of [Buffer.concat([Buffer.from([239,187,191]),hostBytes({})]),Buffer.from('{"version":2,"values":{}}')]) {
    fs.writeFileSync(f.host,bad);
    await assert.rejects(f.exp.plan(),{code:'SETTINGS_EXPORT_INVALID'});
  }
  fs.writeFileSync(f.host,Buffer.alloc(65537));
  await assert.rejects(f.exp.plan(),{code:'SETTINGS_EXPORT_TOO_LARGE'});
  fs.linkSync(f.host,path.join(f.spec.state,'alias'));
  await assert.rejects(f.exp.plan(),{code:'SETTINGS_EXPORT_INVALID'});
});
test('import clears retired port and preserves canonical bytes, plan and verify read only', async t => {
  const f = await setup(t);
  const values = {...defaults,hookPort:65535,nativeMcpHttpsPort:443,hiddenTerminal:true};
  writeHost(f.host,values);
  await f.capture();
  writeHost(f.host,{});
  const initial = treeHash(f.spec), plan = await f.imp.plan();
  assert.deepEqual(plan.restore.settingsFile,{existed:true,base64:bytes(f.host).toString('base64')});
  assert.equal(treeHash(f.spec),initial);
  await f.imp.apply(roundTrip(plan));
  assert.deepEqual(bytes(f.host),hostBytes({...values,nativeMcpHttpsPort:null}));
  const saved = treeHash(f.spec);
  assert.ok((await f.imp.verify(plan)).ok);
  assert.equal(f.imp.final,undefined);
  assert.equal(treeHash(f.spec),saved);
});
test('update retains original host bytes and revision with no retired value', async t => {
  const f = await setup(t);
  writeRawHost(f.host,hostBytes({hiddenTerminal:true,hookPort:1,nativeMcpHttpsPort:null}));
  const original = bytes(f.host);
  await f.capture();
  const p = await f.imp.plan();
  fs.unlinkSync(f.host);
  writeRawHost(f.host,hostBytes({hiddenTerminal:true,hookPort:1,nativeMcpHttpsPort:null}));
  const identity = fs.statSync(f.host,{bigint:true}).ino;
  await f.imp.apply(p);
  assert.deepEqual(bytes(f.host),original);
  assert.equal(fs.statSync(f.host,{bigint:true}).ino,identity);
  assert.equal((await f.api.readSettingsExport(f.spec)).revision,sha(original));
});
test('export and import apply reject target drift with zero writes', async t => {
  const f = await setup(t);
  writeHost(f.host,{hookPort:1});
  const p = await f.exp.plan();
  fs.writeFileSync(f.evidence,'foreign');
  assert.equal((await f.exp.apply(p)).code,'SETTINGS_EXPORT_DRIFT');
  assert.equal(bytes(f.evidence).toString(),'foreign');
  fs.unlinkSync(f.evidence);
  await f.exp.apply(p);
  writeHost(f.host,{});
  const ip = await f.imp.plan();
  writeHost(f.host,{hookPort:2});
  const before = treeHash(f.spec);
  assert.equal((await f.imp.apply(ip)).code,'SETTINGS_IMPORT_DRIFT');
  assert.equal((await f.imp.rollback(null,ip)).code,'SETTINGS_IMPORT_DRIFT');
  assert.equal(treeHash(f.spec),before);
});
test('verify detects readback mismatch', async t => {
  const f = await setup(t);
  writeHost(f.host,{hookPort:1});
  await f.capture();
  fs.unlinkSync(f.host);
  const p = await f.imp.plan();
  assert.deepEqual(await f.imp.verify(p),{ok:false,code:'SETTINGS_IMPORT_READBACK_MISMATCH'});
});
test('reader rejects inconsistent export digest, raw host bytes or revision', async t => {
  const f = await setup(t);
  writeHost(f.host,{});
  await f.capture();
  const original = JSON.parse(bytes(f.evidence));
  const objFile = path.join(f.spec.backup,'objects',original.hostFile.sha256+'.bin');
  const objBytes = bytes(objFile);
  for (const edit of [x=>x.values.hiddenTerminal=true,x=>x.hostFile.base64='',x=>x.revision='missing',x=>delete x.values.hookPort]) {
    const copy = roundTrip(original);
    edit(copy);
    fs.writeFileSync(f.evidence,JSON.stringify(copy));
    await assert.rejects(f.imp.plan(),{code:'SETTINGS_EXPORT_CORRUPT'});
  }
  fs.writeFileSync(f.evidence,JSON.stringify(original));
  fs.writeFileSync(objFile,'tampered');
  await assert.rejects(f.imp.plan(),{code:'SETTINGS_EXPORT_CORRUPT'});
  fs.unlinkSync(objFile);
  await assert.rejects(f.imp.plan(),{code:'SETTINGS_EXPORT_CORRUPT'});
  fs.writeFileSync(objFile,objBytes);
});
test('stopped daemon interrupts before touching any path', async t => {
  const f = await setup(t);
  f.state.running = false;
  for (const step of [f.exp,f.imp]) for (const method of ['plan','apply','verify','rollback',...(step.final?['final']:[])]) {
    await assert.rejects(step[method](null,null),e=>e.message==='MIGRATION_DAEMON_STATE'&&
      !Object.hasOwn(e,'code')&&e.pause==='MIGRATION_DAEMON_NOT_RUNNING');
  }
});

async function updateTransaction(t) {
  const f = await setup(t), {spec,deps,state} = f;
  migrationFields(spec);
  fs.copyFileSync(spec.oldRuntime,path.join(spec.registry,'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(spec);
  withPluginsEnabled(spec);
  const runtime = JSON.parse(bytes(path.join(spec.registry,'terminal-chat-runtime.json')));
  const config = JSON.parse(bytes(spec.config));
  const rowPath = gitInstallPath(spec,'u1');
  config.agents.providers['terminal-claude'] = pluginProvider(spec,runtime,rowPath);
  fs.writeFileSync(spec.config,JSON.stringify(config));
  state.pid = 44000;
  state.createdAt = '2026-11-21T00:00:00.000Z';
  state.seq = 0;
  const row = {id:'terminal-claude-provider',path:rowPath,enabled:true,status:'running',installation:{
    identity:{kind:'git',remote:spec.remote,pluginPath:spec.pluginPath},currentRevision:'b'.repeat(40)}};
  Object.assign(deps.pluginCli,{list:async()=>[structuredClone(row)],
    configGet:async key=>({path:key,set:true,value:config.agents.providers}),
    daemonStatus:async()=>({localDaemon:state.running?'running':'stopped',...(state.running?{pid:state.pid}:{})}),
    disable:async()=>{row.enabled=false;},daemonStop:async()=>{state.running=false;},
    daemonStart:async()=>{state.running=true;state.seq+=1;state.pid=44000+state.seq;state.createdAt='2026-11-21T00:00:'+String(state.seq).padStart(2,'0')+'.000Z';},
    update:async({ref})=>{row.installation.currentRevision=ref;}});
  deps.pluginRevision = ([p])=>({found:true,kind:p.installation.identity.kind,currentRevision:p.installation.currentRevision,enabled:p.enabled});
  deps.classify = async()=>({items:[],counts:{},blocking:false});
  deps.processIdentity = pid=>state.running&&pid===state.pid?{pid:state.pid,createdAt:state.createdAt,commandSha256:sha('paseo')}:null;
  writeHost(f.host,{nativeMcpHttpsPort:443,hiddenTerminal:true});
  const done = new Set();
  const {reviewHash} = await migrationPreview(spec,deps);
  const factory = (name,context)=>f.api.settingsStepFactory(name,context)??cliStepFactory(name,context)??{
    name,plan:()=>({summary:{name},digest:sha(name)}),apply:()=>{done.add(name);return {journal:{}};},
    verify:()=>({ok:done.has(name)})};
  const read = ()=>JSON.parse(bytes(path.join(spec.evidence,'migration-transaction.json')));
  return {f,spec,deps,state,reviewHash,factory,read};
}

test('status lookup failure interrupts and resumes the transaction', async t => {
  const {spec,deps,reviewHash,factory,read} = await updateTransaction(t);
  const apply = ()=>migrationApply(spec,deps,{reviewHash,stepFactory:factory});
  const status = deps.pluginCli.daemonStatus;
  deps.pluginCli.daemonStatus = async()=>{throw Object.assign(Error('unavailable'),{code:'EIO'});};
  await assert.rejects(apply(),e=>e.message==='MIGRATION_DAEMON_STATE' &&
    !Object.hasOwn(e,'code') && e.pause==='MIGRATION_DAEMON_NOT_RUNNING');
  assert.equal(read().status,'interrupted');
  deps.pluginCli.daemonStatus = status;
  await apply();
  assert.equal(read().status,'applied');
});

for (const target of [exportName,importName]) for (const point of ['before-apply','after-effect','before-verify']) {
  test(target+' resumes '+point, async t => {
    const {f,spec,deps,state,reviewHash,factory:baseFactory,read} = await updateTransaction(t);
    const initial = bytes(f.host);
    const interrupt = Error('interrupt');
    function factory(cut) {
      return (name,context)=>{
        const step = baseFactory(name,context);
        if (!cut || name!==target) return step;
        const method = point==='before-verify'?'verify':'apply';
        return {...step,[method]:async plan=>{
          if (point==='after-effect') await step[method](roundTrip(plan));
          throw interrupt;
        }};
      };
    }
    const apply = cut=>migrationApply(spec,deps,{reviewHash,stepFactory:factory(cut)});
    await assert.rejects(apply(true),e=>e===interrupt);
    assert.equal(read().status,'interrupted');
    assert.equal(read().steps.find(s=>s.name===target).state,point==='before-verify'?'applied':'applying');
    await apply(false);
    const tx = read();
    assert.equal(tx.status,'applied');
    state.running=true;
    assert.deepEqual(bytes(f.host),hostBytes({...defaults,hiddenTerminal:true}));
    const plan = roundTrip(tx.steps.find(s=>s.name===target).plan);
    if (target===importName) {
      assert.ok((await f.step(target).rollback(null,plan)).ok);
      assert.deepEqual(bytes(f.host),initial);
    } else {
      assert.deepEqual(await f.step(target).rollback(null,plan),{ok:true,code:'SETTINGS_EXPORT_KEPT'});
      assert.deepEqual(loadObject(spec,(await f.api.readSettingsExport(spec)).hostFile.sha256),initial);
    }
  });
}

test('oversized drift returns rollback and verification results without touching bytes', async t => {
  const f = await setup(t);
  writeHost(f.host,{hookPort:1});
  await f.capture();
  const p = await f.imp.plan();
  fs.writeFileSync(f.host,Buffer.alloc(65537));
  const before = treeHash(f.spec);
  assert.deepEqual(await f.imp.verify(p),{ok:false,code:'SETTINGS_IMPORT_READBACK_MISMATCH'});
  assert.deepEqual(await f.imp.rollback(null,p),{ok:false,code:'SETTINGS_IMPORT_DRIFT'});
  assert.equal(treeHash(f.spec),before);
});

test('recheck drift after staging before rename', async t => {
  const f = await setup(t);
  writeHost(f.host,{hookPort:1});
  await f.capture();
  writeHost(f.host,{hookPort:2});
  const p = await f.imp.plan(), original = fs.writeFileSync;
  let staged = false;
  t.mock.method(fs,'writeFileSync',function (file,...args) {
    const written = original(file,...args);
    if (typeof file === 'number' && !staged) {
      staged = true;
      original(f.host,hostBytes({hookPort:99}));
    }
    return written;
  });
  assert.deepEqual(await f.imp.apply(p),{ok:false,code:'SETTINGS_IMPORT_DRIFT'});
  assert.ok(staged);
  assert.deepEqual(bytes(f.host),hostBytes({hookPort:99}));
  assert.deepEqual(fs.readdirSync(path.dirname(f.host)),['runtime.json']);
});

for (const [name,raw] of [
  ['extra envelope key','{"version":1,"values":{},"extra":1}'],
  ['null values','{"version":1,"values":null}'],
  ['own __proto__','{"version":1,"values":{"__proto__":{"hookPort":1}}}'],
]) {
  test('read host with '+name, async t => {
    const f = await setup(t);
    writeRawHost(f.host,raw);
    await f.capture();
    const record = await f.api.readSettingsExport(f.spec);
    assert.deepEqual(record.values,defaults);
    assert.deepEqual(loadObject(f.spec,record.hostFile.sha256),Buffer.from(raw));
  });
}

for (const [name,raw] of [
  ['missing values','{"version":1}'],
  ['unknown value key','{"version":1,"values":{"extra":true}}'],
]) {
  test('reject host with '+name, async t => {
    const f = await setup(t);
    writeRawHost(f.host,raw);
    await assert.rejects(f.exp.plan(),{code:'SETTINGS_EXPORT_INVALID'});
  });
}

test('host fixture persists canonical values through a .tmp file', async t => {
  const f = await setup(t);
  const rename = t.mock.method(fs,'renameSync');
  writeHost(f.host,{hiddenTerminal:true,claudeMinVersion:' 1.2.3 ',claudePath:' C:/x '});
  assert.deepEqual(bytes(f.host),hostBytes({...defaults,claudePath:'C:/x',claudeMinVersion:'1.2.3',hiddenTerminal:true}));
  assert.equal(rename.mock.callCount(),1);
  const [tmp,dest] = rename.mock.calls[0].arguments;
  assert.equal(path.dirname(tmp),path.dirname(f.host));
  assert.equal(path.extname(tmp),'.tmp');
  assert.equal(dest,f.host);
});

for (const [key,value] of [['hookPort',65536],['nativeMcpHttpsPort',0]]) {
  test('reject '+key+' '+value,async t=>{
    const f = await setup(t);
    writeRawHost(f.host,hostBytes({[key]:value}));
    await assert.rejects(f.exp.plan(),{code:'SETTINGS_EXPORT_INVALID'});
  });
}

for (const [index, format] of [value=>value, value=>value.replaceAll('\\','/'), value=>value.toUpperCase()+'\\'].entries()) {
  test('equivalent Windows paths '+index,async t=>{
    const f = await setup(t);
    migrationFields(f.spec);
    const spec = validateMigrationSpec(f.spec);
    const values = {paseoInstallRoot:format(spec.paseoInstallRoot),claudePath:spec.claudePath.toUpperCase().replaceAll('\\','/')};
    writeHost(f.host,values);
    const exp = f.api.settingsStepFactory(exportName,{spec,deps:f.deps});
    await exp.apply(await exp.plan());
    const exported = f.api.readSettingsExport(spec);
    assert.deepEqual(exported.values,{...defaults,...values});
  });
}

test('unknown host fields stay out of the import journal and rollback restores original bytes', async t => {
  const f = await setup(t);
  writeHost(f.host,{hookPort:1});
  await f.capture();
  const raw = '{"version":1,"values":{"hookPort":2},"extra":"private-extension"}';
  writeRawHost(f.host,raw);
  const before = sha(Buffer.from(raw)), plan = await f.imp.plan();
  assert.equal(JSON.stringify(plan).includes(Buffer.from(raw).toString('base64')),false);
  const backup = path.join(f.spec.backup,'objects',before+'.bin');
  assert.equal(fs.existsSync(backup),false);
  assert.ok((await f.imp.rollback(null,plan)).ok);
  await f.imp.apply(roundTrip(plan));
  assert.deepEqual(bytes(backup),Buffer.from(raw));
  assert.ok((await f.step(importName).rollback(null,roundTrip(plan))).ok);
  assert.deepEqual(bytes(f.host),Buffer.from(raw));
});
