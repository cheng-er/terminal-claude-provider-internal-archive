import {run} from '../../deploy/plugin-p1/check.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {baseFiles} from './fixtures/plugin-p1-review2.mjs';

test('review4 S1 元编程禁用表逐项核对引用位置',t=>{
  const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework4/fixtures'));
  fs.mkdirSync(parent,{recursive:true});const root=fs.mkdtempSync(path.join(parent,'primitives-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file='stage/terminal-chat/check.mjs';
  const cases=['void eval','void Function','void (()=>{}).constructor','void Object.getPrototypeOf(async()=>{}).constructor',
    "import 'node:vm'","import 'inspector'","import 'worker_threads'","import * as m from 'module'",
    'void m.register','void m.Module._load','void m.Module.prototype.require','void process.getBuiltinModule',
    'void process.binding','void process.dlopen','void Reflect.get','void Reflect.apply','void Reflect.construct',
    'void globalThis[key]','void self[key]','void global.console','void globalThis.eval','void self.process',
    "import 'data:text/plain,fixture'","import 'blob:fixture'","import './logging.mjs?v=1'"];
  for(const [name,code] of Object.entries({...baseFiles,'tools/plugin-files/sdk.mjs':baseFiles['sdk.mjs'],'check.mjs':cases.join(';\n')})){
    const target=path.join(root,'stage/terminal-chat',name);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,code);
  }
  const hits=run(root,'S1').findings.filter(h=>h.file===file);
  for(const [i,code] of cases.entries()){
    if(code==="import * as m from 'module'")continue;
    assert.ok(hits.some(h=>h.line===i+1),code);
  }
});
