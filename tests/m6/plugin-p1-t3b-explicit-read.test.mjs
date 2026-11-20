import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const file=path.resolve(import.meta.dirname,'../../stage/terminal-chat/server/explicit-read.ts');
const marker='T3B Explicit/Read Marker';

test('T3b-1 explicitRead 生成独立的显式读取 DTO，原样带回用户要读的值',async()=>{
  const {explicitRead}=await import(pathToFileURL(file).href);
  for(const value of [marker,'',' C:\\Users\\x ']){
    const dto=explicitRead(value);
    assert.deepEqual(dto,{kind:'explicit-read',value});
    assert.deepEqual(Object.keys(dto),['kind','value']);
    assert.ok(Object.isFrozen(dto));
    assert.ok(!('code' in dto) && !('message' in dto),'不与诊断 DTO 混用');
  }
});

test('T3b-1 explicitRead 拒绝非字符串，错误里不回显输入',async()=>{
  const {explicitRead}=await import(pathToFileURL(file).href);
  for(const value of [undefined,null,42,{value:marker},[marker],new String(marker),Symbol(marker)]){
    assert.throws(()=>explicitRead(value),error=>error instanceof TypeError && !String(error.message).includes(marker));
  }
});

test('T3b-1 explicit-read 模块只导出 explicitRead',async()=>{
  assert.deepEqual(Object.keys(await import(pathToFileURL(file).href)),['explicitRead']);
});
