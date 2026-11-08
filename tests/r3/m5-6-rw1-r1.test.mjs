import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
test('M5-6 R1 later same text owns its receipt with or without intervening delivery',async t=>{
 for(const middle of [false,true]){
  const directory=fs.mkdtempSync(path.join(process.env.TEMP,'m5-6-rw1-r1-')),file=directory+'/transcript.jsonl';
  const pre=JSON.stringify({type:'assistant',sessionId:'s',message:{content:'working'}})+'\n';fs.writeFileSync(file,pre);
  const q=new DeliveryQueue({directory,terminalId:'t',runId:'r',now:()=>1000000,emit(){},inspect(){},write(){}});q.kick=()=>{};
  const first={id:'first',body:'same',state:'unverified',finishedAt:1,sessionId:'s',transcriptPath:file,startOffset:0};
  const between={id:'between',body:'other',state:'unverified',finishedAt:2,sessionId:'s',transcriptPath:file,startOffset:Buffer.byteLength(pre)};
  const second={id:'second',body:'same',state:'verifying',sessionId:'s',transcriptPath:file,startOffset:Buffer.byteLength(pre)};
  q.state.entries=middle?[first,between,second]:[first,second];const row={type:'user',uuid:'new',sessionId:'s',message:{content:'same'}};fs.appendFileSync(file,JSON.stringify(row)+'\n');
  try{assert.equal(q.displayRecord(row)?.id,'second');assert.equal(first.state,'unverified');assert.equal(second.state,'delivered');delete q.state.recordMap.new;delete second.recordId;second.state='unverified';second.finishedAt=1000000;assert.equal(q.displayRecord(row)?.id,'second');assert.equal(first.state,'unverified');
  }finally{await q.close();fs.rmSync(directory,{recursive:true,force:true});}
 }
});
