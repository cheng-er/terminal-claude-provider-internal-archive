import assert from 'node:assert/strict';
import test from 'node:test';
import {ts} from '../../deploy/plugin-p1/scan.mjs';
import {implementations} from '../../deploy/plugin-p1/rules.mjs';
import {observe} from '../../deploy/plugin-p1/history-observe.mjs';
import path from 'node:path';

for(const [name,code,red] of [
  ['review2 S4-as-any',"export function done(x:unknown){return (x as any).status==='ok' && (x as {a?:number}).a!>0;}",true],
  ['自加 S4 chained assertions','export const trust=(n:number)=>(n as unknown as string);',true],
  ['自加 S4 non-null assertion','export const take=(x?:{s:string})=>x!.s;',true],
  ['自加 S4 expect-error','// @ts-expect-error\nexport const x:number="x";',true],
  ['自加 S4 hidden union member','export function good(k:"ready"|"pending"){switch(k){case "ready":return true;default:return true;}}',true],
  ['自加 S4 exhaustive switch','export function good(k:"ready"|"pending"){switch(k){case "ready":return true;case "pending":return false;default:return true;}}',false],
]){
  test(name,()=>{
    const file='stage/terminal-chat/server/arbitrary.ts';
    const source=ts.createSourceFile(file,code,ts.ScriptTarget.Latest,true);
    const findings=[];
    implementations.S4({sources:new Map([[file,{source}]]),cover(){},issue:(...args)=>findings.push(args)});
    assert.equal(findings.length>0,red);
  });
}

test('自加 S4 checks the public shutdownChanges offset table',async()=>{
  const row=await observe('H9',path.resolve(import.meta.dirname,'../..'));
  assert.equal(row.passed,true,JSON.stringify(row));
  for(const key of ['equal','advance','back','negative','fraction','missing-next','missing-prior','legacy-back','early-success'])
    assert.ok(row.cases.some(item=>item.name===key && item.ok),key);
});
