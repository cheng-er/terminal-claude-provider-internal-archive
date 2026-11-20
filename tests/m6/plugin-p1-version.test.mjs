import {copyProductContract} from './fixtures/plugin-p1-product-contract.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const cases = [
  ['返工5-裁定3 改期望 review2 S2-renamed-vars', 'export function ok(client,expected){const actual=client.getLastServerInfoMessage()?.version;return expected===actual;}',0],
  ['返工5-裁定3 改期望 review2 S2-info-version', "const SDK_VERSION='0.16.2';export function ok(client){const info=client.getLastServerInfoMessage();if(info.version!==SDK_VERSION)throw Error('x');}",0],
  ['返工5-裁定3 改期望 review2 S2-orig-names', 'export function ok(client,vendor){const daemon=client.getLastServerInfoMessage()?.version;return daemon!==vendor;}',0],
  ['返工4-裁定1 改期望 自加 S2 nested destructuring through helper', 'function pick({serverInfo:{version:out}}){return out} export async function read(c){return pick(await c.getStatus());}',0],
  ['返工4-裁定1 改期望 自加 S2 reassigned binding', "export async function read(c){let a;a=await c.handshake();const b=a;return b['version'];}",0],
  ['自加 S2 imported SDK constant alias', "import {CLIENT_VERSION as stamp} from '@getpaseo/client';export default stamp;",1],
  ['自加 S2 namespace SDK constant', "import * as api from '@getpaseo/client';export default api.CLIENT_VERSION;",1],
  ['返工4-裁定1 改期望 自加 S2 destructured helper argument across modules', "import {take} from './detail'; export const read=c=>take(c.handshake());",0,undefined,'export const take=({version:stamp})=>stamp;'],
  ['自加 S2 re-exported constant', "export {VERSION as artifactTag} from '@getpaseo/client';",1],
  ['自加 S2 manifest host range', "import config from '../paseo-plugin.json'; const {requirements:{paseo:range}}=config; export default range;",1],
  ['自加 S2 unrelated DTO', 'export const read=record=>record.version;',0],
  ['返工5-裁定3 改期望 自加 S2 check through a second module', "import {take} from './detail'; export const read=c=>take(c.getLastServerInfoMessage());",0,undefined,'export function take(value){return value.version;}'],
  ['review2 S2-range-exact', 'export {};',1,'>=0.16.2 <=0.16.2'],
  ['自加 S2 open endpoints pin one patch', 'export {};',1,'>0.16.1 <0.16.3'],
  ['自加 S2 range spans two patches', 'export {};',0,'>=0.16.2 <=0.16.3'],
];
for (const [name, code, expected, range='>=0.16.2 <0.17.0', other] of cases) {
  test(name, t => {
    const parent=path.resolve(process.env.PLUGIN_P1_TEST_ROOT ?? path.join(import.meta.dirname,'../../../runs/rework2/fixtures'));
    fs.mkdirSync(parent,{recursive:true});
    const root=fs.mkdtempSync(path.join(parent,'versions-'));
    t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
    copyProductContract(root, 'S2');
    const plugin=path.join(root,'stage/terminal-chat');
    fs.mkdirSync(path.join(plugin,'server'),{recursive:true});
    fs.writeFileSync(path.join(plugin,'index.server.ts'),"export * from './server/main';");
    fs.writeFileSync(path.join(plugin,'server/main.ts'),code);
    if(code.includes('getLastServerInfoMessage')){
      const entry=code.includes('function ok(')?'ok':'read';
      fs.mkdirSync(path.join(plugin,'tools/plugin-files'),{recursive:true});
      fs.writeFileSync(path.join(plugin,'tools/plugin-files/sdk.mjs'),'export class DaemonClient {}');
      fs.writeFileSync(path.join(plugin,'index.server.ts'),"import {DaemonClient} from './tools/plugin-files/sdk.mjs';import {"+entry+"} from './server/main';"+entry+"(new DaemonClient());");
    }
    if(other)fs.writeFileSync(path.join(plugin,'server/detail.ts'),other);
    fs.writeFileSync(path.join(plugin,'paseo-plugin.json'),JSON.stringify({requirements:{paseo:range}}));
    const result=run(root,'S2');
    assert.equal(result.exit,expected,JSON.stringify(result));
    if(expected) assert.ok(result.findings.some(hit=>hit.rule==='S2' &&
      hit.file.endsWith(name.includes('range-exact')||name.includes('endpoints')?'/paseo-plugin.json':'/main.ts')));
  });
}
