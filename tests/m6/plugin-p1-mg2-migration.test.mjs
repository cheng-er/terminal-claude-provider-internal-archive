import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fixture, reviewedHostOptions} from '../../deploy/test-support.mjs';
import {desiredProvider} from '../../deploy/engine.mjs';
import {fail,sha} from '../../deploy/platform.mjs';
import {pluginProvider} from '../../deploy/plugin-migration-activation-contract.mjs';
import * as m from '../../deploy/plugin-migration.mjs';
import {gitInstallPath, legacyHistoryInput, withoutOwnedGlobalHooks, withPluginsEnabled} from './plugin-p1-mg3c-world.mjs';

const id='terminal-claude-provider';
const migrate='migrate-plugin', update='update-plugin';
const cliSteps=()=>import('../../deploy/plugin-migration-cli-steps.mjs');
const start=['export-settings','disable-old-plugin','stop-daemon','verify-writers-exited','snapshot-and-mark-maintenance'];
const end=['verify-revision','import-settings','publish-projections','stop-management-daemon','commit-activation'];
const names={
  [migrate]:[...start,'clear-provider-override','start-management-daemon','remove-directory-plugin','install-git-plugin',...end],
  [update]:[...start,'start-management-daemon','update-git-plugin',...end]
};

function setup(t,operation=migrate){
  const spec=fixture(t);
  Object.assign(spec,{operation,stateRoot:spec.state,protectedPaths:[spec.registry],commit:'a'.repeat(40),
    remote:'https://example.org/plugin.git',pluginPath:'stage/terminal-chat',
    rollbackArtifact:{path:path.join(spec.evidence,'backup.bin'),sha256:sha('backup')}});
  fs.writeFileSync(spec.rollbackArtifact.path,'backup');
  fs.copyFileSync(spec.oldRuntime,path.join(spec.registry,'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(spec);
  withPluginsEnabled(spec);
  const runtime=JSON.parse(fs.readFileSync(spec.oldRuntime));
  const config=JSON.parse(fs.readFileSync(spec.config)), providers=config.agents.providers;
  const state={running:true,wrongRevision:false,pid:42000,createdAt:'2026-11-21T00:00:00.000Z',seq:0};
  const git=(ref,uuid='u2')=>({id,path:gitInstallPath(spec,uuid),enabled:false,status:'disabled',installation:{identity:{kind:'git',remote:spec.remote,pluginPath:spec.pluginPath},currentRevision:ref}});
  if(operation===migrate){
    spec.liveDirectoryPlugin=path.join(spec.install,'provider');
    fs.mkdirSync(spec.liveDirectoryPlugin);
    spec.legacyHistory=legacyHistoryInput(spec);
    providers['terminal-claude']=desiredProvider(spec,runtime);
    state.row={id,path:spec.liveDirectoryPlugin,enabled:true,status:'running',installation:{identity:{kind:'directory',path:spec.liveDirectoryPlugin}}};
  }else{
    state.row={...git('b'.repeat(40),'u1'),enabled:true,status:'running'};
    providers['terminal-claude']=pluginProvider(spec,runtime,state.row.path);
  }
  fs.writeFileSync(spec.config,JSON.stringify(config));
  const calls=[],methods={
    list:()=>structuredClone(state.row?[state.row]:[]),
    daemonStatus:()=>({localDaemon:state.running?'running':'stopped',...(state.running?{pid:state.pid}:{})}),
    daemonStart:()=>{state.running=true;state.seq+=1;state.pid=42000+state.seq;state.createdAt='2026-11-21T00:00:'+String(state.seq).padStart(2,'0')+'.000Z';},daemonStop:()=>{state.running=false;},
    remove:()=>{assert.ok(state.row);state.row=null;},
    disable:()=>{state.row.enabled=false;},enable:()=>{state.row.enabled=true;},
    install:({ref})=>{assert.equal(state.row,null);state.row=git(state.wrongRevision?'0'.repeat(40):ref);},
    update:({ref})=>{state.row=git(ref);},
    configGet:key=>({path:key,set:true,value:providers})
  };
  const pluginCli=Object.fromEntries(Object.entries(methods).map(([key,fn])=>[key,async(...args)=>{
    const expected={install:[{remote:spec.remote,ref:spec.commit,pluginPath:spec.pluginPath}],update:[{ref:args[0]?.ref}],configGet:['agents.providers']};
    assert.deepEqual(args,expected[key]??[]);
    if(key==='update')assert.match(args[0].ref,/^[0-9a-f]{40}$/);
    calls.push(key);return fn(...args);
  }]));
  const deps={reviewedHostOptions:reviewedHostOptions(spec),pluginCli,pluginRevision:list=>{
    const row=list.find(p=>p.id===id);
    return {found:!!row,enabled:row?.enabled??null,status:row?.status??null,kind:row?.installation.identity.kind??null,currentRevision:row?.installation.currentRevision??null};
  },classify:async()=>({items:[],counts:{},blocking:false}),
    processIdentity:pid=>state.running&&pid===state.pid?{pid:state.pid,createdAt:state.createdAt,commandSha256:sha('paseo')}:null};
  const data=new Set(), trace=[];
  const fake=name=>({name,plan:()=>({summary:{name},digest:m.migrationReviewHash({name})}),
    apply:()=>{data.add(name);return {journal:{name}};},verify:()=>({ok:data.has(name),code:'DATA_MISSING'}),
    rollback:()=>{assert.fail('unexpected rollback');},...(name==='commit-activation'?{final:()=>({ok:data.has(name),code:'ACTIVATION_MISSING'})}:{})});
  const tx=path.join(spec.evidence,'migration-transaction.json'),lock=path.join(spec.evidence,'migration.lock');
  const controls={};
  async function prepare(){
    const preview=await m.migrationPreview(spec,deps);
    const {cliStepFactory}=await cliSteps();
    const stepFactory=(name,context)=>{
      const step=cliStepFactory(name,context)??fake(name);
      return Object.fromEntries(Object.entries(step).map(([method,fn])=>[method,typeof fn!=='function'?fn:async(...args)=>{
        trace.push([name,method]);
        await controls.before?.(name,method,...args);
        const result=await fn(...args);
        return await controls.after?.(name,method,result)??result;
      }]));
    };
    const apply=(hash=preview.reviewHash)=>m.migrationApply(spec,deps,{reviewHash:hash,stepFactory});
    const verify=()=>m.migrationVerify(spec,deps,{stepFactory});
    return {apply,verify,stepFactory,preview};
  }
  return {spec,state,calls,deps,data,trace,controls,prepare,tx,lock,read:()=>JSON.parse(fs.readFileSync(tx))};
}
function count(calls,name){return calls.filter(c=>c===name).length;}
function evidence(s){return fs.readdirSync(s.evidence).map(n=>{
  const p=path.join(s.evidence,n);
  return [n,fs.statSync(p,{bigint:true}).mtimeNs,sha(fs.readFileSync(p))];
});}
for(const operation of [migrate,update]){
  test(operation+' applies once and verifies final conditions read only',async t=>{
    const f=setup(t,operation),{apply,verify,preview}=await f.prepare();
    await apply();
    const tx=f.read();
    assert.deepEqual([tx.version,tx.operation,tx.reviewHash,tx.status],[1,operation,preview.reviewHash,'applied']);
    assert.deepEqual(tx.steps.map(r=>r.name),names[operation]);
    assert.ok(tx.steps.every(r=>r.state==='verified'&&r.plan.digest===m.migrationReviewHash(r.plan.summary)));
    const snapshot=evidence(f.spec);
    f.trace.length=0;
    assert.deepEqual(await verify(),{ok:true});
    assert.deepEqual(f.trace,[['verify-revision','final'],['stop-management-daemon','final'],['commit-activation','final']]);
    const n=f.calls.length;
    await apply();
    assert.equal(f.calls.length,n);
    assert.deepEqual(evidence(f.spec),snapshot);
    const writes=['disable','daemonStop','daemonStart','remove','install','update','enable'];
    assert.deepEqual(writes.map(w=>count(f.calls,w)),operation===migrate?[1,2,1,1,1,0,0]:[1,2,1,0,0,1,0]);
  });
  for(const target of names[operation])for(const point of ['before-apply','after-effect','before-verify']){
    test([operation,target,point].join(' '),async t=>{
      const f=setup(t,operation),{apply}=await f.prepare(),boom=Error('interrupt');
      function cut(name,method){
        if(name===target&&method===(point==='before-verify'?'verify':'apply'))throw boom;
      }
      f.controls[point==='after-effect'?'after':'before']=cut;
      await assert.rejects(apply(),e=>e===boom);
      const tx=f.read(), row=tx.steps.find(r=>r.name===target);
      assert.equal(tx.status,'interrupted');
      assert.equal(row.state,point==='before-verify'?'applied':'applying');
      assert.equal(fs.existsSync(f.lock),false);
      const done=tx.steps.filter(r=>r.state==='verified').map(r=>r.name);
      const previewCalls=count(f.calls,'configGet'),listCalls=count(f.calls,'list');
      f.controls.before=(name,method)=>{
        if(f.trace.length===1)assert.equal(count(f.calls,'list'),listCalls);
        assert.ok(!done.includes(name));
        if(name===target)assert.notEqual(method,'plan');
      };
      delete f.controls.after;
      f.trace.length=0;
      await apply();
      assert.deepEqual(f.trace[0],[target,'verify']);
      assert.equal(f.read().status,'applied');
      assert.equal(count(f.calls,'configGet'),previewCalls);
      assert.deepEqual(['remove','install','update'].map(k=>count(f.calls,k)),operation===migrate?[1,1,0]:[0,0,1]);
    });
  }
}
test('review mismatch preserves evidence and failed transactions retain maintenance',async t=>{
  const f=setup(t),{apply,verify,preview,stepFactory}=await f.prepare();
  const before=evidence(f.spec);
  await assert.rejects(apply('stale'),{code:'STALE_MIGRATION_PREVIEW'});
  assert.deepEqual(evidence(f.spec),before);
  f.state.wrongRevision=true;
  await assert.rejects(apply(),{code:'MIGRATION_REVISION_MISMATCH'});
  const tx=f.read();
  assert.equal(tx.status,'failed');
  assert.equal(tx.steps.find(r=>r.name==='install-git-plugin').state,'failed');
  assert.ok(f.data.has('snapshot-and-mark-maintenance'));
  assert.ok(!f.trace.some(([name,method])=>method==='rollback'||name==='verify-revision'));
  const failed=evidence(f.spec),n=f.calls.length;
  await assert.rejects(verify(),{code:'MIGRATION_NOT_APPLIED'});
  await assert.rejects(apply(),{code:'MIGRATION_FAILED_NEEDS_ROLLBACK'});
  await assert.rejects(apply('other'),{code:'MIGRATION_REVIEW_MISMATCH'});
  const changed={...f.spec,operation:update};delete changed.liveDirectoryPlugin;delete changed.legacyHistory;
  await assert.rejects(m.migrationApply(changed,f.deps,{reviewHash:preview.reviewHash,stepFactory}),{code:'MIGRATION_REVIEW_MISMATCH'});
  assert.equal(f.calls.length,n);assert.deepEqual(evidence(f.spec),failed);
});
test('final checks detect drift, independent revision readback and journal tampering',async t=>{
  const f=setup(t),{apply,verify}=await f.prepare();
  await assert.rejects(verify(),{code:'MIGRATION_NOT_APPLIED'});
  await apply();
  const runningId={pid:f.state.pid,createdAt:f.state.createdAt};
  f.state.running=true;
  await assert.rejects(verify(),{code:'MANAGEMENT_DAEMON_STILL_RUNNING'});
  f.state.pid=runningId.pid+100;f.state.createdAt='2026-11-21T01:00:00.000Z';
  assert.deepEqual(await verify(),{ok:true});
  f.state.running=false;
  f.controls.after=(name,method)=>{if(name==='commit-activation'&&method==='final')f.state.row.installation.currentRevision='c'.repeat(40);};
  await assert.rejects(verify(),{code:'MIGRATION_REVISION_MISMATCH'});
  const tx=f.read();
  for(const edit of [a=>a.pop(),a=>a.reverse(),a=>a[0].state='pending']){
    const copy=structuredClone(tx);edit(copy.steps);fs.writeFileSync(f.tx,JSON.stringify(copy));
    f.trace.length=0;await assert.rejects(verify(),{code:'MIGRATION_JOURNAL_INCOMPLETE'});assert.deepEqual(f.trace,[]);
  }
});
test('concurrent writer excluded and stale lock takeover recorded',async t=>{
  const f=setup(t),{apply}=await f.prepare();
  let enter,release;
  const entered=new Promise(resolve=>enter=resolve),held=new Promise(resolve=>release=resolve);
  const stale={pid:2147483646,createdAt:'133000000000000000'};
  fs.writeFileSync(f.lock,JSON.stringify(stale));
  f.controls.before=async(name,method)=>{if(name==='export-settings'&&method==='apply'){enter();await held;}};
  const first=apply();
  await Promise.race([entered,first.then(()=>assert.fail('never entered'))]);
  try{
    const owner=JSON.parse(fs.readFileSync(f.lock));
    assert.equal(owner.pid,process.pid);assert.match(owner.createdAt,/^\d+$/);
    await assert.rejects(apply(),{code:'MIGRATION_LOCKED'});
  }finally{release();await first;}
  assert.ok(JSON.stringify(f.read()).includes(String(stale.pid)));
  assert.equal(fs.existsSync(f.lock),false);
});
test('CLI step preconditions, idempotence and rollback',async t=>{
  const f=setup(t),{cliStepFactory}=await cliSteps(),ctx={spec:f.spec,deps:f.deps};
  assert.equal(cliStepFactory('export-settings',ctx),null);
  for(const name of ['disable-old-plugin','stop-daemon','start-management-daemon','stop-management-daemon','remove-directory-plugin','install-git-plugin','update-git-plugin','verify-revision']){
    const step=cliStepFactory(name,ctx);
    assert.equal(step.name,name);assert.equal(Object.hasOwn(step,'final'),['verify-revision','stop-management-daemon'].includes(name));
    if(name==='remove-directory-plugin'){
      f.state.row.installation.identity.path+='drift';
      await assert.rejects(step.plan());f.state.row.installation.identity.path=f.spec.liveDirectoryPlugin;
    }
    if(name==='update-git-plugin')f.state.row.installation.currentRevision='b'.repeat(40);
    if(name==='stop-management-daemon')f.state.running=true;
    const plan=await step.plan(),{journal}=await step.apply(plan);
    const writes=f.calls.filter(k=>!['list','daemonStatus'].includes(k)).length;
    await step.apply(plan);
    assert.equal(f.calls.filter(k=>!['list','daemonStatus'].includes(k)).length,writes);
    assert.equal((await step.verify(plan)).ok,true);
    const result=await step.rollback(journal);
    if(name==='remove-directory-plugin')assert.deepEqual(result,{ok:false,code:'ROLLBACK_REQUIRES_CHAIN'});
    else assert.equal(result.ok,true);
    if(name==='install-git-plugin'){assert.equal(f.state.row,null);await step.apply(plan);}
    if(name==='update-git-plugin'){assert.equal(f.state.row.installation.currentRevision,'b'.repeat(40));await step.apply(plan);}
    if(name==='disable-old-plugin')assert.equal(f.state.row.enabled,true);
  }
});
test('legacy overlap and mismatched config reject migration spec',t=>{
  const {spec}=setup(t);
  assert.throws(()=>m.validateMigrationSpec({...spec,backup:spec.install}),{code:'MIGRATION_SPEC_INVALID'});
});
test('normalized config must match home config ignoring case',t=>{
  const {spec}=setup(t);
  assert.throws(()=>m.validateMigrationSpec({...spec,config:path.join(spec.state,'config.json')}),{code:'MIGRATION_SPEC_INVALID',detail:'config'});
  assert.doesNotThrow(()=>m.validateMigrationSpec({...spec,config:spec.config.toUpperCase()}));
});
test('classify errors by native errno or syscall and preserve project codes',async t=>{
  const f=setup(t);
  for(const [fn,code,detail] of [
    [()=>{throw Object.assign(Error(),{code:'EAI_AGAIN',errno:-3001,syscall:'getaddrinfo'});},'PREFLIGHT_IO_ERROR','EAI_AGAIN'],
    [()=>{throw Object.assign(Error(),{code:'UNKNOWN',errno:-1});},'PREFLIGHT_IO_ERROR','UNKNOWN'],
    [()=>{throw Object.assign(Error(),{code:'NATIVE',syscall:'read'});},'PREFLIGHT_IO_ERROR','NATIVE'],
    [()=>fs.readFileSync(path.join(f.spec.home,'absent')),'PREFLIGHT_IO_ERROR','ENOENT'],
    [()=>fail('BLOCKED'),'BLOCKED',null]
  ]){
    f.deps.classify=fn;
    assert.deepEqual((await m.migrationPreflight(f.spec,f.deps)).blockers,[{code,detail}]);
  }
});

test('writer entering during first preview is reported as locked',async t=>{
  const f=setup(t),{apply}=await f.prepare();
  const reading=Promise.withResolvers(),resume=Promise.withResolvers(),writing=Promise.withResolvers(),release=Promise.withResolvers();
  const classify=f.deps.classify;
  f.deps.classify=async()=>{f.deps.classify=classify;reading.resolve();await resume.promise;return classify();};
  const slow=apply();
  await reading.promise;
  f.controls.before=async(name,method)=>{if(name==='export-settings'&&method==='apply'){writing.resolve();await release.promise;}};
  const fast=apply();
  try{
    await Promise.race([writing.promise,fast]);
    resume.resolve();
    await assert.rejects(slow,{code:'MIGRATION_LOCKED'});
  }finally{resume.resolve();release.resolve();await fast;}
});
test('existing invalid journal cannot become a fresh transaction',async t=>{
  const f=setup(t),{apply}=await f.prepare();
  fs.writeFileSync(f.tx,'null');
  const before=evidence(f.spec),n=f.calls.length;
  await assert.rejects(apply(),{code:'MIGRATION_JOURNAL_INCOMPLETE'});
  assert.deepEqual(evidence(f.spec),before);assert.equal(f.calls.length,n);
});

test('persist full restore and pass disk plans to fresh step instances',async t=>{
  const f=setup(t),{preview,stepFactory}=await f.prepare(),name='export-settings';
  const bytes=Buffer.from([0,254,255]).toString('base64'),restore={files:[{existed:true,beforeBase64:bytes}]};
  const summary={name},planned={summary,digest:m.migrationReviewHash(summary),restore,extra:['kept']};
  const expected=structuredClone(planned),boom=Error('restart');
  let done=false;
  function factory(first){
    return (key,ctx)=>key!==name?stepFactory(key,ctx):{
      name,plan(){assert.ok(first);return planned;},
      apply(plan){
        assert.deepEqual(plan,expected);
        assert.deepEqual(f.read().steps[0].plan,expected);
        assert.notStrictEqual(plan,planned);
        plan.restore.files.length=0;
        if(first)throw boom;
        done=true;
        return {journal:{beforeBase64:bytes}};
      },
      verify(plan){assert.deepEqual(plan,expected);plan.extra.length=0;return {ok:done,code:'NOT_APPLIED'};},
      final(plan){assert.deepEqual(plan,expected);return {ok:true};},
      rollback(){assert.fail('unexpected rollback');}
    };
  }
  const apply=fn=>m.migrationApply(f.spec,f.deps,{reviewHash:preview.reviewHash,stepFactory:fn});
  await assert.rejects(apply(factory(true)),error=>error===boom);
  assert.deepEqual(f.read().steps[0].plan,expected);
  planned.restore=null;
  await apply(factory(false));
  assert.deepEqual(f.read().steps[0].plan,expected);
  assert.deepEqual(await m.migrationVerify(f.spec,f.deps,{stepFactory:factory(false)}),{ok:true});
});
test('non-JSON plans reject without persisting a journal or applying effects',async t=>{
  const f=setup(t),{preview,stepFactory}=await f.prepare(),before=evidence(f.spec);
  const circular={};circular.self=circular;
  for(const restore of [{fn(){}},{nested:[{value:undefined}]},circular,{n:1n},{n:NaN}]){
    const factory=(name,ctx)=>{
      const step=stepFactory(name,ctx);
      return {...step,async plan(){return {...await step.plan(),restore};}};
    };
    await assert.rejects(m.migrationApply(f.spec,f.deps,{reviewHash:preview.reviewHash,stepFactory:factory}),{code:'MIGRATION_PLAN_NOT_SERIALIZABLE'});
    assert.deepEqual(evidence(f.spec),before);assert.equal(f.data.size,0);
    assert.ok(!f.trace.some(([,method])=>method==='apply'||method==='rollback'));
  }
});
test('CLI rollback can recover the pre-effect state from the disk plan',async t=>{
  const f=setup(t),{apply}=await f.prepare(),boom=Error('after disable');
  f.controls.after=(name,method)=>{if(name==='disable-old-plugin'&&method==='apply')throw boom;};
  await assert.rejects(apply(),e=>e===boom);
  const row=f.read().steps.find(step=>step.name==='disable-old-plugin');
  assert.equal(row.state,'applying');assert.equal(row.journal,null);assert.equal(f.state.row.enabled,false);
  const {cliStepFactory}=await cliSteps();
  const step=cliStepFactory(row.name,{spec:f.spec,deps:f.deps});
  assert.equal((await step.rollback(row.journal,row.plan)).ok,true);
  assert.equal(f.state.row.enabled,true);
});
