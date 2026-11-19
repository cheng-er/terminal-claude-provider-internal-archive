import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';
import {baseFiles} from './fixtures/plugin-p1-review2.mjs';

const root=path.resolve(import.meta.dirname,'../..');
const plugin='stage/terminal-chat/';
const cli='tools/stage-plugin.mjs';
function fixture(t){
  const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(root,'../runs/rework4-supp1/fixtures'));
  fs.mkdirSync(parent,{recursive:true});
  const dir=fs.mkdtempSync(path.join(parent,'cli-scope-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  function put(file,source){
    const dest=path.join(dir,plugin,file);
    fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,source);
  }
  for(const [file,source] of Object.entries({...baseFiles,'tools/plugin-files/sdk.mjs':baseFiles['sdk.mjs']}))put(file,source);
  const hits=(rule,name)=>run(dir,rule).findings.filter(h=>h.file===plugin+name);
  return {dir,put,hits};
}
test('补1 CLI 名单以完整路径生效，S2、S5 和运行时接线仍受检',t=>{
  const {put,hits}=fixture(t);
  const code="/* fixture */ import lock from '../package-lock.json' with {type:'json'};console.log(lock);void process.binding;";
  put(cli,code);put('duplicate/stage-plugin.mjs',code);
  for(const rule of ['S1','S3']){
    assert.equal(hits(rule,cli).length,0);
    assert.ok(hits(rule,'duplicate/stage-plugin.mjs').length);
  }
  for(const rule of ['S2','S5'])assert.ok(hits(rule,cli).length);
  for(const connect of ["import './tools/stage-plugin.mjs';","import {fork} from 'node:child_process';fork('./tools/stage-plugin.mjs');"]){
    put('index.server.ts',connect);
    for(const rule of ['S1','S3'])assert.ok(hits(rule,cli).length);
  }
});
test('补1 汇实现可以写日志，只有诊断出口能导入它',t=>{
  const {put,hits}=fixture(t);
  put('logging.mjs',"export function emit(s){process.stderr.write(s);}");
  assert.equal(hits('S3','logging.mjs').length,0);
  for(const file of [cli,'new.mjs','server/other.ts']){
    const spec=file.includes('/')?'../logging.mjs':'./logging.mjs';
    put(file,"export {emit} from '"+spec+"';");
    assert.ok(hits('S3',file).some(h=>h.reason==='DIAGNOSTIC_SINK_OUTSIDE_OUTLET'));
  }
  put('server/diagnostic-outlet.ts',"import {emit} from '../logging.mjs';");
  assert.ok(!hits('S3','server/diagnostic-outlet.ts').some(h=>h.reason==='DIAGNOSTIC_SINK_OUTSIDE_OUTLET'));
  put('index.server.ts',"import {wire} from './logging.mjs';export default function register(host){wire(host);}");
  put('logging.mjs','export function wire(host){host.handle(route,handler);}');
  assert.ok(hits('S3','logging.mjs').some(h=>h.reason==='REGISTRATION_OUTSIDE_OUTLET'));
});
test('补1 输出人审 CLI 清单的实际条数和字节摘要',t=>{
  const {dir}=fixture(t),record=run(dir,'S5').authority.cliTools;
  const bytes=fs.readFileSync(path.join(root,record.file)), entries=JSON.parse(bytes);
  assert.equal(record.count,entries.length);
  assert.equal(record.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.equal(new Set(entries.map(row=>row.file)).size,entries.length);
  for(const row of entries){
    assert.match(row.file,/^stage\/terminal-chat\/(?:[\w-]+\/)*[\w-]+\.mjs$/);
    assert.ok(row.packageEvidence && row.runtimeEvidence && row.cliEvidence);
  }
});
