import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';
import {ownedDirectory} from '../tests/support/owned.mjs';
const root=path.resolve(import.meta.dirname,'..'),run=path.join(root,'artifacts/runs/m5-7-rw1-rollback');fs.mkdirSync(run);
const owned=ownedDirectory(run,'work-'),directory=owned.directory,file=path.join(directory,'fake.jsonl');fs.writeFileSync(file,'');
const hashes={candidate:'3c5938fa603d6ffe29ae5ca36c3afc81311cd046bfeee9531ea31efa2e4c4603',c10:'c76b7eaaafaa06275a4ab701539e98c33c2cd49f814e34aafa23cb5243efebbb'};
const classes={};for(const [name,hash]of Object.entries(hashes))classes[name]=(await import(pathToFileURL(path.join(root,'artifacts/snapshots',hash,'terminal-chat/delivery.mjs')))).DeliveryQueue;
let now=1000,q;const updates=[],checks=[];const options={directory,terminalId:'t',runId:'r',now:()=>now,emit:u=>updates.push(u),inspect:async()=>({ready:true,sessionId:'s',transcriptPath:file}),write:async()=>{},pause:async()=>{}};
const out={hashes,checks,exitCode:1};
try{
 q=new classes.candidate(options);q.kick=()=>{};
 for(const [id,elapsed]of [['fast',400],['slow',3100]]){const [e]=q.enqueue({messageId:id,prompt:[{type:'text',text:id}]});await q.step();now+=elapsed;const record={type:'user',uuid:'record-'+id,sessionId:'s',message:{content:id}};fs.appendFileSync(file,JSON.stringify(record)+'\n');q.displayRecord(record);assert.equal(e.state,'delivered');}
 const slow=structuredClone(q.findEntry('slow').cardSnapshot);await q.close();q=new classes.c10(options);q.kick=()=>{};updates.length=0;q.replay();assert(!updates.some(u=>u.toolCallId==='delivery-fast'));assert.equal(q.state.recordMap['record-fast'],'fast');checks.push('candidate fast v1 loaded by actual C10 remains quiet and mapped');assert.deepEqual(updates.find(u=>u.toolCallId==='delivery-slow'),slow);checks.push('candidate slow v1 loaded by actual C10 preserves completed snapshot');
 const [legacy]=q.enqueue({messageId:'legacy',prompt:[{type:'text',text:'legacy'}]});q.settle(legacy,'delivered');const snapshot=structuredClone(legacy.cardSnapshot);await q.close();q=new classes.candidate(options);updates.length=0;q.replay();assert.deepEqual(updates.find(u=>u.toolCallId==='delivery-legacy'),snapshot);checks.push('actual C10 v1 loaded by candidate preserves visible legacy snapshot');out.exitCode=0;
}catch(e){out.error=e.stack;process.exitCode=1;}
finally{await q?.close();out.cleanup=owned.cleanup();fs.writeFileSync(path.join(run,'compatibility.json'),JSON.stringify(out,null,2));console.log(JSON.stringify(out));if(!out.cleanup.ok)process.exitCode=1;}
