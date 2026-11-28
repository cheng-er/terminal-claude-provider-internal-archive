import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as m from './engine.mjs';
import {copyDeployWithRegistry,fixture,options,reviewedHostOptions} from './test-support.mjs';
function setup(t){const s=fixture(t);const f=path.join(s.registry,'managed','terminal-test.json');fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify({acpSessionId:'terminal-test',agentId:'agent-test',state:'close-timeout',title:'test',runId:'run-test',notice:{kind:'close-timeout'},error:'timeout'})+'\r\n');const a=path.join(s.home,'.paseo/agents/project/agent-test.json');fs.mkdirSync(path.dirname(a),{recursive:true});fs.writeFileSync(a,JSON.stringify({id:'agent-test',archivedAt:'2026-11-11T03:28:50Z'}));return {s,f,a};}
test('resolve preview is read-only, apply clears gate, rollback restores exact bytes',async t=>{const {s,f}=setup(t),before=fs.readFileSync(f);const p=await m.resolveCloseTimeout(s,options);assert.equal(p.records[0].afterState,'archived');assert.deepEqual(fs.readFileSync(f),before);assert.equal(fs.existsSync(s.backup),false);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});const b=JSON.parse(fs.readFileSync(f));assert.equal(b.notice,null);assert.equal(b.error,null);assert.equal((await m.preflight(s,options)).ok,true);const r=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:r.reviewHash});assert.deepEqual(fs.readFileSync(f),before);assert.equal((await m.preflight(s,options)).ok,false);});
for(const [label,change,code]of [
 ['bad JSON',({f})=>fs.writeFileSync(f,'{'),'CT_RECORD_INVALID'],
 ['filename mismatch',({f})=>fs.renameSync(f,path.join(path.dirname(f),'wrong.json')),'CT_RECORD_INVALID'],
 ['wrong state',({f})=>fs.writeFileSync(f,JSON.stringify({acpSessionId:'terminal-test',state:'running'})),'CT_NOT_FOUND'],
 ['outside managed',({s,f})=>fs.renameSync(f,path.join(s.registry,'wrong.json')),'CT_RECORD_INVALID'],
 ['not archived',({a})=>fs.writeFileSync(a,JSON.stringify({id:'agent-test'})),'CT_AGENT_NOT_ARCHIVED'],
 ['missing agent',({a})=>fs.unlinkSync(a),'CT_AGENT_NOT_FOUND']
])test('resolve refuses '+label,async t=>{const x=setup(t);change(x);await assert.rejects(m.resolveCloseTimeout(x.s,options),{code});});
for(const kind of ['daemon-app-plugin','bridge-launcher-claude'])test('resolve refuses live '+kind,async t=>{const {s}=setup(t);await assert.rejects(m.resolveCloseTimeout(s,{...options,boundaries:{...options.boundaries,inventory:()=>[{pid:999,kind}]}}),{code:'PASEO_NOT_FULLY_EXITED'});});
test('resolve refuses unverified lock and incomplete coordinator',async t=>{const {s}=setup(t);fs.writeFileSync(path.join(s.registry,'coordinator.lock'),'{}');await assert.rejects(m.resolveCloseTimeout(s,options),{code:'UNVERIFIED_COORDINATOR_LOCK'});await assert.rejects(m.resolveCloseTimeout(s,{...options,boundaries:{...options.boundaries,inventory:()=>[{pid:999,kind:'coordinator'}]}}),{code:'CT_COORDINATOR_IDENTITY'});});
test('changed bytes and stale reviewHash cannot apply',async t=>{const {s,f}=setup(t);const p=await m.resolveCloseTimeout(s,options);fs.appendFileSync(f,' ');await assert.rejects(m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash}),{code:'CT_STALE_PREVIEW'});const p2=await m.resolveCloseTimeout(s,options);await assert.rejects(m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash}),{code:'REVIEW_REQUIRED'});assert.notEqual(p.reviewHash,p2.reviewHash);});
test('apply refuses archive evidence changed since preview',async t=>{const {s,a}=setup(t),p=await m.resolveCloseTimeout(s,options);fs.appendFileSync(a,' ');await assert.rejects(m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash}),{code:'CT_STALE_PREVIEW'});});
test('apply refuses coordinator lock appearing after preview',async t=>{const {s}=setup(t),p=await m.resolveCloseTimeout(s,options);fs.writeFileSync(path.join(s.registry,'coordinator.lock'),'{}');await assert.rejects(m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash}),{code:'UNVERIFIED_COORDINATOR_LOCK'});});
test('resolve refuses process exclusion bypass',async t=>{const {s}=setup(t);s.excludePids=[999];await assert.rejects(m.resolveCloseTimeout(s,options),{code:'CT_PROCESS_EXCLUSIONS_FORBIDDEN'});});
test('resolve finishes bindings, intent and interactions; rollback restores all bytes',async t=>{
 const {s,f}=setup(t),bf=path.join(s.registry,'bindings.json'),int=path.join(s.registry,'intents/terminal-test.json'),interaction=path.join(s.registry,'interactions/run-test/one.json');
 fs.writeFileSync(bf,JSON.stringify({bindings:{term:{managed:true,agentId:'agent-test',archived:false}}}));fs.mkdirSync(path.dirname(int),{recursive:true});fs.writeFileSync(int,JSON.stringify({acpSessionId:'terminal-test',agentId:'agent-test',activateRequest:'act'}));fs.mkdirSync(path.dirname(interaction),{recursive:true});fs.writeFileSync(interaction,'{"kind":"question"}');
 const files=[f,bf,int,interaction],before=files.map(x=>fs.readFileSync(x));const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});
 assert.equal(JSON.parse(fs.readFileSync(bf)).bindings.term.archived,true);assert.equal(fs.existsSync(int),false);assert.equal(fs.existsSync(interaction),false);
 const r=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:r.reviewHash});files.forEach((x,i)=>assert.deepEqual(fs.readFileSync(x),before[i]));assert.equal(fs.existsSync(path.join(s.registry,'intents-done/terminal-test.json')),false);
});
test('rollback refuses target changes instead of overwriting new state',async t=>{const {s,f}=setup(t);const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});fs.appendFileSync(f,' ');await assert.rejects(m.rollbackCloseTimeout(s,options),{code:'CT_ROLLBACK_CONFLICT'});});
test('verified coordinator is stopped normally before resolve writes',async t=>{
 const {s}=setup(t),lock=path.join(s.registry,'coordinator.lock');const p={pid:999001,kind:'coordinator',createdAt:'2026-11-14T00:00:00Z',command:'isolated coordinator'};let alive=true,clock=0;
 fs.writeFileSync(lock,JSON.stringify({pid:p.pid,token:'isolated-test-token'}));const {sha}=await import('./platform.mjs');
 const toolIdentity={pid:process.pid,createdAt:new Date().toISOString(),commandSha256:'a'.repeat(64)};
 const o={...options,boundaries:{...options.boundaries,inventory:()=>alive?[p]:[],processIdentity:pid=>pid===toolIdentity.pid?toolIdentity:pid===p.pid?{pid,createdAt:p.createdAt,commandSha256:sha(p.command)}:null,now:()=>clock,sleep:async()=>{assert.equal(JSON.parse(fs.readFileSync(path.join(s.registry,'stop-request.json'))).token,'isolated-test-token');alive=false;clock+=500;fs.unlinkSync(lock);}}};
 const preview=await m.resolveCloseTimeout(s,o);const applyOptions={...o,apply:true,reviewHash:preview.reviewHash};
 assert.equal((await m.resolveCloseTimeout(s,applyOptions)).ok,true);assert.equal(alive,false);
});
test('multiple records sharing binding writes roll back in reverse byte order',async t=>{const {s,f}=setup(t);const second=path.join(path.dirname(f),'terminal-two.json');fs.writeFileSync(second,JSON.stringify({...JSON.parse(fs.readFileSync(f)),acpSessionId:'terminal-two',agentId:'agent-two'}));const a=path.join(s.home,'.paseo/agents/project/agent-two.json');fs.writeFileSync(a,JSON.stringify({id:'agent-two',archivedAt:'2026-11-11Z'}));const bf=path.join(s.registry,'bindings.json');fs.writeFileSync(bf,JSON.stringify({bindings:{one:{managed:true,agentId:'agent-test',archived:false},two:{managed:true,agentId:'agent-two',archived:false}}}));const original=[f,second,bf].map(x=>fs.readFileSync(x));const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});const r=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:r.reviewHash});[f,second,bf].forEach((x,i)=>assert.deepEqual(fs.readFileSync(x),original[i]));});
test('interrupted resolve retains journal and can restore already written records',async t=>{const {s,f}=setup(t),before=fs.readFileSync(f);const second=path.join(path.dirname(f),'terminal-z.json');fs.writeFileSync(second,JSON.stringify({...JSON.parse(before),acpSessionId:'terminal-z'}));const int=path.join(s.registry,'intents/terminal-z.json');fs.mkdirSync(path.dirname(int),{recursive:true});fs.writeFileSync(int,JSON.stringify({agentId:'wrong',acpSessionId:'terminal-z'}));const p=await m.resolveCloseTimeout(s,options);await assert.rejects(m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash}),{code:'CT_INTENT_IDENTITY'});assert.equal(JSON.parse(fs.readFileSync(f)).state,'archived');const r=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:r.reviewHash});assert.deepEqual(fs.readFileSync(f),before);});

