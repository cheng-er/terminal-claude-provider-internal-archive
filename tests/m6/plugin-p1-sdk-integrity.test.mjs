import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {spawnSync} from 'node:child_process';

test('自加 H2 当前发行 loader 在三种工件损坏时均先拒绝',t=>{
  const repo=path.resolve(import.meta.dirname,'../..');
  const product=path.join(repo,'stage/terminal-chat');
  const top=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework3/fixtures'));
  fs.mkdirSync(top,{recursive:true});
  const root=fs.mkdtempSync(path.join(top,'integrity-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  fs.cpSync(path.join(product,'sdk'),path.join(root,'sdk'),{recursive:true});
  for(const file of ['sdk-artifact.mjs','package-lock.json'])fs.copyFileSync(path.join(product,file),path.join(root,file));
  fs.copyFileSync(path.join(product,'tools/plugin-files/sdk.mjs'),path.join(root,'sdk.mjs'));
  const probe=path.join(root,'probe.mjs'),manifestFile=path.join(root,'sdk/manifest.json');
  const marker='P1_TEST_SDK_LOAD_REACHED';
  fs.writeFileSync(probe,[
    "import {registerHooks} from 'node:module';",
    "const prefix=new URL('./sdk/',import.meta.url).href;",
    "registerHooks({load(url,ctx,next){if(url.startsWith(prefix))throw Error("+JSON.stringify(marker)+");return next(url,ctx);}});",
    "try{await import('./sdk.mjs');process.exitCode=3;}catch(e){console.log(JSON.stringify({code:e.code,marker:e.message==="+JSON.stringify(marker)+"}));}"
  ].join('\n'));
  const check=(markerExpected,code)=>{
    const result=spawnSync(process.execPath,[probe],{cwd:root,encoding:'utf8',windowsHide:true,timeout:20000});
    assert.equal(result.status,0,result.stderr);
    const observation=JSON.parse(result.stdout.trim());
    assert.equal(observation.marker,markerExpected);
    assert.equal(observation.code,code);
  };
  check(true,undefined);
  const original=fs.readFileSync(manifestFile),manifest=JSON.parse(original);
  const entry=manifest.entries[0],member=path.join(root,'sdk',entry);
  delete manifest.files[entry];
  fs.writeFileSync(manifestFile,JSON.stringify(manifest));check(false,'SDK_ARTIFACT_INVALID');
  fs.writeFileSync(manifestFile,original);
  const bytes=fs.readFileSync(member);
  fs.appendFileSync(member,' ');check(false,'SDK_ARTIFACT_INVALID');
  fs.writeFileSync(member,bytes);
  fs.writeFileSync(path.join(root,'sdk/extra-fixture.txt'),'fixture');check(false,'SDK_ARTIFACT_INVALID');
});
