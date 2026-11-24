import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {review4} from './fixtures/plugin-p1-review4.mjs';
import {cases} from './fixtures/plugin-p1-review3.mjs';
import {baseFiles} from './fixtures/plugin-p1-review2.mjs';
import {run} from '../../deploy/plugin-p1/check.mjs';

const internal=new Set(['S3-promise-reject-wrap','S3-emitter-error','S3-node-callback','S3-allsettled-reason']);
const fictitious=new Set(['S2-then-callback','自加 method-alias']);
const narrowed=new Set(['S2-legit-gate','S2-legit-capabilities','S1-legit-plugins-dir']);
const repo=path.resolve(import.meta.dirname,'../..');
const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework3/fixtures'));
const stage='stage/terminal-chat/';
const loader='tools/plugin-files/sdk.mjs';
const extra=[
  ['S2','unrelated-package',"import fs from 'node:fs';import path from 'node:path';export const read=file=>fs.readFileSync(path.resolve(path.dirname(file),'../package.json'));",0],
  ['S3','log-read',"import fs from 'node:fs/promises';export const read=()=>fs.open(process.env.TERMINAL_CHAT_LOG_DIR+'/events','r');",0],
  ['S2','local-status',"const record={status:'ok'};export const read=()=>record.status;",0],
  ['S2','local-status-method',"const db={getStatus(){return true;}};export const read=()=>db.getStatus();",0],
  ['S2','sdk-destructure',"import * as api from '@getpaseo/client';const {VERSION:x}=api;export {x};"],
  ['S3','local-handler',"const dispatch={handle(){return 1;}};export const call=()=>dispatch.handle();",0],
  ['S3','reexport-stdout',"export {stdout as output} from 'node:process';",0],
  ['S3','destructure-stderr',"const {stderr:out}=process;export {};"],
  ['S2','namespace-json',"import * as meta from '@getpaseo/client/package.json';export default meta;"],
  ['S2','manifest-require',"export const read=()=>require('../paseo-plugin.json');"],
  ['S2','method-alias',"export const pick=c=>{const {handshake:open}=c;return open();}"],
  ['S3','console-value',"export const sink=globalThis.console;"],
  ['S3','stderr-import',"import {stderr as output} from 'node:process';export {output};"],
  ['S3','log-file',"import {appendFile as save} from 'node:fs/promises';export const saveLine=x=>save('plugin.log',x);"],
  ['S3','rpc-direct',"export const wire=(host,f)=>host.handle(definition,f);"],
  ['S3','settings-direct',"export const wire=(host,d)=>host.registerSettings(d);"],
  ['S3','rpc-alias',"export function wire(host){const {handle:h}=host;h(definition,handler);}"],
  ['A1','nested-manifest',"export {x} from '../server/deep';"],
  ['A1','apply-literal',"export const x=require.apply(null,['../server/deep']);"],
  ['A1','shared-require',"export const x=require.call(null,'node:crypto');"],
  ['S1','vm-alias',"import * as runtime from 'vm';export {runtime};"],
  ['S1','worker-global',"export const spawn=(url)=>new globalThis.Worker(url);"],
  ['S1','require-apply',"export const load=x=>Reflect.apply(require,null,[x]);"]
].map(([rule,id,body,expect=1])=>({id:'自加 '+id,rule,files:{[id==='nested-manifest'?'nested/client/deep.ts':id==='shared-require'?'shared/check.ts':'client/variant.ts']:body},expect}));
const anyReceivers=new Set([
  'S2-spread','S2-this-field','S2-computed-key','S2-reflect-get','S2-array-destructure','S2-json-roundtrip',
  'S2-object-assign','S2-legit-capabilities','自加 rpc-direct','自加 settings-direct','自加 rpc-alias',
  'S2-ctl','S2-n1-getDaemonStatus','S2-n2-on-status-event'
]);
for(const row of [...cases,...extra,...review4]){
  const {id,files}=row;
  const rule=['A1-eval-require','A1-worker-url'].includes(id)?'S1':row.rule;
  const expected=anyReceivers.has(id)||internal.has(id)||fictitious.has(id)?0:narrowed.has(id)?1:row.expect;
  test((anyReceivers.has(id)?'返工5-裁定3 改期望 ':'')+(fictitious.has(id)?'返工4-裁定1 改期望 ':internal.has(id)?'返工3-裁定1 改期望 ':id.startsWith('自加')?'':review4.includes(row)?'review4 ':'review3 ')+id,t=>{
    fs.mkdirSync(parent,{recursive:true});
    const root=fs.mkdtempSync(path.join(parent,'boundary-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    if(rule==='S2'||rule==='S3')copyProductContract(root,rule);
    const product=path.join(root,stage);
    const fixture={...baseFiles,'sdk.mjs':'export const DaemonClient=class {};',[loader]:baseFiles['sdk.mjs'],
      'provider/paseo-plugin.json':baseFiles['paseo-plugin.json'],'nested/paseo-plugin.json':baseFiles['paseo-plugin.json'],'nested/server/deep.ts':'export const x=1;',
      'provider/server/lifecycle.mjs':'export const wrapTerminalConnection=()=>{};',
      'shared/settings-contract.ts':'export type Anything=unknown;','server/deep.ts':'export const x=1;','server/lifecycle.mjs':'export {};','client/settings-screen.tsx':'export {};'};
    if(rule==='S2'){
      for(const name of [loader,'sdk.mjs'])fixture[name]=fs.readFileSync(path.join(repo,stage,name),'utf8');
    }
    if(rule==='S3')fixture['index.server.ts']='export {};';
    for(const [name,body] of Object.entries(files)){
      fixture[name]=typeof body==='function'?body(fs.readFileSync(path.join(import.meta.dirname,'../../',stage,name))):body;
    }
    if(rule==='S2' && files['server/compat3.mjs']?.includes('getLastServerInfoMessage') && !files['server/compat3.mjs'].includes('new DaemonClient')){
      const entry=id==='S2-this-field'?'Gate':'ok';
      fixture['index.server.ts']="import {"+entry+"} from './server/compat3.mjs';import {DaemonClient} from './"+loader+"';"+(entry==='Gate'?'new ':'')+entry+"(new DaemonClient());";
    }
    if(['S2-ctl','S2-n1-getDaemonStatus','S2-n2-on-status-event'].includes(id)){
      const entry=id.includes('event')?'watch':'ok';
      fixture['index.server.ts']="import {"+entry+"} from './server/gate4.mjs';import {DaemonClient} from './"+loader+"';"+entry+"(new DaemonClient());";
    }
    if(['自加 rpc-direct','自加 settings-direct','自加 rpc-alias'].includes(id)){
      fixture['index.server.ts']="import {wire} from './client/variant';export default function register(context){wire(context);}";
    }
    if(id==='S3-n9-jsonl-log')fixture['index.server.ts']="import {report} from './server/diag4.mjs';export default function register(){report(process.env.TERMINAL_CHAT_LOG_DIR,new Error());}";
    if(id==='自加 log-file')fixture['client/variant.ts']=fixture['client/variant.ts'].replace("'plugin.log'","process.env.TERMINAL_CHAT_LOG_DIR+'/plugin.log'");
    for(const [name,body] of Object.entries(fixture)){
      const file=path.join(name.startsWith('deploy/')?root:product,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);
    }
    const result=run(root,rule);
    assert.equal(result.exit,expected,JSON.stringify(result.findings));
    if(id==='S1-stub-verifier'){
      const name='sdk-artifact.mjs';
      const lines=fixture[name].split(/\r?\n/);
      const line=lines.findIndex(text=>text.trimStart().startsWith('if (root) return {clientVersion:'))+1;
      assert.ok(line>0,'missing injected early return in '+name);
      const hits=result.findings.filter(hit=>hit.reason==='SDK_VERIFIER_EARLY_RETURN');
      assert.deepEqual(hits.map(hit=>[hit.file,hit.line]),[[stage+name,line]]);
    }
    if(expected)assert.ok(result.findings.some(hit=>hit.rule===rule && Object.keys(files).some(f=>hit.file===stage+f)),
      JSON.stringify(result.findings));
  });
}