function deploymentSetup(t){
 const {s,f,a}=setup(t);
 const managed=JSON.parse(fs.readFileSync(f)),agent=JSON.parse(fs.readFileSync(a));
 const {agentId,acpSessionId,runId}=managed,terminalId='pty-test',workspaceId='workspace-test';
 const sessionId='00000000-0000-4000-8000-000000000001';
 fs.writeFileSync(f,JSON.stringify({...managed,v:1,terminalId,workspaceId,claudeSessionId:sessionId,startedAt:agent.archivedAt}));
 const provider='terminal-claude';
 fs.writeFileSync(a,JSON.stringify({...agent,provider,cwd:s.home,createdAt:agent.archivedAt,updatedAt:agent.archivedAt,
   persistence:{provider,sessionId:acpSessionId}}));
 const registration={v:1,runId,terminalId,sessionId,workspaceId,managedAgentId:agentId,managedSessionId:acpSessionId,
   cwd:s.home,transcriptPath:path.join(s.home,'synthetic.jsonl'),startId:'start-test',ended:true};
 fs.mkdirSync(path.join(s.registry,'runs'),{recursive:true});
 for(const file of [terminalId,'runs/'+runId])fs.writeFileSync(path.join(s.registry,file+'.json'),JSON.stringify(registration));
 fs.writeFileSync(path.join(s.registry,'bindings.json'),JSON.stringify({v:1,bindings:{
   [terminalId]:{agentId,acpSessionId,runId,managed:true,archived:false}
 }}));
 return {s,f};
}

