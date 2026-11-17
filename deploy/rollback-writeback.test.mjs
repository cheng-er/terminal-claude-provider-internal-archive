import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import * as engine from './engine.mjs';
import {fixture,options} from './test-support.mjs';
import {sha} from './platform.mjs';

for(const change of [null,'added','modified','deleted'])test(change?
  'whole registry rollback preserves an unjournaled '+change+' after the snapshot':
  'whole registry rollback restores the original SHA without an unjournaled change',async t=>{
  const s=fixture(t);
  const file='other-project/'+(change==='added'?'late.json':'existing.json');
  const target=path.join(s.registry,file), original=Buffer.from(JSON.stringify({data:'independent before rollback'})+'\n');
  const content=Buffer.from(JSON.stringify({data:'independent write following rollback snapshot'})+'\n');
  fs.mkdirSync(path.dirname(target),{recursive:true});
  if(change!=='added')fs.writeFileSync(target,original);
  const baseline=engine.tree(s.registry);
  await engine.preflight(s,options);
  const draft=await engine.preview(s,options);
  await engine.apply(s,{...options,reviewHash:draft.reviewHash});
  const rollback=await engine.rollback(s,options);
  const txFile=path.join(s.evidence,'transaction.json');
  let injected=false, atInjection;
  if(change){
    const rename=fs.renameSync;
    t.mock.method(fs,'renameSync',(from,to)=>{
      const result=rename(from,to);
      if(to===txFile&&!injected){
        const tx=JSON.parse(fs.readFileSync(txFile,'utf8'));
        if(tx.rollbackRegistry&&tx.ops.some(op=>op.status==='undone'&&op.file===path.join(s.registry,'terminal-chat-runtime.json'))){
          if(change==='deleted')fs.unlinkSync(target);
          else fs.writeFileSync(target,content,{flag:change==='added'?'wx':'r+'});
          atInjection=engine.tree(s.registry);
          delete atInjection['coordinator.lock'];
          injected=true;
        }
      }
      return result;
    });
  }
  const undo=()=>engine.rollback(s,{...options,apply:true,reviewHash:rollback.reviewHash});
  if(change){
    await assert.rejects(undo,{code:'ROLLBACK_REGISTRY_UNSNAPSHOTTED'});
    assert.equal(injected,true);
    assert.deepEqual(engine.tree(s.registry),atInjection);
    const tx=JSON.parse(fs.readFileSync(txFile,'utf8'));
    assert.equal(tx.status,'manualRequired');
    assert.deepEqual(tx.rollbackBlocked.differences,[{path:file,change,
      expectedSha256:change==='added'?null:sha(original),currentSha256:change==='deleted'?null:sha(content)}]);
  }else{
    assert.equal((await undo()).ok,true);
    assert.deepEqual(engine.tree(s.registry),baseline);
  }
});
