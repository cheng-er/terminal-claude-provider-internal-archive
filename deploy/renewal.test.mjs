import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {fixture,options,repo} from './test-support.mjs';
import * as m from './engine.mjs';
import * as p from './platform.mjs';

test('rehearsal validation identifies the real OS profile even with isolated USERPROFILE',t=>{
  const s=fixture(t),old=process.env.USERPROFILE;process.env.USERPROFILE=s.home;
  try{assert.doesNotThrow(()=>m.validate(s,options));}finally{if(old===undefined)delete process.env.USERPROFILE;else process.env.USERPROFILE=old;}
});

test('replica pin permits only reviewed root substitution in rehearsal',t=>{
  assert.equal(typeof m.reviewedCliFor,'function');
  const s=fixture(t),baseline=JSON.parse(fs.readFileSync(s.reviewedCli));
  assert.deepEqual(m.reviewedCliFor(s,options),baseline);
  s.paseoInstallRoot=path.join(s.rehearsalRoot,'Paseo');
  const relocated=m.reviewedCliFor(s,options);
  assert.equal(relocated.program,path.join(s.paseoInstallRoot,'Paseo.exe'));
  assert.equal(relocated.admissionPin.methods.close,baseline.admissionPin.methods.close);
  assert.throws(()=>m.reviewedCliFor(s,{...options,rehearsal:false}),/REHEARSAL/);
  assert.throws(()=>m.reviewedCliFor({...s,paseoInstallRoot:path.join(s.rehearsalRoot,'..','outside')},options),/REHEARSAL/);
  for(const mutate of [c=>c.admissionPin.methods.close='tampered',c=>c.program=baseline.program,c=>c.args[1]=baseline.args[1],c=>c.admissionPin.hostModule='C:/outside/host.js',c=>delete c.admissionPin.moduleURL]){
    const c=structuredClone(relocated);mutate(c);assert.throws(()=>m.assertReviewedCli(c,s,options),/CLI_PIN_REVIEW_CHANGED/);
  }
  assert.doesNotThrow(()=>m.assertReviewedCli(relocated,s,options));
});

