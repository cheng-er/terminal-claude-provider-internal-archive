import assert from 'node:assert/strict';
import test from 'node:test';
import {observe} from '../../deploy/plugin-p1/history-observe.mjs';
import path from 'node:path';

test('自加 S4 checks the public shutdownChanges offset table',async()=>{
  const row=await observe('H9',path.resolve(import.meta.dirname,'../..'));
  assert.equal(row.passed,true,JSON.stringify(row));
  for(const key of ['equal','advance','back','negative','fraction','missing-next','missing-prior','legacy-back','early-success'])
    assert.ok(row.cases.some(item=>item.name===key && item.ok),key);
});
