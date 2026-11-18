import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
test('M5-6 R6 Claude queued checks read transcript and capture at most once per five seconds',async()=>{const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-6-rw1-r6-')),file=directory+'/t.jsonl';fs.writeFileSync(file,JSON.stringify({type:'queue-operation',operation:'enqueue',sessionId:'s',content:'busy',timestamp:new Date(1000).toISOString()})+'\n');let now=1000,captures=0,reads=0;const native=fs.readFileSync;const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',now:()=>now,emit(){},write(){},inspect:async()=>{captures++;return {ready:false};}});q.kick=()=>{};q.state.entries=[{id:'m',body:'busy',state:'verifying',sessionId:'s',transcriptPath:file,startOffset:0,attemptAt:1000,verifyDeadline:21000,writtenVerifyDeadline:21000}];
 const open=fs.openSync,close=fs.closeSync,transcriptFds=new Set();
 try{
  await q.step();const before=captures;
  fs.openSync=function(target,...args){
   const fd=open.call(this,target,...args);
   if(target===file)transcriptFds.add(fd);
   return fd;
  };
  fs.closeSync=function(fd,...args){
   const result=close.call(this,fd,...args);
   transcriptFds.delete(fd);
   return result;
  };
  fs.readFileSync=function(target,...args){
   if(target===file||transcriptFds.has(target))reads++;
   return native.call(this,target,...args);
  };
  for(now=2000;now<6000;now+=1000)await q.step();
  assert.equal(captures,before);assert.equal(reads,0);
  now=6000;await q.step();assert(captures>before);assert(reads>0);
 }finally{
  fs.openSync=open;fs.closeSync=close;fs.readFileSync=native;
  await q.close();fs.rmSync(directory,{recursive:true,force:true});
 }
});