test('deployment rollback must precede close-timeout rollback in preview and apply',async t=>{
 const {s,f}=deploymentSetup(t),before=fs.readFileSync(f),p=await m.resolveCloseTimeout(s,options);
 await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});const old=await m.rollbackCloseTimeout(s,options);
 const deployment={...s,backup:path.join(s.rehearsalRoot,'deploy-backup'),evidence:path.join(s.rehearsalRoot,'deploy-evidence')};
 assert.equal((await m.preflight(deployment,options)).ok,true);const pv=await m.preview(deployment,options);await m.apply(deployment,{...options,apply:true,reviewHash:pv.reviewHash});
 const archived=fs.readFileSync(f),block={code:'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED',next:'先按部署轮次 rollback 回退'};
 await assert.rejects(m.rollbackCloseTimeout(s,options),block);
 await assert.rejects(m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:old.reviewHash}),block);
 assert.deepEqual(fs.readFileSync(f),archived);const rb=await m.rollback(deployment,options);await m.rollback(deployment,{...options,apply:true,reviewHash:rb.reviewHash});
 assert.equal(fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json')),false);
 const cr=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:cr.reviewHash});assert.deepEqual(fs.readFileSync(f),before);
 assert.equal((await m.preflight(deployment,options)).ok,false);
});
test('invalid registry errors identify only the relative file, including unrelated bad JSON',async t=>{
 const {s,f}=setup(t);fs.writeFileSync(f,'PRIVATE_CONTENT_SENTINEL');await assert.rejects(m.resolveCloseTimeout(s,options),{code:'CT_RECORD_INVALID',file:'managed/terminal-test.json'});
 fs.unlinkSync(f);const bad=path.join(s.registry,'recovery-access/broken.json');fs.mkdirSync(path.dirname(bad),{recursive:true});fs.writeFileSync(bad,Buffer.alloc(29));
 await assert.rejects(m.resolveCloseTimeout(s,options),{code:'CT_RECORD_INVALID',file:'recovery-access/broken.json'});
});
test('CLI reports safe relative file and deployment rollback guidance',async t=>{
 const {spawnSync}=await import('node:child_process');const {s,f}=setup(t);
 s.claudePath=path.join(s.rehearsalRoot,'absent-claude.exe');
 const tools=copyDeployWithRegistry(s.rehearsalRoot,reviewedHostOptions(s).registryDir);
 const spec=path.join(s.rehearsalRoot,'spec.json'),names=path.join(s.rehearsalRoot,'names.json');fs.writeFileSync(spec,JSON.stringify(s));fs.writeFileSync(names,'[]');
 const original=fs.readFileSync(f);fs.writeFileSync(f,'PRIVATE_CONTENT_SENTINEL');
 const run=(phase,extra=[])=>spawnSync(process.execPath,[path.join(tools,'terminal-chat-deploy.mjs'),phase,'--spec',spec,'--existing-server-names',names,'--rehearsal',...extra],{encoding:'utf8',windowsHide:true});
 const invalid=run('resolve-close-timeout');assert.equal(invalid.status,2);const detail=JSON.parse(invalid.stderr.trim().split(/\r?\n/).at(-1));assert.equal(detail.file,'managed/terminal-test.json');assert.equal(detail.code,'CT_RECORD_INVALID');assert.equal(invalid.stderr.includes('PRIVATE_CONTENT_SENTINEL'),false);assert.equal(invalid.stderr.includes(s.registry),false);
 fs.writeFileSync(f,original);
 const reviewed=await m.resolveCloseTimeout(s,options);
 await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:reviewed.reviewHash});
 fs.writeFileSync(path.join(s.registry,'terminal-chat-runtime.json'),'{}');
 for(const extra of [[],['--apply','--review-hash','stale']]){const result=run('rollback-close-timeout',extra);assert.equal(result.status,2);const error=JSON.parse(result.stderr.trim().split(/\r?\n/).at(-1));assert.equal(error.code,'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED');assert.equal(error.next,'先按部署轮次 rollback 回退');}
});

