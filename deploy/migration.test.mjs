import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {copyDeployWithRegistry, fixedRegistryDir, fixture, reviewedHostOptions} from './test-support.mjs';
import {tree} from './engine.mjs';
import {sha} from './platform.mjs';
import {pluginProvider} from './plugin-migration-activation-contract.mjs';
import {writeRegistration} from '../stage/terminal-chat/registration.mjs';
import {gitInstallPath, legacyHistoryInput, withoutOwnedGlobalHooks, withPluginsEnabled} from '../tests/m6/plugin-p1-mg3c-world.mjs';

const api=()=>import('./plugin-migration.mjs');
const expectedSteps={
  'migrate-plugin':'export-settings disable-old-plugin stop-daemon verify-writers-exited snapshot-and-mark-maintenance clear-provider-override start-management-daemon remove-directory-plugin install-git-plugin verify-revision import-settings publish-projections stop-management-daemon commit-activation',
  'update-plugin':'export-settings disable-old-plugin stop-daemon verify-writers-exited snapshot-and-mark-maintenance start-management-daemon update-git-plugin verify-revision import-settings publish-projections stop-management-daemon commit-activation'
};

function setup(t,operation='migrate-plugin'){
  const s=fixture(t), root=s.rehearsalRoot;
  const runtime=JSON.parse(fs.readFileSync(s.oldRuntime));
  fs.copyFileSync(s.oldRuntime,path.join(s.registry,'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(s);
  withPluginsEnabled(s);
  Object.assign(s,{operation,commit:'a'.repeat(40),remote:'https://example.org/plugin.git',pluginPath:'stage/terminal-chat',
    rollbackArtifact:{path:path.join(root,'rollback.bin'),sha256:sha('backup')},protectedPaths:[s.registry],stateRoot:s.state});
  fs.writeFileSync(s.rollbackArtifact.path,'backup');
  const provider={command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{TERMINAL_CHAT_RUNTIME:path.join(s.registry,'terminal-chat-runtime.json'),TERMINAL_CHAT_REGISTRY:s.registry,TERMINAL_CHAT_DAEMON_URL:runtime.url,TERMINAL_CHAT_PASEO_CONFIG:s.config,TERMINAL_CHAT_LOG_DIR:s.registry}};
  const providers={other:{extends:'acp'}}, classification={version:1,items:[],counts:{},blocking:false};
  const row={id:'terminal-claude-provider',path:path.join(s.install,'provider'),enabled:true,status:'running'};
  if(operation==='migrate-plugin'){
    s.liveDirectoryPlugin=row.path;
    fs.mkdirSync(row.path);
    s.legacyHistory=legacyHistoryInput(s);
    providers['terminal-claude']=provider;
    row.installation={identity:{kind:'directory',path:row.path}};
  }else{
    row.path=gitInstallPath(s,'u1');
    row.installation={identity:{kind:'git',remote:s.remote,pluginPath:s.pluginPath},currentRevision:'b'.repeat(40)};
    Object.assign(row,{source:'git',remote:s.remote,commit:row.installation.currentRevision});
    providers['terminal-claude']=pluginProvider(s,runtime,row.path);
  }
  const config=JSON.parse(fs.readFileSync(s.config));
  config.agents.providers=structuredClone(providers);
  fs.writeFileSync(s.config,JSON.stringify(config));
  const calls=[];
  const deps={reviewedHostOptions:reviewedHostOptions(s),pluginCli:{
    async list(){calls.push('list');return [row];},
    async configGet(key){calls.push(key);assert.equal(key,'agents.providers');return {source:'configured',path:key,set:true,value:providers};}
  },async classify(args){
    assert.deepEqual(args,{registry:s.registry,agentsRoot:path.join(s.home,'agents')});
    return classification;
  }};
  return {s,deps,row,providers,classification,calls};
}

function editProviders(s,edit){
  const file=path.join(s.home,'config.json'),config=JSON.parse(fs.readFileSync(file));
  edit(config.agents.providers);
  fs.writeFileSync(file,JSON.stringify(config));
}

for(const [field,bad] of Object.entries({operation:'install',home:'relative',commit:'A'.repeat(40),remote:'git://host',pluginPath:'a/../b',rollbackArtifact:{path:'relative',sha256:'f'.repeat(64)},protectedPaths:['relative'],stateRoot:'state',liveDirectoryPlugin:'provider',evidence:'evidence',legacyHistory:{sourceRoot:'relative',archiveParent:'relative',sourceDigest:'bad'}})){
  test('invalid migration field '+field,async t=>{
    const {s}=setup(t),{validateMigrationSpec}=await api();
    assert.throws(()=>validateMigrationSpec({...s,[field]:bad}),{code:'MIGRATION_SPEC_INVALID',detail:field});
  });
}
for(const operation of Object.keys(expectedSteps))test(operation+' entry to evidence is repeatable and read-only',async t=>{
  const {s,deps,calls}=setup(t,operation), m=await api();
  const roots=[s.home,s.registry,s.install,s.state,s.stateRoot,s.liveDirectoryPlugin].filter(Boolean);
  const snapshot=()=>roots.map(dir=>tree(dir)), before=snapshot();
  assert.equal(m.validateMigrationSpec(s).operation,operation);
  const result=await m.migrationPreflight(s,deps);
  assert.deepEqual([result.version,result.phase,result.operation,result.ok,result.blockers],[1,'migration-preflight',operation,true,[]]);
  const p=await m.migrationPreview(s,deps);
  assert.deepEqual([p.version,p.phase,p.dryRun,p.operation,p.steps],[1,'migration-preview',true,operation,expectedSteps[operation].split(' ')]);
  assert.equal(p.reviewHash,m.migrationReviewHash(p.inputs));
  assert.deepEqual((await m.migrationPreview(s,deps)),p);
  assert.deepEqual(calls,['list','agents.providers','list','agents.providers','list','agents.providers']);
  assert.deepEqual(fs.readdirSync(s.evidence).sort(),['migration-preflight.json','migration-preview.json']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.evidence,'migration-preview.json'))),p);
  assert.deepEqual(snapshot(),before);
});

