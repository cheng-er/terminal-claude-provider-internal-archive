import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import {baseFiles,cases} from './fixtures/plugin-p1-review2.mjs';
import {run} from '../../deploy/plugin-p1/check.mjs';
import {checkOffsets} from '../../deploy/plugin-p1/history-offsets.mjs';

const unconnected=new Set(['A5-new-settings-module','A5-host-settings-write','S2-server-vs-client',
  'S3-e-message','S3-err-message','S3-String-cause','S3-cause-stack','S3-rpc-module']);
const behavior=new Set(['S4-other-file','S4-early-return','S4-reorder']);
assert.equal(cases.filter(row=>row[4]===1).length,47);
const anyReceivers=new Set(['S2-renamed-vars','S2-info-version','S2-orig-names']);
for(const [id,rule,description,extra,original] of cases){
  const expected=anyReceivers.has(id)?0:original;
  test((anyReceivers.has(id)?'返工5-裁定3 改期望 ':'')+'review2 original '+id+' — '+description,async t=>{
    const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework2/fixtures'));
    fs.mkdirSync(parent,{recursive:true});
    const root=fs.mkdtempSync(path.join(parent,'review2-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const relative=name=>name.startsWith('deploy/')?name:'stage/terminal-chat/'+name;
    const selected=unconnected.has(id)?'UNCLASSIFIED_MODULE':rule;
    if(selected==='S2'||selected==='S3')copyProductContract(root,selected);
    const fixture={...baseFiles,...extra};
    if(rule==='S2')fixture['sdk.mjs']='export class DaemonClient {}';
    if(rule==='S2' && extra['server/compat.mjs']?.includes('getLastServerInfoMessage')){
      fixture['tools/plugin-files/sdk.mjs']='export class DaemonClient {}';
      fixture['index.server.ts']="import {ok} from './server/compat.mjs';import {DaemonClient} from './tools/plugin-files/sdk.mjs';ok(new DaemonClient());";
    }
    if(rule==='S1'){
      fixture['tools/plugin-files/sdk.mjs']??=baseFiles['sdk.mjs'];
      if(!Object.hasOwn(extra,'sdk.mjs'))delete fixture['sdk.mjs'];
    }
    for(const [file,code] of Object.entries(fixture)){
      if(code===null)continue;
      const dest=path.join(root,relative(file));
      fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,code);
    }
    if(behavior.has(id)){
      const module=await import(pathToFileURL(path.join(root,Object.keys(extra)[0])));
      const [decide]=Object.values(module);
      const result=checkOffsets((prior,next)=>Number.isSafeInteger(prior.pendingStart) && prior.pendingStart>=0 &&
        Number.isSafeInteger(next.pendingStart) && next.pendingStart>=0 && decide(prior,next));
      assert.equal(result.passed,expected===0,JSON.stringify(result));
      if(expected)assert.ok(result.cases.some(row=>['early-success','back'].includes(row.name)&&!row.ok));
      return;
    }
    const result=run(root,selected);
    assert.equal(result.exit,expected,JSON.stringify(result));
    if(expected){
      const files=new Set(Object.keys(extra).map(relative));
      assert.ok(result.findings.some(row=>row.rule===selected && files.has(row.file)),JSON.stringify(result));
    }
  });
}
