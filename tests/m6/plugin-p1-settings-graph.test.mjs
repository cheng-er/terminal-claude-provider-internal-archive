import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const prefix='stage/terminal-chat/';
const original="export function save(p){publishActivationPermit(p);}";
const fixtureSettings={
  'index.server.ts':"import {mount} from './server/routes'; import {runtime as checked} from './server/trusted-bootstrap'; export default function contribute(ctx){mount(ctx,{protectedRoots:checked.protectedRoots});}",
  'server/trusted-bootstrap.ts':"export const runtime={protectedRoots:[]};",
  'server/routes.ts':"import {save as apply} from './worker'; export function mount(host){const form=host.registerSettings({id:'fixture'}); host.handle('settings.save',()=>apply(form));}",
  'server/worker.ts':"import {writeFile as update} from 'node:fs/promises'; export function save(form){return update('fixture',String(form));}",
};
const cases=[
  ['review2 A5-new-settings-module','UNCLASSIFIED_MODULE',{'index.server.ts':'export default function contribute(){}','server/settings-rpc.ts':original},'server/settings-rpc.ts','UNCLASSIFIED_MODULE'],
  ['review2 A5-host-settings-write','UNCLASSIFIED_MODULE',{'index.server.ts':'export default function contribute(){}','server/host-settings.ts':"import fs from 'node:fs';export function save(f){return fs.promises.writeFile(f,'x');}"},'server/host-settings.ts','UNCLASSIFIED_MODULE'],
  ['review2 S3-rpc-module','UNCLASSIFIED_MODULE',{'index.server.ts':'export default function contribute(){}','server/settings-rpc.ts':"export function reply(error){return {code:'X',message:error.message};}"},'server/settings-rpc.ts','UNCLASSIFIED_MODULE'],
  ['review2 S2-server-vs-client','UNCLASSIFIED_MODULE',{'index.server.ts':'export default function contribute(){}','server/compat.mjs':'export function ok(serverInfo,pinnedClientVersion){return serverInfo.version===pinnedClientVersion;}'},'server/compat.mjs','UNCLASSIFIED_MODULE'],
  ['自加 A5 wired writer','A5',fixtureSettings,'server/worker.ts','SETTINGS_ACTIVATION_WRITE'],
  ['自加 A5 wired review2 activation binding','A5',{...fixtureSettings,'server/worker.ts':"import {publishActivationPermit} from './permit';"+original,'server/permit.ts':"import {writeFileSync as publish} from 'node:fs';export function publishActivationPermit(p){publish(p,'synthetic');}"},'server/permit.ts','SETTINGS_ACTIVATION_WRITE'],
  ['自加 A5 transitive re-export','A5',{...fixtureSettings,'server/worker.ts':"export {save} from '../shared/deep';",'shared/deep.ts':fixtureSettings['server/worker.ts']},'shared/deep.ts','SETTINGS_ACTIVATION_WRITE'],
  ['自加 A5 bound callback','A5',{...fixtureSettings,'server/routes.ts':"import {save} from './worker';export function mount(c){c.registerSettings({});c.handle('settings.persist',save);}"},'server/worker.ts','SETTINGS_ACTIVATION_WRITE'],
  ['自加 A5 pipeline writer outside settings','A5',{...fixtureSettings,'server/worker.ts':'export function save(form){return form;}','server/other.ts':fixtureSettings['server/worker.ts'],'index.server.ts':fixtureSettings['index.server.ts']+"import './server/other';"},null,null],
];
for(const [name,rule,files,target,reason] of cases) {
  test(name,t=>{
    const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT??path.join(import.meta.dirname,'../../../runs/rework1/fixtures'));
    fs.mkdirSync(parent,{recursive:true});
    const root=fs.mkdtempSync(path.join(parent,'settings-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    for(const [file,body] of Object.entries(files)){
      const dest=path.join(root,prefix,file);
      fs.mkdirSync(path.dirname(dest),{recursive:true});fs.writeFileSync(dest,body);
    }
    const result=run(root,rule,{registry:[]});
    assert.equal(result.exit,target?1:0,JSON.stringify(result));
    if(target)assert.ok(result.findings.some(row=>row.rule===rule && row.file===prefix+target && row.reason===reason),JSON.stringify(result));
  });
}
