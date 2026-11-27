import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {fixture,options,ownRoot,repo} from './test-support.mjs';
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
  const copyHost=rootDir=>{
    const originalRoot=path.dirname(baseline.program);
    for(const file of baseline.admissionPin.files.slice(0,2)){
      const dest=path.join(rootDir,path.relative(originalRoot,file.path));
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      fs.copyFileSync(file.path,dest);
    }
  };
  s.paseoInstallRoot=path.join(s.rehearsalRoot,'Paseo');
  copyHost(s.paseoInstallRoot);
  const relocated=m.reviewedCliFor(s,options);
  assert.equal(relocated.program,path.join(s.paseoInstallRoot,'Paseo.exe'));
  assert.equal(relocated.admissionPin.methods.close,baseline.admissionPin.methods.close);
  assert.throws(()=>m.reviewedCliFor(s,{...options,rehearsal:false}),/REHEARSAL/);
  assert.throws(()=>m.reviewedCliFor(s,{registryDir:options.registryDir}),/REHEARSAL/);
  const outsideRoot=ownRoot(t),outsidePaseo=path.join(outsideRoot,'outside');
  copyHost(outsidePaseo);
  assert.throws(()=>m.reviewedCliFor({...s,paseoInstallRoot:outsidePaseo},options),/REHEARSAL/);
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

