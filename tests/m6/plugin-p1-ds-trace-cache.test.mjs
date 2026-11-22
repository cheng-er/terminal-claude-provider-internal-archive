import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {ownRoot} from '../../deploy/test-support.mjs';
import * as registration from '../../stage/terminal-chat/registration.mjs';

function evidenceDirectory(t){
  const directory=path.join(ownRoot(t),'registry');
  fs.mkdirSync(directory,{recursive:true});
  fs.writeFileSync(path.join(directory,'bindings.json.corrupt-'+randomUUID()),'{"v":1,"bindings":{"unrelated":true}');
  return directory;
}

const identity=n=>({agentId:'cache-agent-'+n,acpSessionId:'terminal-cache-session-'+n});
const traced=n=>['notifications/cache-agent-'+n+'.json'];
const lookup=(directory,n,files)=>registration.hasRebuildTrace(directory,files,identity(n),()=>{});

test('DS trace cache keeps its original hit behaviour',async t=>{
  const directory=evidenceDirectory(t);
  assert.equal(await lookup(directory,'hit',traced('hit')),true);
  assert.equal(await lookup(directory,'hit',[]),true);
  assert.equal(await lookup(directory,'miss',[]),false);
  assert.equal(await lookup(directory,'miss',traced('miss')),false);
});

test('DS resetRebuildTraceCache drops cached results',async t=>{
  const directory=evidenceDirectory(t);
  assert.equal(typeof registration.resetRebuildTraceCache,'function');
  assert.equal(await lookup(directory,'reset',traced('reset')),true);
  registration.resetRebuildTraceCache();
  assert.equal(await lookup(directory,'reset',[]),false);
});

test('DS trace cache is bounded to 256 entries and evicts first in, first out',async t=>{
  const directory=evidenceDirectory(t);
  assert.equal(typeof registration.resetRebuildTraceCache,'function');
  registration.resetRebuildTraceCache();
  assert.equal(await lookup(directory,'oldest',traced('oldest')),true);
  assert.equal(await lookup(directory,'second',traced('second')),true);
  for(let n=0;n<254;n++)assert.equal(await lookup(directory,'fill-'+n,traced('fill-'+n)),true);
  assert.equal(await lookup(directory,'oldest',[]),true);
  assert.equal(await lookup(directory,'newest',traced('newest')),true);
  assert.equal(await lookup(directory,'second',[]),true);
  assert.equal(await lookup(directory,'oldest',[]),false);
  registration.resetRebuildTraceCache();
});