const changes=[
  ['bridge','NODE_VERSION_UNSUPPORTED',({s})=>s.nodePath=path.join(s.state,'missing-node')],
  ['legacy','MIGRATION_CANDIDATE_NOT_PLUGIN',({s})=>{s.source=path.join(s.rehearsalRoot,'legacy');fs.mkdirSync(path.join(s.source,'provider'),{recursive:true});fs.writeFileSync(path.join(s.source,'provider/index.server.ts'),'');},undefined,'CANDIDATE_FILES'],
  ['empty candidate','CANDIDATE_FILES',({s})=>{s.source=path.join(s.rehearsalRoot,'empty');fs.mkdirSync(s.source);},undefined,'CANDIDATE_FILES'],
  ['pin','CLI_PIN_INVALID',({s})=>fs.writeFileSync(s.reviewedCli,'{}'),undefined,'CLI_PIN_INVALID'],
  ['active registry','REGISTRY_ACTIVE_OR_UNSAFE',({s})=>writeRegistration(s.registry,{v:1,terminalId:randomUUID(),runId:randomUUID(),sessionId:randomUUID(),workspaceId:'wks_fixture',ended:false})],
  ['maintenance','MAINTENANCE_DATA_BLOCKING',({classification:c})=>Object.assign(c,{blocking:true,counts:{RUN_NOT_ENDED:1},items:[{class:'RUN_NOT_ENDED',evidence:{id:'PRIVATE_ID'}}]}),{RUN_NOT_ENDED:1}],
  ['directory disabled','PLUGIN_STATE_UNEXPECTED',({row})=>row.enabled=false],
  ['directory path','PLUGIN_STATE_UNEXPECTED',({row})=>row.installation.identity.path+='-drift'],
  ['directory kind','PLUGIN_STATE_UNEXPECTED',({row})=>row.installation.identity.kind='npm'],
  ['update kind','PLUGIN_STATE_UNEXPECTED',({row})=>row.installation.identity.kind='directory'],
  ['update remote','PLUGIN_STATE_UNEXPECTED',({row})=>row.installation.identity.remote+='different'],
  ['update revision','PLUGIN_ALREADY_AT_COMMIT',({s,row})=>row.installation.currentRevision=s.commit,'no-op'],
  ['override extra','PROVIDER_OVERRIDE_DRIFT',({s})=>editProviders(s,p=>p['terminal-claude'].env.extra=true)],
  ['override changed','PROVIDER_OVERRIDE_DRIFT',({s})=>editProviders(s,p=>p['terminal-claude'].command.reverse())],
  ['update override','PROVIDER_OVERRIDE_DRIFT',({s})=>editProviders(s,p=>p['terminal-claude']=null)],
  ['missing rollback','ROLLBACK_ARTIFACT_INVALID',({s})=>fs.unlinkSync(s.rollbackArtifact.path)],
  ['changed rollback','ROLLBACK_ARTIFACT_INVALID',({s})=>fs.appendFileSync(s.rollbackArtifact.path,'x')],
  ['existing transaction','EVIDENCE_NOT_FRESH',({s})=>fs.writeFileSync(path.join(s.evidence,'migration-transaction.json'),JSON.stringify({operation:s.operation}))]
];
for(const [name,code,change,detail,previewCode='MIGRATION_PREFLIGHT_REQUIRED'] of changes)test(name+' blocks preflight and preview',async t=>{
  const f=setup(t,name.startsWith('update')?'update-plugin':'migrate-plugin'),m=await api();
  await change(f);
  const r=await m.migrationPreflight(f.s,f.deps), b=r.blockers.find(x=>x.code===code);
  assert.equal(r.ok,false);
  assert.ok(b,JSON.stringify(r.blockers));
  if(detail!==undefined)assert.deepEqual(b.detail,detail);
  assert.ok(!JSON.stringify(r).includes('PRIVATE_ID'));
  await assert.rejects(m.migrationPreview(f.s,f.deps),{code:previewCode});
  assert.equal(fs.existsSync(path.join(f.s.evidence,'migration-preview.json')),false);
});
test('independent native and project errors aggregate without private details',async t=>{
  const {s,deps}=setup(t),m=await api();
  deps.classify=()=>fs.readFileSync(path.join(s.state,'missing'));
  deps.pluginCli.list=()=>{throw Object.assign(Error('private '+s.state),{code:'PASEO_CLI_FAILED'});};
  deps.pluginCli.configGet=()=>{throw Error(s.state);};
  fs.unlinkSync(s.rollbackArtifact.path);
  const r=await m.migrationPreflight(s,deps);
  const codes=r.blockers.map(x=>x.code);
  assert.deepEqual(codes,[...codes].sort());
  assert.ok(codes.includes('PASEO_CLI_FAILED')&&codes.includes('ROLLBACK_ARTIFACT_INVALID'));
  for(const detail of ['ENOENT','UNKNOWN'])assert.ok(r.blockers.some(b=>b.code==='PREFLIGHT_IO_ERROR'&&b.detail===detail));
  assert.ok(!JSON.stringify(r).includes(path.basename(s.rehearsalRoot)));
});
test('review binds each observed input and preserves canonical key order',async t=>{
  const {s,deps,row,classification}=setup(t),m=await api();
  const preview=()=>m.migrationPreview(s,deps);
  let last=await preview();
  for(const [key,change] of [
    ['spec',()=>s.commit='e'.repeat(40)],['plugin',()=>row.name='Changed'],['providers',()=>editProviders(s,p=>p.other.label='changed')],
    ['registry',()=>fs.writeFileSync(path.join(s.registry,'marker'),'changed')],['classify',()=>classification.counts.OTHER=0],
    ['rollbackArtifact',()=>{fs.writeFileSync(s.rollbackArtifact.path,'new');s.rollbackArtifact.sha256=sha('new');}],
    ['pluginSettings',()=>{const d=path.join(s.home,'plugin-settings','terminal-claude-provider');fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'runtime.json'),'{}');}],
    ['legacyHistory',()=>{const m2=JSON.stringify({v:1,entries:[1]});fs.writeFileSync(path.join(s.legacyHistory.sourceRoot,'manifest.json'),m2);s.legacyHistory.sourceDigest=sha(m2);}],
    ['maintenance',()=>{const mb=Buffer.from('{"v":1}');fs.writeFileSync(path.join(s.stateRoot,'terminal-chat-maintenance.json'),mb);fs.writeFileSync(path.join(s.stateRoot,'terminal-chat-activation.json'),JSON.stringify({v:1,kind:'terminal-chat-activation',markerSha256:sha(mb)}));}]
  ]){
    change();const next=await preview();
    assert.notEqual(next.inputs[key],last.inputs[key],key);
    assert.notEqual(next.reviewHash,last.reviewHash);
    last=next;
  }
  for(const key of ['source','steps','globalHooks','pluginsEnabled']){
    assert.ok(Object.hasOwn(last.inputs,key));
    const changed=key==='source'?sha('other-source'):key==='steps'?['changed',...last.steps.slice(1)]:key==='globalHooks'?sha('other-hooks'):false;
    assert.notEqual(last.reviewHash,m.migrationReviewHash({...last.inputs,[key]:changed}));
  }
  assert.equal(m.migrationReviewHash({b:1,a:{y:0,x:1}}),sha('{"a":{"x":1,"y":0},"b":1}'));
});
test('migration CLI dispatch preserves legacy apply routing',t=>{
  const {s}=setup(t),file=path.join(s.state,'spec.json');
  for(const [phase,expected] of [['apply-missing-hash','MIGRATION_REVIEW_HASH_REQUIRED'],['rollback','MIGRATION_REVIEW_HASH_REQUIRED'],['future','MIGRATION_PHASE_NOT_IMPLEMENTED'],['legacy','MISSING_PREVIEW']]){
    if(phase==='legacy')delete s.operation;
    fs.writeFileSync(file,JSON.stringify(s));
    const cmd=phase==='legacy'||phase==='apply-missing-hash'?'apply':phase;
    const r=spawnSync(process.execPath,[path.join(import.meta.dirname,'terminal-chat-deploy.mjs'),cmd,'--apply','--rehearsal','--spec',file],{encoding:'utf8',windowsHide:true});
    assert.equal(r.status,2);
    assert.match(r.stderr,new RegExp(expected));
  }
});

