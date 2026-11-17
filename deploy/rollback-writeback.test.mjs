import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as engine from './engine.mjs';
import {fixture,options} from './test-support.mjs';
import {sha} from './platform.mjs';

for(const inject of [false,true])test(inject?
  'whole registry rollback stops when an unjournaled path appears after the snapshot':
  'whole registry rollback restores the original SHA without an unjournaled path',async t=>{
  const s=fixture(t);
  const baseline=engine.tree(s.registry);
  await engine.preflight(s,options);
  const draft=await engine.preview(s,options);
  await engine.apply(s,{...options,reviewHash:draft.reviewHash});
  const rollback=await engine.rollback(s,options);
  const txFile=path.join(s.evidence,'transaction.json'),late=path.join(s.registry,'other-project','late.json');
  const content=Buffer.from('untouched external write following rollback snapshot\n');
  let injected=false;
  if(inject){
    const rename=fs.renameSync;
    t.mock.method(fs,'renameSync',(from,to)=>{
      const result=rename(from,to);
      if(to===txFile&&!injected){
        const tx=JSON.parse(fs.readFileSync(txFile,'utf8'));
        if(tx.rollbackRegistry&&tx.ops.some(op=>op.status==='undone')){
          fs.mkdirSync(path.dirname(late),{recursive:true});
          fs.writeFileSync(late,content,{flag:'wx'});
          injected=true;
        }
      }
      return result;
    });
  }
  const undo=()=>engine.rollback(s,{...options,apply:true,reviewHash:rollback.reviewHash});
  if(inject){
    await assert.rejects(undo,{code:'ROLLBACK_REGISTRY_UNSNAPSHOTTED'});
    assert.equal(injected,true);
    assert.equal(sha(fs.readFileSync(late)),sha(content));
    const tx=JSON.parse(fs.readFileSync(txFile,'utf8'));
    assert.equal(tx.status,'manualRequired');
    assert.deepEqual(tx.rollbackBlocked.differences,[{path:'other-project/late.json',change:'added',expectedSha256:null,currentSha256:sha(content)}]);
    assert.equal(Object.hasOwn(tx.rollbackRegistry,'other-project/late.json'),false);
  }else{
    assert.equal((await undo()).ok,true);
    assert.deepEqual(engine.tree(s.registry),baseline);
  }
});
