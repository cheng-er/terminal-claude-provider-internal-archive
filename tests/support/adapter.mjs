// Explicit path-only adaptation. The original entrypoints remain available until
// the two convergence gates and independent review pass. Every rewritten file is
// recorded; source assertions are retained byte-for-byte except fixture bindings.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {manifest,sha256} from './manifest.mjs';
import {mRoot} from './snapshot.mjs';
import {corpusExcluded,excludedCorpusInventory} from './corpus-scope.mjs';
export function prepareTests(work,sut,{legacy=false}={}) {
  const transforms=[],testRoot=path.join(work,'tests/r3');
  fs.mkdirSync(path.join(work,'sut'),{recursive:true});
  fs.symlinkSync(sut,path.join(work,'sut/terminal-chat'),'junction');
  function copy(dir,dest,recurse=false){fs.mkdirSync(dest,{recursive:true});for(const e of fs.readdirSync(dir,{withFileTypes:true})){
    const src=path.join(dir,e.name),target=path.join(dest,e.name);
    if(corpusExcluded(path.relative(mRoot,src),e.isDirectory()))continue;
    if(e.isSymbolicLink())throw Error('Test input link rejected: '+src);
    if(e.isFile()&&/\.(mjs|cjs|ps1|json)$/.test(e.name)){
      const original=fs.readFileSync(src,'utf8');let text=original;
      const sutUrl=pathToFileURL(sut).href;
      text=text.replace(/(from\s*|import\s*\(|new URL\s*\()(['"])(?:\.\.\/)+stage\/terminal-chat([^'"\n]*)\2/g,(_m,lead,q,suffix)=>lead+q+sutUrl+suffix+q);
      text=text.replace(/(['"])(?:\.\.\/)+stage\/terminal-chat([^'"\n]*)\1/g,(_m,q,suffix)=>q+sut.replaceAll('\\','/')+suffix+q);
      text=text.replace(/path\.join\(([^,\n()]+),\s*(['"])([A-Za-z]:\/[^'"\n]*)\2/g,'path.resolve($1,$2$3$2');
      text=text.replaceAll('stage/terminal-chat','sut/terminal-chat');
      // Explicit absolute product references in old scenario arguments.
      text=text.replaceAll(mRoot.replaceAll('\\','/')+'/sut/terminal-chat',sut.replaceAll('\\','/'));
      text=text.replace(/(['"])(?:\.\.\/){3,6}terminal-chat(\/[^'"\n]*)?\1/g,(_m,q,suffix='')=>q+sut.replaceAll('\\','/')+suffix+q);
      // Old generated wrappers serialized the original fixture root. Rebind that
      // exact root too; assertions and arbitrary sample Windows paths stay intact.
      const frozen='__S1T_FROZEN_SUT__';text=text.replaceAll(sut.replaceAll('\\','/'),frozen).replaceAll(JSON.stringify(mRoot).slice(1,-1),JSON.stringify(work).slice(1,-1)).replaceAll(mRoot.replaceAll('\\','/'),work.replaceAll('\\','/')).replaceAll(frozen,sut.replaceAll('\\','/'));
      text=text.replaceAll('C:/Program Files/Paseo/resources/app-dist',path.join(work,'paseo-web').replaceAll('\\','/'));
      // A shared HTTP holder uses one run-owned receipt across historical names.
      text=text.replaceAll('m5-3f-web-','m5-3g-r2-web-');
      // Historical clock fixtures replaced NODE_OPTIONS and dropped the guard.
      // Preserve the inherited preload while retaining their existing clock.
      text=text.replaceAll("NODE_OPTIONS:'--require=", "NODE_OPTIONS:(process.env.NODE_OPTIONS??'')+' --require=");
      // Clock injection must publish a complete JSON value to the hook poller.
      // Only fixture writes change; deadline values and assertions stay intact.
      let clockWrites=0;
      text=text.replace(/fs\.writeFileSync\(((?:dir|reg)\+'\/m5-3-clock\.json'),JSON\.stringify\((\{offset:[^}]+\})\)\)/g,(_m,file,value)=>{clockWrites++;return 'await s1tAtomicClock('+file+','+value+')';});
      if(clockWrites)text='import {atomicJson as s1tAtomicClock} from '+JSON.stringify(sutUrl+'/registration.mjs')+';\n'+text;
      fs.writeFileSync(target,text);transforms.push({source:path.relative(mRoot,src).replaceAll('\\','/'),target:path.relative(work,target).replaceAll('\\','/'),before:sha256(original),after:sha256(text),replacement:'stage/terminal-chat -> sut/terminal-chat (junction to --sut)'});
    }else if(e.isDirectory()&&(recurse||['regression','stage3a'].includes(e.name))&&!['fixture','tmp','logs','shots','review'].includes(e.name))copy(src,target,true);
  }}
  copy(path.join(mRoot,'tests/r3'),testRoot);
  fs.mkdirSync(path.join(work,'tests/support'),{recursive:true});
  for(const name of ['corpus-scope.mjs','owned.mjs','owned.test.mjs','manifest.mjs','proof.mjs','branches.mjs','runner.test.mjs','fixture-faults.test.mjs','boundary.test.mjs','isolation.test.mjs','cli-faults.test.mjs','known-restart.test.mjs','cleanup-fixture.mjs','cleanup-fixture.test.mjs','run.mjs','snapshot.mjs','adapter.mjs','scene-proof.mjs','isolated.mjs','runtime-guard.mjs','isolation-preload.mjs','process-health.ps1','browser-child-cleanup.ps1'])fs.copyFileSync(path.join(mRoot,'tests/support',name),path.join(work,'tests/support',name));
  fs.copyFileSync(path.join(mRoot,'tests/isolation-preload.mjs'),path.join(work,'tests/isolation-preload.mjs'));
  fs.mkdirSync(path.join(work,'tests/fixtures'),{recursive:true});for(const name of ['legacy-upgrade.test.mjs','runner-probe.test.mjs'])fs.copyFileSync(path.join(mRoot,'tests/fixtures',name),path.join(work,'tests/fixtures',name));
  for(const d of ['logs','tests/r3/logs','tests/r3/fixture/cwd','tests/r3/tmp','tests/r3/regression/logs','tests/r3/regression/fixture','paseo-home-r4'])fs.mkdirSync(path.join(work,d),{recursive:true});
  // Historical read-only inputs: copied outside the source tree before execution.
  const inputs=[['stage0/terminal-chat','stage0/terminal-chat'],['tests/r3/regression/review','tests/r3/regression/review'],['tests/r3/fixtures','tests/r3/fixtures'],['tests/r3/stage3a/fixtures','tests/r3/stage3a/fixtures'],['probe/source','probe/source'],['probe/source-0.15.2','probe/source-0.15.2'],['stage3b/takeover','stage3b/takeover'],['probe/source-plugin','probe/source-plugin'],['tests/fixtures/paseo-web','paseo-web'],['tests/fixtures/ui-seeds','tests/r3/fixture']];
  for(const [src,dst]of inputs){if(!fs.existsSync(path.join(mRoot,src)))throw Error('Missing historical fixture: '+src);fs.cpSync(path.join(mRoot,src),path.join(work,dst),{recursive:true});}
  // Legacy test body is preserved before T2/injection changes for stage-1 evidence.
  if(legacy&&fs.existsSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs')))fs.writeFileSync(path.join(testRoot,'m5-3f-r4-upgrade.test.mjs'),fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs'),'utf8').replaceAll('stage/terminal-chat','sut/terminal-chat'));
  fs.copyFileSync(path.join(mRoot,'logs/m5-2-r2-final.diff'),path.join(work,'logs/m5-2-r2-final.diff'));
  const scan=[];
  for(const row of transforms){const text=fs.readFileSync(path.join(work,row.target),'utf8');if(/(?:['"/])stage\/terminal-chat/.test(text)||/\bNODE_OPTIONS:\s*['"]/.test(text))scan.push(row.target);}
  if(scan.length)throw Error('Unbound mutable SUT references: '+scan.join(','));
  for(const row of transforms)row.after=sha256(fs.readFileSync(path.join(work,row.target)));
  const canonical=s=>s.replaceAll(JSON.stringify(work).slice(1,-1),'<RUN_WORK>').replaceAll(work.replaceAll('\\','/'),'<RUN_WORK>').replaceAll(sut.replaceAll('\\','/'),'<SUT>').replaceAll(JSON.stringify(sut).slice(1,-1),'<SUT>');
  const testHash=sha256(transforms.map(r=>r.target+':'+sha256(canonical(fs.readFileSync(path.join(work,r.target),'utf8')))).sort().join('\n'));
  const fixtureHash=sha256(inputs.map(([,dst])=>dst+':'+manifest(path.join(work,dst)).treeHash).concat(['fake-claude.mjs','cdp.mjs','r2-hook-web.mjs','../fixtures/runner-probe.test.mjs'].map(f=>f+':'+sha256(canonical(fs.readFileSync(path.join(testRoot,f),'utf8'))))).join('\n'));
  const corpusScope=excludedCorpusInventory(mRoot);
  fs.writeFileSync(path.join(work,'adaptation.json'),JSON.stringify({sut,transforms,staticScan:{unbound:scan},testHash,fixtureHash,corpusScope},null,2));
  const references=Object.fromEntries([['K','stage3b/takeover',null],['P','probe/source-plugin','node_modules/@getpaseo/plugin/package.json'],['S','probe/source','node_modules/@getpaseo/server/package.json'],['PS','probe/source-0.15.2','node_modules/@getpaseo/server/package.json']].map(([key,dst,pkg])=>[key,{path:dst,treeHash:manifest(path.join(work,dst)).treeHash,version:pkg?JSON.parse(fs.readFileSync(path.join(work,dst,pkg),'utf8')).version:'accepted historical kernel (content hash)'}]));
  return {testRoot,testHash,fixtureHash,transforms,references,corpusScope};
}