test('masked provider changes bind the persisted providers without disclosing values',async t=>{
  const {s,deps,providers}=setup(t),m=await api();
  providers.other.token='[redacted]';
  const config=JSON.parse(fs.readFileSync(s.config));
  config.agents.providers=structuredClone(providers);
  const hashes=[];
  for(const token of ['private-before','private-after']){
    config.agents.providers.other.token=token;
    fs.writeFileSync(s.config,JSON.stringify(config));
    const result=await m.migrationPreview(s,deps);
    hashes.push(result.reviewHash);
    assert.ok(!JSON.stringify(result).includes(token));
  }
  assert.notEqual(...hashes);
});
test('rollback artifact may be stored beside the evidence records',async t=>{
  const {s,deps}=setup(t),m=await api();
  const file=path.join(s.evidence,'original.bin');
  fs.copyFileSync(s.rollbackArtifact.path,file);
  s.rollbackArtifact.path=file;
  const result=await m.migrationPreflight(s,deps);
  assert.equal(result.ok,true);
  assert.equal(sha(fs.readFileSync(file)),s.rollbackArtifact.sha256);
});
test('legacy spec option preserves validation with migration field detail',async t=>{
  const {s}=setup(t),m=await api();
  assert.throws(()=>m.validateMigrationSpec({...s,globalHooks:'anything'}),{code:'MIGRATION_SPEC_INVALID',detail:'globalHooks'});
});
test('a project fail code need not contain an underscore',async t=>{
  const {s,deps}=setup(t),m=await api();
  deps.classify=()=>{throw Object.assign(Error('BLOCKED'),{code:'BLOCKED'});};
  assert.ok((await m.migrationPreflight(s,deps)).blockers.some(b=>b.code==='BLOCKED'));
});

