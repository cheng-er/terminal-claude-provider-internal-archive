import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ownedDirectory} from './owned.mjs';
import {manifest,inside} from './manifest.mjs';

for(const fault of ['mutation','cleanup'])test('actual runner CLI rejects '+fault+' with a failed manifest',()=>{
 const run=process.env.M5_RUN_ROOT,work=path.resolve(import.meta.dirname,'../..'),factory=ownedDirectory(path.join(run,'cli-negative-factories'),'factory-'),root=factory.directory;
 let proof;
 try{
  const copies=[['tests/support','tests/support'],['tests/isolation-preload.mjs','tests/isolation-preload.mjs'],['tests/fixtures/legacy-upgrade.test.mjs','tests/fixtures/legacy-upgrade.test.mjs'],['tests/fixtures/runner-probe.test.mjs','tests/r3/probe.test.mjs'],['tests/fixtures/runner-probe.test.mjs','tests/fixtures/runner-probe.test.mjs'],['stage0/terminal-chat','stage0/terminal-chat'],['tests/r3/regression/review','tests/r3/regression/review'],['tests/r3/fixtures','tests/r3/fixtures'],['tests/r3/stage3a/fixtures','tests/r3/stage3a/fixtures'],['probe/source','probe/source'],['probe/source-0.15.2','probe/source-0.15.2'],['stage3b/takeover','stage3b/takeover'],['probe/source-plugin','probe/source-plugin'],['paseo-web','tests/fixtures/paseo-web'],['tests/r3/fixture/m5-3e.avif','tests/fixtures/ui-seeds/m5-3e.avif'],['logs/m5-2-r2-final.diff','logs/m5-2-r2-final.diff']];
  for(const [src,dst]of copies){fs.mkdirSync(path.dirname(path.join(root,dst)),{recursive:true});fs.cpSync(path.join(work,src),path.join(root,dst),{recursive:true});}
  for(const name of ['fake-claude.mjs','cdp.mjs','r2-hook-web.mjs'])fs.copyFileSync(path.join(work,'tests/r3',name),path.join(root,'tests/r3',name));
  const hash=manifest(process.env.M5_SUT).treeHash,sut=path.join(root,'artifacts/snapshots',hash,'terminal-chat');fs.mkdirSync(path.dirname(sut),{recursive:true});fs.cpSync(process.env.M5_SUT,sut,{recursive:true});
  fs.writeFileSync(path.join(root,'tests/cases.json'),JSON.stringify({profiles:['probe'],requiredProfiles:{probe:{unit:['probe']}},cases:[{id:'probe',file:'probe.test.mjs',suite:'unit',profiles:['probe']}]}));
  const childRoot=path.join(root,'artifacts/runs/probe'),env={...process.env,M5_CLI_FAULT:fault};delete env.NODE_TEST_CONTEXT;
  const result=spawnSync(process.execPath,[path.join(root,'tests/support/run.mjs'),'--sut',sut,'--expected-tree-hash',hash,'--suite','unit','--profile','probe','--run-root',childRoot],{env,encoding:'utf8',windowsHide:true,maxBuffer:8*1024*1024,timeout:120000});
  assert.notEqual(result.status,0);assert.equal(result.signal,null,result.stderr);proof=JSON.parse(fs.readFileSync(path.join(childRoot,'manifest.json'),'utf8'));
  const evidence=path.join(run,'s1t-full-runner-negatives',fault);fs.mkdirSync(evidence,{recursive:true});
  for(const entry of fs.readdirSync(childRoot,{withFileTypes:true}))if(entry.isFile()||['evidence','diagnostics'].includes(entry.name))fs.cpSync(path.join(childRoot,entry.name),path.join(evidence,entry.name),{recursive:true});
  fs.writeFileSync(path.join(evidence,'cli-output.log'),result.stdout+'\n'+result.stderr);
  assert.equal(proof.validation.ok,false);assert.equal(proof.counts.pass,1,'the probe test itself succeeds; runner must reject its boundary failure');
  if(fault==='mutation'){assert(proof.validation.errors.includes('SUT changed/unknown'));assert.notEqual(proof.beforeHash,proof.afterHash);assert.equal(proof.cleanup.ok,true);}
  else{assert(proof.validation.errors.includes('cleanup failed'));assert.match(proof.cleanup.error,/refuses nested link/);for(const dir of proof.cleanup.created){assert(inside(childRoot,dir));assert(fs.lstatSync(dir).isDirectory());const marker=JSON.parse(fs.readFileSync(path.join(dir,'.s1t-owner.json')));assert.equal(marker.directory,dir);const link=path.join(dir,'s1t-probe-link');assert(fs.lstatSync(link).isSymbolicLink());assert.equal(fs.readFileSync(path.join(childRoot,'probe-target/sentinel'),'utf8'),'retain');fs.unlinkSync(link);}}
  
  console.log(JSON.stringify({fault,cliExit:result.status,counts:proof.counts,rejected:proof.validation.errors,evidence}));
 }finally{const cleanup=factory.cleanup({error:proof&&!proof.validation.ok?null:'probe failed before proof'});assert(cleanup.ok);console.log(JSON.stringify({fullRunnerFault:fault,outerCleanup:cleanup}));}
});