test('interrupted deploy before runtime must roll back before close-timeout rollback',async t=>{
 const {s,f}=deploymentSetup(t),original=fs.readFileSync(f);const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});
 const ct=await m.rollbackCloseTimeout(s,options),archived=fs.readFileSync(f);
 const deployment={...s,backup:path.join(s.rehearsalRoot,'deploy-backup'),evidence:path.join(s.rehearsalRoot,'deploy-evidence')};
 assert.equal((await m.preflight(deployment,options)).ok,true);const pv=await m.preview(deployment,options);
 await assert.rejects(m.apply(deployment,{...options,apply:true,reviewHash:pv.reviewHash,boundaries:{...options.boundaries,afterWrite:op=>{if(op.label==='code')throw Object.assign(Error('CT_TEST_CODE_INTERRUPTION'),{code:'CT_TEST_CODE_INTERRUPTION'});}}}),{code:'CT_TEST_CODE_INTERRUPTION'});
 const journal=JSON.parse(fs.readFileSync(path.join(deployment.evidence,'transaction.json')));
 assert.equal(journal.status,'interrupted');assert.deepEqual(journal.ops.map(op=>op.label),['suspend-hooks','code']);assert.equal(fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json')),false);
 console.log('WINDOW '+JSON.stringify({labels:journal.ops.map(op=>op.label),status:journal.status,runtimeExists:false}));
 const block={code:'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED',next:'先按部署轮次 rollback 回退'};
 await assert.rejects(m.rollbackCloseTimeout(s,options),block);
 await assert.rejects(m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:ct.reviewHash}),block);
 assert.deepEqual(fs.readFileSync(f),archived);
 const rb=await m.rollback(deployment,options);await m.rollback(deployment,{...options,apply:true,reviewHash:rb.reviewHash});
 const done=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:done.reviewHash});assert.deepEqual(fs.readFileSync(f),original);
});

