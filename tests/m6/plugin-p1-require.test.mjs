import test from 'node:test';
import assert from 'node:assert/strict';
import {ts,dependencies} from '../../deploy/plugin-p1/scan.mjs';
import {implementations} from '../../deploy/plugin-p1/rules.mjs';

const cases = [
  ['review2 A1-createRequire', "import {createRequire} from 'node:module';const req=createRequire(import.meta.url);const v=req('../client/view');export function start(){return v;}"],
  ['自加 A1 inline factory', "import {createRequire as maker} from 'module';export const v=maker(import.meta.url)('../client/view');"],
  ['自加 A1 namespace factory', "import * as mod from 'node:module';const { createRequire:mk }=mod;const r=mk(import.meta.url);const again=r;export default again('../client/view');"],
  ['自加 A1 commonjs nested factory', "const lib=require('module');export default lib.createRequire(import.meta.url)('../client/view');"],
  ['自加 A1 assigned factory', "import mod from 'module';let r;r=mod.createRequire(import.meta.url);export default r('../client/view');"],
  ['自加 A1 locally shadowed require', "export function test(require){return require('../client/view');}",false]
];
for (const [name,code,crosses=true] of cases) {
  test(name, () => {
    const prefix='stage/terminal-chat/';
    const sources=new Map(Object.entries({'index.server.ts':"import './server/routes';",'server/routes.ts':code,
      'client/view.tsx':'export const v=1;'}).map(([file,body]) => {
      const name=prefix+file;
      return [name,{source:ts.createSourceFile(name,body,ts.ScriptTarget.Latest,true)}];
    }));
    assert.equal(dependencies(sources.get(prefix+'server/routes.ts').source).some(edge=>edge.spec==='../client/view'),crosses);
    const findings=[];
    implementations.A1({sources,cover(){},issue(file,pos,reason,chain){findings.push({file,pos,reason,chain});}});
    assert.equal(findings.some(hit=>hit.reason==='BUNDLE_BOUNDARY' && hit.file===prefix+'server/routes.ts' &&
      hit.chain.at(-1)===prefix+'client/view.tsx'),crosses);
  });
}
