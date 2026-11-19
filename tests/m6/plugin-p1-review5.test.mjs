import test,{before,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {run} from '../../deploy/plugin-p1/check.mjs';
import {review5} from './fixtures/plugin-p1-review5.mjs';

const repo=path.resolve(import.meta.dirname,'../..'),prefix='stage/terminal-chat/';
const parent=process.env.PLUGIN_P1_TEST_ROOT??path.join(repo,'../runs/rework5/fixtures');
const approved=new Set(['S2-r5-n5-callback-param','S3-x-body-destructure','S3-x-optional-call']);
const anyReceivers=new Set(['S2-r5-n6-lazy-nullish-assign','S3-r5-n1-host-this-field-mjs','S3-r5-n2-host-ts-param-property',
  'S3-r5-n3-entry-param-destructure','S3-r5-n6-helper-receives-host-object','S3-r5-n7-host-module-variable','S3-x-helper-second-param']);
let root;
before(()=>{
  fs.mkdirSync(parent,{recursive:true});
  root=fs.mkdtempSync(path.join(parent,'review5-'));
  const archive=path.join(root,'product.tar');
  execFileSync('git',['archive','HEAD','stage/terminal-chat','-o',archive],{cwd:repo});
  execFileSync('tar',['-xf',archive,'-C',root]);
});
after(()=>{if(root)fs.rmSync(root,{force:true,recursive:true});});
const control=new Map();
const key=f=>[f.file,f.reason,f.line].join('|');
for(const c of review5){
  test((anyReceivers.has(c.id)?'返工5-裁定3 改期望 ':approved.has(c.id)?'返工5-裁定2 改期望 ':'')+c.id,()=>{
    const files=Object.entries(c.files).map(([relative,body])=>{
      const file=prefix+relative,absolute=path.join(root,file);
      return {file,absolute,body,original:fs.existsSync(absolute)?fs.readFileSync(absolute):null};
    });
    const names=new Set(files.map(e=>e.file));
    const hits=()=>{
      const result=run(root,c.rule);
      assert.notEqual(result.exit,2,JSON.stringify(result.findings));
      return result.findings.filter(f=>names.has(f.file));
    };
    const existing=files.filter(e=>e.original!==null);
    const id=JSON.stringify([c.rule,existing.map(e=>e.file)]);
    try {
      if(!control.has(id)){
        for(const e of existing)fs.appendFileSync(e.absolute,'\n');
        control.set(id,new Set(existing.length?hits().map(key):[]));
      }
      for(const e of files){
        fs.mkdirSync(path.dirname(e.absolute),{recursive:true});
        fs.writeFileSync(e.absolute,typeof e.body==='function'?e.body(e.original.toString('utf8')):e.body);
      }
      const actual=hits().filter(f=>!control.get(id).has(key(f)));
      if(c.id.includes('erasure'))assert.ok(actual.some(f=>f.reason==='PROTECTED_TYPE_ERASED'),JSON.stringify(actual));
      assert.equal(actual.length>0,(approved.has(c.id)||anyReceivers.has(c.id))?false:Boolean(c.expect),JSON.stringify(actual));
    }finally{
      for(const e of files){
        if(e.original===null)fs.rmSync(e.absolute,{force:true});else fs.writeFileSync(e.absolute,e.original);
      }
    }
  });
}