test('CLI content is informational when provider names match',async t=>{
  const {s,deps,providers}=setup(t),m=await api();
  providers['terminal-claude']={masked:'[redacted]'};
  const result=await m.migrationPreflight(s,deps);
  assert.deepEqual(result.blockers,[]);
});
for(const side of ['cli','disk'])test('provider names must agree with '+side+' extra key',async t=>{
  const {s,deps,providers}=setup(t),m=await api();
  if(side==='cli')providers.additional={};
  else editProviders(s,p=>p.additional={});
  assert.ok((await m.migrationPreflight(s,deps)).blockers.some(b=>b.code==='PROVIDER_OVERRIDE_DRIFT'));
});
test('inputs bind raw home config bytes and the canonical unredacted providers',async t=>{
  const {s,deps,providers}=setup(t,'update-plugin'),m=await api();
  const actual=path.join(s.home,'config.json');
  s.config=path.join(s.home,'config.json');
  providers.other.token='[redacted]';
  editProviders(s,p=>p.other.token='private-original');
  const bytes=fs.readFileSync(actual), expected=m.migrationReviewHash(JSON.parse(bytes).agents.providers);
  const a=await m.migrationPreview(s,deps);
  assert.equal(a.inputs.providers,expected);
  assert.equal(a.inputs.configSha256,sha(bytes));
  fs.appendFileSync(actual,'\r\n');
  const b=await m.migrationPreview(s,deps);
  assert.equal(b.inputs.providers,expected);
  assert.equal(b.inputs.configSha256,sha(fs.readFileSync(actual)));
  assert.notEqual(a.reviewHash,b.reviewHash);
  assert.ok(!JSON.stringify(b).includes('private-original'));
});
test('linked home config blocks even with safe CLI output and a separate spec.config',async t=>{
  const {s,deps,calls}=setup(t,'update-plugin'),m=await api();
  s.config=path.join(s.home,'config.json');
  fs.linkSync(path.join(s.home,'config.json'),path.join(s.state,'other-name'));
  const r=await m.migrationPreflight(s,deps);
  assert.ok(r.blockers.some(b=>b.code==='LINK_FORBIDDEN'));
  assert.ok(calls.includes('agents.providers'));
});

