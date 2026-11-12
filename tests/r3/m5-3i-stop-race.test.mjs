import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {ManagedOwner,managedPath} from '../../stage/terminal-chat/managed-owner.mjs';
import {ManagedBridge} from '../../stage/terminal-chat/managed-bridge.mjs';
import {recoveryLease} from '../../stage/terminal-chat/recovery-access.mjs';
import {ownedDirectory} from '../support/owned.mjs';

const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const write=(p,v)=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,JSON.stringify(v));};
function fixture(t,label){
 const owned=ownedDirectory(process.env.M5_RUN_ROOT,'stop-race-'+label+'-'),directory=owned.directory,sid='terminal-'+label,file=managedPath(directory,sid),intentFile=path.join(directory,'intents',sid+'.json');
 const intent={agentId:'agent',acpSessionId:sid,activateRequest:'activation',resumeRequest:'restart',restartRequest:'restart',restartTarget:{runId:'run'}};
 const b={agentId:'agent',acpSessionId:sid,runId:'run',epoch:2,state:'running',nativeArchived:false,recoveryRestart:{requestId:'restart',runId:'run',epoch:2,status:'ready'}};
 write(file,b);write(intentFile,intent);
 const bridge=new ManagedBridge({directory,log(){}});Object.assign(bridge,{sid,intent:{...intent},promptRestartRequest:'restart'});
 const owner=new ManagedOwner({directory,runtime:{},log(){}});
 t.after(async()=>{await owner.drain();assert.equal(owned.cleanup().ok,true);});
 const client={isConnected:true,fetchAgent:async()=>({agent:{id:b.agentId,provider:'terminal-claude',persistence:{sessionId:sid},archivedAt:new Date().toISOString()}})};
 return {directory,sid,file,intentFile,intent,b,bridge,owner,client};
}

test('finishPrompt stale read cannot overwrite scheduleStop archived persistence',async t=>{
 const f=fixture(t,'archive'),read=deferred(),release=deferred(),contended=deferred(),events=[];
 const nativeRead=fsp.readFile,nativeOpen=fs.openSync,lock=path.join(f.directory,'terminal-writes','recovery-'+f.sid+'.lock');
 // Hold the actual bytes read by finishPrompt, before its managed write. No
 // product code is rewritten; scheduleStop and persist run unchanged.
 fsp.readFile=async function(p,...args){const stack=new Error().stack,data=await nativeRead.call(this,p,...args);if(p===f.file&&stack.includes('ManagedBridge.finishPrompt')){events.push({event:'bridge-read',binding:JSON.parse(data)});read.resolve();await release.promise;}return data;};
 fs.openSync=function(p,...args){try{return nativeOpen.call(this,p,...args);}catch(e){if(p===lock&&e.code==='EEXIST'){events.push({event:'stop-persist-waits-for-lease'});contended.resolve('lease-blocked');}throw e;}};
 let finish,stop;
 try{
  finish=f.bridge.finishPrompt();await read.promise;
  f.owner.scheduleStop(f.client,structuredClone(f.b),[],{bindings:{}},async()=>{},f.intent,f.file);
  stop=f.owner.stops.get(f.sid);assert(stop);
  const order=await Promise.race([stop.then(()=>{events.push({event:'owner-persisted',binding:JSON.parse(fs.readFileSync(f.file))});return 'persisted';}),contended.promise]);
  events.push({event:'release-bridge',order});release.resolve();await finish;await stop;
  const final=JSON.parse(fs.readFileSync(f.file));events.push({event:'final',binding:final});
  write(path.join(process.env.M5_RUN_ROOT,'m5-3i-stop-race.json'),{barrier:'finishPrompt managed readFile captured bytes before return/write',order,events,final});
  assert.equal(final.state,'archived','bridge stale write must not restore running after stop');assert.equal(final.nativeArchived,true);assert.equal(final.lastActivation,'activation');assert.equal(final.recoveryRestart,undefined,'stop must not revive a receipt cleared by finishPrompt');
 }finally{release.resolve();await Promise.allSettled([finish,stop].filter(Boolean));fsp.readFile=nativeRead;fs.openSync=nativeOpen;}
});

test('ordinary stop is registered under the explicit lease and starts only after release',async t=>{
 const f=fixture(t,'immediate');delete f.b.recoveryRestart;write(f.file,f.b);
 let called=false;const nativeStop=f.owner.stop.bind(f.owner);f.owner.stop=async(...args)=>{called=true;return nativeStop(...args);};
 let task;await recoveryLease(f.directory,f.sid,async lease=>{f.owner.scheduleStop(f.client,f.b,[],{bindings:{}},async()=>{},f.intent,f.file,true,{lease});assert.equal(called,false,'physical stop must not reenter the caller lease');task=f.owner.stops.get(f.sid);assert(task);});
 f.owner.flushPendingStops();await task;assert.equal(called,true);assert.equal(JSON.parse(fs.readFileSync(f.file)).state,'archived');
});

test('absorbed restart prompt clears markers and later save cannot revive them',async t=>{
 const f=fixture(t,'markers');await f.bridge.finishPrompt();
 assert.equal(JSON.parse(fs.readFileSync(f.file)).recoveryRestart,undefined);assert.equal(JSON.parse(fs.readFileSync(f.intentFile)).restartTarget,undefined);
 f.bridge.committed=true;await f.bridge.save();assert.equal(JSON.parse(fs.readFileSync(f.intentFile)).restartTarget,undefined);assert.equal(JSON.parse(fs.readFileSync(f.file)).recoveryRestart,undefined);
});
