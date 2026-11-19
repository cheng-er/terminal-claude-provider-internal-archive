import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {cases} from './fixtures/plugin-p1-review3.mjs';
import {baseFiles} from './fixtures/plugin-p1-review2.mjs';
import {run} from '../../deploy/plugin-p1/check.mjs';

const internal=new Set(['S3-promise-reject-wrap','S3-emitter-error','S3-node-callback','S3-allsettled-reason']);
const fictitious=new Set(['S2-then-callback','自加 method-alias']);
const narrowed=new Set(['S2-legit-gate','S2-legit-capabilities','S1-legit-plugins-dir']);
const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework3/fixtures'));
const stage='stage/terminal-chat/';
const loader='tools/plugin-files/sdk.mjs';
const extra=[
  ['S2','local-status',"const record={status:'ok'};export const read=()=>record.status;",0],
  ['S2','local-status-method',"const db={getStatus(){return true;}};export const read=()=>db.getStatus();",0],
  ['S2','sdk-destructure',"import * as api from '@getpaseo/client';const {VERSION:x}=api;export {x};"],
  ['S3','local-handler',"const dispatch={handle(){return 1;}};export const call=()=>dispatch.handle();",0],
  ['S3','reexport-stdout',"export {stdout as output} from 'node:process';"],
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
for(const row of [...cases,...extra]){
  const {id,files}=row;
  const rule=['A1-eval-require','A1-worker-url'].includes(id)?'S1':row.rule;
  const expected=internal.has(id)||fictitious.has(id)?0:narrowed.has(id)?1:row.expect;
  test((fictitious.has(id)?'返工4-裁定1 改期望 ':internal.has(id)?'返工3-裁定1 改期望 ':id.startsWith('自加')?'':'review3 ')+id,t=>{
    fs.mkdirSync(parent,{recursive:true});
    const root=fs.mkdtempSync(path.join(parent,'boundary-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    const product=path.join(root,stage);
    const fixture={...baseFiles,'sdk.mjs':'export const DaemonClient=class {};',[loader]:baseFiles['sdk.mjs'],
      'provider/paseo-plugin.json':baseFiles['paseo-plugin.json'],'nested/paseo-plugin.json':baseFiles['paseo-plugin.json'],'nested/server/deep.ts':'export const x=1;',
      'provider/server/lifecycle.mjs':'export const wrapTerminalConnection=()=>{};',
      'shared/settings-contract.ts':'export type Anything=unknown;','server/deep.ts':'export const x=1;','server/lifecycle.mjs':'export {};','client/settings-screen.tsx':'export {};'};
    if(rule==='S2')fixture[loader]='export class DaemonClient {}';
    if(rule==='S3')fixture['index.server.ts']='export {};';
    for(const [name,body] of Object.entries(files)){
      fixture[name]=typeof body==='function'?body(fs.readFileSync(path.join(import.meta.dirname,'../../',stage,name))):body;
    }
    if(rule==='S2' && files['server/compat3.mjs']?.includes('getLastServerInfoMessage') && !files['server/compat3.mjs'].includes('new DaemonClient')){
      fixture[loader]='export class DaemonClient {}';
      const entry=id==='S2-this-field'?'Gate':'ok';
      fixture['index.server.ts']="import {"+entry+"} from './server/compat3.mjs';import {DaemonClient} from './"+loader+"';"+(entry==='Gate'?'new ':'')+entry+"(new DaemonClient());";
    }
    for(const [name,body] of Object.entries(fixture)){
      const file=path.join(name.startsWith('deploy/')?root:product,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,body);
    }
    const result=run(root,rule);
    assert.equal(result.exit,expected,JSON.stringify(result.findings));
    if(expected)assert.ok(result.findings.some(hit=>hit.rule===rule && Object.keys(files).some(f=>hit.file===stage+f)),
      JSON.stringify(result.findings));
  });
}