test('explicit fake Claude uses the product hash policy only inside a rehearsal root',async t=>{
  const s=fixture(t);s.claudePath=path.join(s.rehearsalRoot,'fake-node.exe');fs.copyFileSync(process.execPath,s.claudePath);
  const script=path.join(s.rehearsalRoot,'fake.mjs');fs.writeFileSync(script,'process.exit(0);');
  s.rehearsalFakeClaude={sha256:p.sha(fs.readFileSync(s.claudePath)),script,scriptSha256:p.sha(fs.readFileSync(script)),state:path.join(s.rehearsalRoot,'fake-state')};
  await m.preflight(s,options);const v=await m.preview(s,options);await m.apply(s,{...options,reviewHash:v.reviewHash});
  const r=JSON.parse(fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json')));assert.equal(r.claudeSha256,s.rehearsalFakeClaude.sha256);assert.deepEqual(r.claudeArgs,[script]);
  assert.throws(()=>m.validate(s,{...options,rehearsal:false}),/FAKE_CLAUDE_REQUIRES_REHEARSAL/);
  assert.throws(()=>m.validate({...s,rehearsalFakeClaude:{...s.rehearsalFakeClaude,script:'C:/outside/fake.mjs'}},options),/FAKE_CLAUDE_OUTSIDE_ROOT/);
});

test('TLS renewal preview, owned runtime chain and child-first code rollback',async t=>{
  assert.equal(typeof m.renewTls,'function');
  const s=fixture(t);await m.preflight(s,options);const v=await m.preview(s,options);await m.apply(s,{...options,reviewHash:v.reviewHash});
  const file=path.join(s.registry,'terminal-chat-runtime.json'),before=fs.readFileSync(file),old=JSON.parse(before);
  const preview=await m.renewTls(s,options);assert.equal(preview.dryRun,true);assert.deepEqual(fs.readFileSync(file),before);
  await assert.rejects(m.renewTls(s,{...options,apply:true,reviewHash:'stale'}),/REVIEW_REQUIRED/);
  const done=await m.renewTls(s,{...options,apply:true,reviewHash:preview.reviewHash});assert.equal(done.ok,true);
  const current=JSON.parse(fs.readFileSync(file));assert.notEqual(current.nativeMcpTlsRef.id,old.nativeMcpTlsRef.id);
  assert.equal((await m.verify(s,options)).ok,true);
  const undo=await m.rollbackTls(s,options);await m.rollbackTls(s,{...options,apply:true,reviewHash:undo.reviewHash});
  assert.deepEqual(fs.readFileSync(file),before);assert.equal((await m.verify(s,options)).ok,true);
  const again=await m.renewTls(s,options);await m.renewTls(s,{...options,apply:true,reviewHash:again.reviewHash});
  const r=await m.rollback(s,options);const rows=r.changes.filter(x=>x.file===file);
  assert.ok(rows.length>=2);assert.equal(rows[0].after,rows[1].before);
  await m.rollback(s,{...options,apply:true,reviewHash:r.reviewHash});assert.equal(fs.existsSync(file),false);
  assert.equal(fs.readFileSync(path.join(s.install,'bridge.mjs'),'utf8'),'old code\r\n');
});

test('TLS renewal interruptions remain explicit and reverse only the child',async t=>{
  assert.equal(typeof m.renewTls,'function');
  for(const label of ['renew-suspend-hooks','renew-tls-provisioned','renew-runtime','renew-restore-hooks'])await t.test(label,async tt=>{
    const s=fixture(tt);await m.preflight(s,options);const v=await m.preview(s,options);await m.apply(s,{...options,reviewHash:v.reviewHash});
    const before=fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json')),settings=fs.readFileSync(s.settings),v2=await m.renewTls(s,options);
    await assert.rejects(m.renewTls(s,{...options,apply:true,reviewHash:v2.reviewHash,boundaries:{...options.boundaries,afterWrite:op=>{if(op.label===label)throw Error('SYNTHETIC_INTERRUPTION');}}}),/SYNTHETIC_INTERRUPTION/);
    await assert.rejects(m.verify(s,options),/TLS_RENEWAL_INCOMPLETE/);
    const r=await m.rollbackTls(s,options);await m.rollbackTls(s,{...options,apply:true,reviewHash:r.reviewHash});
    assert.deepEqual(fs.readFileSync(path.join(s.registry,'terminal-chat-runtime.json')),before);assert.deepEqual(fs.readFileSync(s.settings),settings);assert.equal((await m.verify(s,options)).ok,true);
  });
});

test('TLS expiry remains a product rejection and remaining-days warnings are explicit',async t=>{
  assert.equal(typeof m.certificateLifetime,'function');
  const now=Date.now();assert.equal(m.certificateLifetime(new Date(now+29*86400000).toISOString(),now).warning,'TLS_RENEWAL_DUE');
  assert.throws(()=>m.certificateLifetime(new Date(now-1).toISOString(),now),/TLS_CERTIFICATE_EXPIRED/);
  const s=fixture(t);const result=await p.withRegistryLock(s,owner=>p.provision(s,owner));
  const {createNativeMcpPrivateStore}=await import('../stage/terminal-chat/native-mcp-private-config.mjs');
  const store=await createNativeMcpPrivateStore({directory:s.registry,privateRoot:s.privateRoot,tlsVerification:result.nativeMcpTlsVerification});
  t.mock.timers.enable({apis:['Date'],now:Date.parse(result.certificateNotAfter)+1000});
  try{await p.withRegistryLock(s,owner=>assert.rejects(store.registryTls.readTrust(result.nativeMcpTlsRef,{assertRegistryOwner:owner}),{code:'MCP_TLS_POLICY_REJECTED'}));}finally{t.mock.timers.reset();}
});

test('hard exit during TLS renewal recovers the exact child lease before child rollback',async t=>{
  const s=fixture(t);await m.preflight(s,options);const v=await m.preview(s,options);await m.apply(s,{...options,reviewHash:v.reviewHash});
  const runtime=path.join(s.registry,'terminal-chat-runtime.json'),before=fs.readFileSync(runtime),preview=await m.renewTls(s,options),spec=path.join(s.rehearsalRoot,'spec.json'),worker=path.join(s.rehearsalRoot,'renew-crash.mjs');
  fs.writeFileSync(spec,JSON.stringify(s));fs.writeFileSync(worker,`import fs from 'node:fs';import {renewTls} from ${JSON.stringify(pathToFileURL(path.join(repo,'deploy/engine.mjs')).href)};await renewTls(JSON.parse(fs.readFileSync(process.argv[2])),{rehearsal:true,existingServerNames:[],apply:true,reviewHash:process.argv[3],boundaries:{inventory:()=>[],ports:()=>({listening:[],reserved:[]}),afterWrite:op=>{if(op.label==='renew-runtime')process.exit(9);}}});`);
  assert.throws(()=>execFileSync(process.execPath,[worker,spec,preview.reviewHash],{stdio:'pipe',windowsHide:true}),e=>e.status===9);
  assert.equal(fs.existsSync(path.join(s.registry,'coordinator.lock')),true);await assert.rejects(m.verify(s,options),/TLS_RENEWAL_INCOMPLETE/);
  const r=await m.rollbackTls(s,options);assert.equal(fs.existsSync(path.join(s.registry,'coordinator.lock')),false);
  await m.rollbackTls(s,{...options,apply:true,reviewHash:r.reviewHash});assert.deepEqual(fs.readFileSync(runtime),before);assert.equal((await m.verify(s,options)).ok,true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(s.evidence,'lock-recovery.json'))).reason,'pid-not-found');
});