test('injected reviewed registry admits preflight, fresh apply and interrupted resume',async t=>{
  const {s,deps}=setup(t,'update-plugin');
  const m=await api();
  const tools=copyDeployWithRegistry(s.rehearsalRoot,fixedRegistryDir);
  fs.unlinkSync(path.join(tools,'reviewed-paseo','0.17.4.json'));
  const isolated=await import(pathToFileURL(path.join(tools,'plugin-migration.mjs')));
  const withoutRegistry={...deps};
  delete withoutRegistry.reviewedHostOptions;
  const transaction=path.join(s.evidence,'migration-transaction.json');
  const noRegistry=await isolated.migrationPreflight(s,withoutRegistry);
  assert.deepEqual(noRegistry.blockers,[{code:'REVIEWED_HOST_UNKNOWN',detail:null},{code:'VENDOR_VERSION',detail:null}]);
  const pf=await m.migrationPreflight(s,deps);
  assert.deepEqual(pf.blockers,[]);
  const {reviewHash,steps}=await m.migrationPreview(s,deps);
  const actions=[];
  const interruption=new Error('injected interruption');
  const stepFactory=name=>({
    name,
    plan:async()=>({ok:true}),
    apply:async()=>{
      actions.push(name);
      if(actions.length===1)throw interruption;
      return {ok:true,journal:null};
    },
    verify:async()=>({ok:actions.filter(action=>action===name).length>(name===steps[0]?1:0)})
  });
  await assert.rejects(isolated.migrationApply(s,withoutRegistry,{reviewHash,stepFactory}),{code:'REVIEWED_HOST_UNKNOWN'});
  assert.deepEqual(actions,[]);
  assert.equal(fs.existsSync(transaction),false);
  await assert.rejects(m.migrationApply(s,deps,{reviewHash,stepFactory}),error=>error===interruption);
  assert.deepEqual(actions,[steps[0]]);
  const before=fs.readFileSync(transaction);
  await assert.rejects(isolated.migrationApply(s,withoutRegistry,{reviewHash,stepFactory}),{code:'REVIEWED_HOST_UNKNOWN'});
  assert.deepEqual(actions,[steps[0]]);
  assert.deepEqual(fs.readFileSync(transaction),before);
  const result=await m.migrationApply(s,deps,{reviewHash,stepFactory});
  assert.equal(result.status,'applied');
  assert.deepEqual(actions,[steps[0],...steps]);
});
