import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import childProcess from 'node:child_process';
import {copyDeployWithRegistry,fixture,options,repo,reviewedHostOptions} from './test-support.mjs';
import * as engine from './engine.mjs';

test('MG1 receives the reviewed descriptor, source hashes and registry assessment',async t=>{
  const s=fixture(t);
  assert.deepEqual(engine.cliCheck(s,options),engine.reviewedCliFor(s,options));
  assert.deepEqual(engine.sourceCheck(s,options),engine.tree(s.source));
  const {gate,active,staleManaged}=await engine.registryGate(s);
  assert.ok(gate.safe);
  assert.deepEqual([active,staleManaged],[[],[]]);
});

test('preflight and cliCheck reject a changed byte in the reviewed fixture executable',async t=>{
  const s=fixture(t),original=engine.reviewedCliFor(s,options);
  s.paseoInstallRoot=path.join(s.rehearsalRoot,'Paseo');
  for(const [i,file] of original.admissionPin.files.entries()){
    const rel=path.relative(path.dirname(original.program),file.path);
    const dest=path.join(s.paseoInstallRoot,rel);
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(file.path,dest);
  }
  const pin=engine.reviewedCliFor(s,options);
  fs.writeFileSync(s.reviewedCli,JSON.stringify(pin));
  assert.deepEqual(engine.cliCheck(s,options),pin);
  const fd=fs.openSync(pin.program,'r+');
  try{
    const byte=Buffer.alloc(1);
    fs.readSync(fd,byte,0,1,0);
    byte[0]^=1;
    fs.writeSync(fd,byte,0,1,0);
  }finally{fs.closeSync(fd);}
  assert.throws(()=>engine.cliCheck(s,options),{code:'REVIEWED_HOST_UNKNOWN'});
  await assert.rejects(engine.preflight(s,options),{code:'REVIEWED_HOST_UNKNOWN'});
});

test('local admission adapter hash remains enforced',t=>{
  const s=fixture(t),dir=path.join(s.rehearsalRoot,'source');
  fs.mkdirSync(dir);
  for(const file of ['native-cli-admission.mjs','native-run-guard.mjs','terminal-lease.mjs'])
    fs.copyFileSync(path.join(s.source,file),path.join(dir,file));
  fs.appendFileSync(path.join(dir,'native-cli-admission.mjs'),' ');
  assert.throws(()=>engine.cliCheck({...s,source:dir},options),{code:'CLI_PIN_LOCAL_CHANGED'});
});

for(const [version,supported] of [['21.9.0',false],['22.17.0',false],['23.5.0',false],['22.18.0',true],['23.6.0',true],['24.0.0',true]]){
  test('bridge executable version '+version,async t=>{
    const s=fixture(t);
    s.nodePath=path.join(s.rehearsalRoot,'bridge-node.exe');
    fs.writeFileSync(s.nodePath,'');
    const run=t.mock.method(childProcess,'spawnSync',(exe,args)=>{
      assert.equal(exe,s.nodePath);
      assert.deepEqual(args,['--version']);
      return {status:0,stdout:'v'+version+'\r\n'};
    });
    if(supported)assert.equal(engine.checkBridgeNode(s),true);
    else{
      const before=engine.tree(s.rehearsalRoot);
      assert.deepEqual((await engine.preflight(s,options)).blockers,['NODE_VERSION_UNSUPPORTED']);
      await assert.rejects(engine.apply(s,options),{code:'NODE_VERSION_UNSUPPORTED'});
      assert.deepEqual(engine.tree(s.rehearsalRoot),before);
    }
    assert.equal(run.mock.callCount(),supported?1:2);
  });
}

for(const phase of ['preflight','apply','resolveCloseTimeout']){
  test(phase+' rejects plugin candidate before writes',async t=>{
    const s=fixture(t),before=engine.tree(s.rehearsalRoot);
    await assert.rejects(engine[phase](s,{...options,rehearsal:false}),{code:'LEGACY_APPLY_PLUGIN_CANDIDATE'});
    assert.deepEqual(engine.tree(s.rehearsalRoot),before);
  });
}
test('legacy provider and isolated rehearsal pass candidate gate',t=>{
  const s=fixture(t);
  engine.checkLegacyCandidate(s,options);
  s.source=path.join(s.rehearsalRoot,'old');
  fs.mkdirSync(path.join(s.source,'provider'),{recursive:true});
  fs.writeFileSync(path.join(s.source,'provider/index.server.ts'),'');
  engine.checkLegacyCandidate(s,{});
});

for(const ps of [false,true])test((ps?'PowerShell':'CLI')+' accepts omitted server names',t=>{
  const s=fixture(t),spec=path.join(s.rehearsalRoot,'spec.json');
  fs.writeFileSync(spec,JSON.stringify(s));
  const tools=copyDeployWithRegistry(s.rehearsalRoot,reviewedHostOptions(s).registryDir);
  const base=path.join(tools,'terminal-chat-deploy');
  const args=ps?['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',base+'.ps1','-Phase','apply','-Apply','-Rehearsal','-Node',process.execPath,'-Spec',spec]:
    [base+'.mjs','apply','--apply','--rehearsal','--spec',spec];
  const names=path.join(s.rehearsalRoot,'names.json');
  fs.writeFileSync(names,'[]');
  for(const extra of [[],[ps?'-ExistingServerNames':'--existing-server-names',names]]){
    const result=childProcess.spawnSync(ps?'powershell.exe':process.execPath,[...args,...extra],{encoding:'utf8',windowsHide:true});
    assert.match(result.stderr,/MISSING_PREVIEW/);
    assert.equal(result.status,2);
  }
});

test('runner stops when the installation isolation test fails',t=>{
  const s=fixture(t),root=s.rehearsalRoot;
  for(const dir of ['deploy','stage/terminal-chat/tools','tests/m6'])fs.mkdirSync(path.join(root,dir),{recursive:true});
  const runner=path.join(root,'deploy/run-tests.mjs');
  fs.copyFileSync(path.join(repo,'deploy/run-tests.mjs'),runner);
  for(const file of ['deploy/check-plugin-p1.mjs','stage/terminal-chat/tools/build-sdk.mjs'])fs.writeFileSync(path.join(root,file),'');
  fs.writeFileSync(path.join(root,'tests/m6/plugin-p1-t4h-history.test.mjs'),"import test from 'node:test'; test('staged host excludes the offline command and archive modules',()=>{throw Error('GT_ISOLATION_FAILURE')});");
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT;
  const result=childProcess.spawnSync(process.execPath,[runner],{env,encoding:'utf8',windowsHide:true});
  assert.match(result.stdout,/GT_ISOLATION_FAILURE/);
  assert.doesNotMatch(result.stdout,/# harness/);
  assert.equal(result.status,1);
});
