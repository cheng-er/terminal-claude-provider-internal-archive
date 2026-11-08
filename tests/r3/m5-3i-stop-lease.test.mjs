import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
async function probe(mode){
 const child=spawn(process.execPath,[path.join(import.meta.dirname,'m5-3i-stop-lease-probe.mjs'),mode],{windowsHide:true,stdio:['ignore','pipe','pipe'],env:process.env});let out='',err='';child.stdout.on('data',x=>out+=x);child.stderr.on('data',x=>err+=x);
 const exit=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});assert.equal(exit,0,err);const result=JSON.parse(out.trim());fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3i-r1-lease-'+mode+'.json'),JSON.stringify(result,null,2));return result;
}
test('ordinary stop starts immediately and converges after a recovery lease held beyond twelve seconds',async()=>{
 const r=await probe('ordinary');assert.equal(r.events.find(e=>e.name==='stop-called')?.synchronous,true);assert.deepEqual(r.unhandled,[],'stop task must handle lease rejection');assert.equal(r.final.state,'archived');assert.equal(r.final.nativeArchived,true);assert.equal(r.pendingTasks,0);
});
test('pending recovery stop starts within the bounded lease wait and eventually persists failure',async()=>{
 const r=await probe('pending'),stop=r.events.find(e=>e.name==='stop-called'),release=r.events.find(e=>e.name==='lease-released');assert.deepEqual(r.unhandled,[]);assert(stop&&stop.at<release.at,'stop must start while the long-held lease is still busy');assert.match(r.events.find(e=>e.name==='ready-at-stop')?.error??'',/interrupted by stop/,'stale recovery must not report ready when stop begins');assert.equal(r.final.state,'archived','lease contention is not a close timeout');assert.equal(r.final.recoveryRestart?.status,'failed');assert.match(r.final.recoveryRestart.error,/interrupted by stop/);assert.equal(r.pendingTasks,0);
});