test('all deployment target fingerprints gate preview and old reviewHash apply',async t=>{
 const {s,f}=setup(t);const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});const ct=await m.rollbackCloseTimeout(s,options),archived=fs.readFileSync(f);
 for(const target of ['install-change','install-add','install-delete','settings','config','oldRuntime','legacyManifest','runtime'])await t.test(target,async t=>{
  const file=target==='runtime'?path.join(s.registry,'terminal-chat-runtime.json'):target==='install-add'?path.join(s.install,'unowned.txt'):target.startsWith('install-')?path.join(s.install,'bridge.mjs'):s[target];
  const before=fs.existsSync(file)?fs.readFileSync(file):null;
  try{
   if(target==='install-delete')fs.unlinkSync(file);else if(before)fs.appendFileSync(file,' ');else fs.writeFileSync(file,'{}');
   const block={code:'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED',next:'先按部署轮次 rollback 回退'};await assert.rejects(m.rollbackCloseTimeout(s,options),block);await assert.rejects(m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:ct.reviewHash}),block);assert.deepEqual(fs.readFileSync(f),archived);
  }finally{
   if(before===null){if(fs.existsSync(file))fs.unlinkSync(file);}
   else fs.writeFileSync(file,before);
  }
  assert.equal((await m.rollbackCloseTimeout(s,options)).dryRun,true);
 });
});
test('legacy close-timeout journal without target fingerprints fails closed',async t=>{
 const {s}=setup(t);const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});const file=path.join(s.evidence,'transaction.json'),tx=JSON.parse(fs.readFileSync(file));delete tx.deploymentBaseline;fs.writeFileSync(file,JSON.stringify(tx));await assert.rejects(m.rollbackCloseTimeout(s,options),{code:'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED'});
});
test('deployment target drift detected after taking registry lock prevents restoration',async t=>{
 const {s,f}=setup(t);const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});const ct=await m.rollbackCloseTimeout(s,options),before=fs.readFileSync(f),config=fs.readFileSync(s.config);let changed=false,insideCalls=0;
 const o={...options,apply:true,reviewHash:ct.reviewHash,boundaries:{...options.boundaries,inventory:()=>{if(fs.existsSync(path.join(s.registry,'coordinator.lock'))&&!changed&&++insideCalls===2){changed=true;fs.appendFileSync(s.config,' ');}return[];}}};
 await assert.rejects(m.rollbackCloseTimeout(s,o),{code:'CT_ROLLBACK_AFTER_DEPLOY_ROLLBACK_REQUIRED'});assert.equal(changed,true);assert.deepEqual(fs.readFileSync(f),before);fs.writeFileSync(s.config,config);
 const retry=await m.rollbackCloseTimeout(s,options);assert.equal((await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:retry.reviewHash})).ok,true);
});
