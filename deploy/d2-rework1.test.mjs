import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {fixture,options,repo} from './test-support.mjs';
import * as m from './engine.mjs';
const read=f=>JSON.parse(fs.readFileSync(f,'utf8')),write=(f,v)=>fs.writeFileSync(f,JSON.stringify(v)+'\n');
const tx=s=>read(path.join(s.evidence,'transaction.json'));
async function deployed(s){await m.preflight(s,options);const v=await m.preview(s,options);await m.apply(s,{...options,reviewHash:v.reviewHash});}
function live(s,{mutation,native=false}={}){
  const pid=987001,createdAt='2026-11-13T00:00:00.000Z',row={pid,createdAt,kind:'coordinator',command:`node "${path.join(s.install,'coordinator.mjs')}" --registry "${s.registry}"`};
  const lock=path.join(s.registry,'coordinator.lock'),log=path.join(s.registry,`terminal-chat-coordinator-${pid}.ndjson`),context=path.join(s.registry,'native-mcp-context.json'),status=path.join(s.registry,'native-mcp-status.json');
  const token='synthetic-stop-owner';write(lock,{pid,token,startedAt:createdAt});
  fs.writeFileSync(log,JSON.stringify({at:createdAt,pid,event:'start',direction:'start',message:{}})+'\n');
  const ownerToken='00000000-0000-4000-8000-000000000001',ownerFile=path.join(s.registry,'interaction-owners',ownerToken+'.json');fs.mkdirSync(path.dirname(ownerFile),{recursive:true});write(ownerFile,{pid,token:ownerToken,startedAt:Date.parse(createdAt)+1,processCreated:null});
  if(native){write(context,{version:1,directory:s.registry,pid,processCreated:createdAt,bootToken:token,targetHash:'a'.repeat(64),connectionNonce:'owned-connection',ready:true});write(status,{version:1,pid,token,state:'available',code:null,at:createdAt});}
  let exited=false;
  const inventory=()=>{if(exited)return [];if(!fs.existsSync(path.join(s.registry,'stop-request.json')))return [row];
    fs.unlinkSync(lock);fs.unlinkSync(ownerFile);const details={offlineMs:0};fs.appendFileSync(log,JSON.stringify({at:new Date().toISOString(),pid,...details,event:'stop',direction:'stop',message:details})+'\n');
    if(native){write(context,{...read(context),connectionNonce:null,ready:false});write(status,{version:1,pid,token,state:'unavailable',code:'MCP_COORDINATOR_STOPPED',at:new Date().toISOString()});}
    if(mutation==='foreign')write(path.join(s.registry,`terminal-chat-coordinator-${pid+1}.ndjson`),{event:'stop'});
    if(mutation==='prefix')fs.writeFileSync(log,fs.readFileSync(log,'utf8').replace('start','alien'));
    if(mutation==='event')fs.appendFileSync(log,JSON.stringify({at:new Date().toISOString(),pid,event:'arbitrary-user-event',direction:'arbitrary-user-event',message:{}})+'\n');
    if(mutation==='token')write(status,{...read(status),token:'foreign-token'});
    exited=true;return [];
  };return {...options,boundaries:{...options.boundaries,inventory}};
}
for(const phase of ['apply','rollback'])test(`I-1 ${phase} accepts only verified coordinator shutdown appends and terminal metadata`,async t=>{
  const s=fixture(t);if(phase!=='apply')await deployed(s);const o=live(s,{native:phase!=='apply'});
  let result;if(phase==='apply'){await m.preflight(s,o);const v=await m.preview(s,o);result=await m.apply(s,{...o,reviewHash:v.reviewHash});}
  else if(phase==='rollback'){const v=await m.rollback(s,o);result=await m.rollback(s,{...o,apply:true,reviewHash:v.reviewHash});}
  assert.equal(result.ok,true);const stop=tx(s).coordinatorStops.at(-1);assert.equal(stop.owner.pid,987001);assert.equal(stop.owner.createdAt,'2026-11-13T00:00:00.000Z');assert.equal(stop.status,'accepted');
  assert.ok(stop.changes.some(c=>c.file.endsWith('terminal-chat-coordinator-987001.ndjson')&&c.appendBytes>0&&c.before!==c.after));
});
for(const mutation of ['foreign','prefix','event','token'])test(`I-1 rejects shutdown mutation ${mutation}`,async t=>{
  const s=fixture(t),o=live(s,{mutation,native:true});await m.preflight(s,o);const v=await m.preview(s,o);
  await assert.rejects(m.apply(s,{...o,reviewHash:v.reviewHash}),{code:'STALE_REGISTRY'});assert.equal(tx(s).status,'interrupted');
  assert.equal(fs.readFileSync(path.join(s.install,'bridge.mjs'),'utf8'),'old code\r\n');
});
