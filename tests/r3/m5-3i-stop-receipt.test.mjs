import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {beginArchive} from '../../stage/terminal-chat/terminal-lease.mjs';
import {ownedDirectory} from '../support/owned.mjs';
import {failureProbe} from './m5-3i-stop-failure-client.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms)),defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function fixture(t){const owned=ownedDirectory(process.env.M5_RUN_ROOT,'receipt-'),directory=owned.directory,sid='terminal-receipt',file=managedPath(directory,sid),intent={agentId:'agent',acpSessionId:sid,activateRequest:'activate',resumeRequest:'restart',restartRequest:'restart',restartTarget:{runId:'run'}},b={agentId:'agent',acpSessionId:sid,terminalId:'hidden',runId:'run',epoch:2,state:'starting',recoveryStart:{runId:'run'},lastRestartRequest:'restart',recoveryRestart:{requestId:'restart',runId:'run',epoch:2,status:'pending'}};const put=(f,v)=>{fs.mkdirSync(path.dirname(f),{recursive:true});fs.writeFileSync(f,JSON.stringify(v));};put(file,b);put(path.join(directory,'intents',sid+'.json'),intent);const events=[],owner=new ManagedOwner({directory,runtime:{},log:(name,data)=>events.push({name,...data})}),bridge=new ManagedBridge({directory,log(){}});Object.assign(bridge,{sid,intent:{...intent},promptRestartRequest:'restart'});owner.nextCleanup=Infinity;t.after(async()=>{await owner.drain();assert(owned.cleanup().ok);});return {directory,sid,file,b,intent,owner,bridge,events};}
test('finishPrompt merge preserves the owner interrupted-by-stop receipt',async t=>{
 const f=fixture(t),read=defer(),release=defer(),nativeRead=fsp.readFile;
 fsp.readFile=async function(p,...args){const stack=new Error().stack,data=await nativeRead.call(this,p,...args);if(p===f.file&&stack.includes('ManagedBridge.finishPrompt')){read.resolve();await release.promise;}return data;};let finish;
 try{finish=f.bridge.finishPrompt();await read.promise;f.owner.scheduleStop({},f.b,[],{bindings:{}},async()=>{},f.intent,f.file);release.resolve();await finish;await f.owner.drain();const final=JSON.parse(fs.readFileSync(f.file));fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3i-r1-receipt-merge.json'),JSON.stringify({final,events:f.events}));assert.equal(final.state,'archived');assert.equal(final.recoveryRestart?.status,'failed');assert.match(final.recoveryRestart.error,/interrupted by stop/);assert.equal(final.recoveryStart,undefined);assert.equal(JSON.parse(fs.readFileSync(path.join(f.directory,'intents-done',f.sid+'.json'))).restartTarget,undefined);}finally{release.resolve();await finish;fsp.readFile=nativeRead;}
});
test('durable archive fence rejects stale ready recovery receipts',async t=>{
 const f=fixture(t);beginArchive(f.directory,f.b.terminalId,f.b.runId);f.b.state='running';f.b.recoveryRestart.status='ready';assert.throws(()=>f.bridge.restartReady(f.b,'restart','previous'),/interrupted by stop/);delete f.b.recoveryRestart;assert.throws(()=>f.bridge.restartReady(f.b,'restart','previous'),/interrupted by stop/,'cleared receipt cannot bypass the run fence');assert.equal(f.bridge.restartReady({...f.b,state:'archived'},'restart','run'),false,'ordinary restart may still wait for its new run');assert.equal(f.bridge.restartReady({...f.b,runId:'new-run'},'restart','run'),true,'old fence cannot reject a different run');
});
test('stop persistence retries on later ticks with an interval and without repeating terminal stop',async t=>{
 const f=fixture(t);delete f.b.recoveryStart;delete f.b.recoveryRestart;let writes=0,stops=0,now=0;f.owner.now=()=>now;const persist=f.owner.persist.bind(f.owner),stop=f.owner.stop.bind(f.owner);f.owner.persist=async(...args)=>{if(++writes<=2)throw Error('injected disk failure');return persist(...args);};f.owner.stop=async(...args)=>{stops++;return stop(...args);};f.owner.scheduleStop({},f.b,[],{bindings:{}},async()=>{},f.intent,f.file);
 const wait=async fn=>{for(let i=0;i<200&&!fn();i++)await pause(10);assert(fn());};await wait(()=>writes===1);await f.owner.tick({},[],{bindings:{}},async()=>{});assert.equal(writes,1);now=1000;await f.owner.tick({},[],{bindings:{}},async()=>{});await wait(()=>writes===2);now=2000;await f.owner.tick({},[],{bindings:{}},async()=>{});await f.owner.drain();assert.equal(stops,1);assert.equal(JSON.parse(fs.readFileSync(f.file)).state,'archived');const retries=f.events.filter(e=>e.name==='managed-stop-retry');assert.equal(retries.length,2);assert(retries.every(e=>e.retryMs===1000&&e.error.includes('injected disk failure')));fs.writeFileSync(path.join(process.env.M5_RUN_ROOT,'m5-3i-r1-persist-retries.json'),JSON.stringify({writes,stops,events:f.events}));
});
test('real stop errors retain baseline close-timeout and visible notice semantics',async()=>{
 const r=await failureProbe('persistent-stop');assert.equal(r.calls,1);assert.equal(r.visible.state,'close-timeout');assert.match(r.visible.notice?.text??'',/persistent stop failure/);assert(r.drained);assert.equal(r.pending,0);assert.deepEqual(r.unhandled,[]);
});
