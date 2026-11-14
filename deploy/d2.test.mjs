import './test-support.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fixture,options} from './test-support.mjs';
import * as m from './engine.mjs';

test('N-1 online settings permit unrelated edits but reject owned hook changes',async t=>{
  const s=fixture(t);await m.preflight(s,options);const v=await m.preview(s,options);
  await m.apply(s,{...options,reviewHash:v.reviewHash});
  const expected=JSON.parse(fs.readFileSync(s.settings)),current=structuredClone(expected);
  current.theme='other';current.hooks.SessionStart.push({hooks:[{type:'command',command:'echo unrelated'}]});
  fs.writeFileSync(s.settings,JSON.stringify(current));
  // Reaching the process check proves the real online verify accepted settings.
  await assert.rejects(m.verify(s,{...options,online:true}),{code:'NEW_COORDINATOR_REQUIRED'});
  await assert.rejects(m.verify(s,options),{code:'VERIFY_FILE_CHANGED'});
  assert.equal(m.ownedSettingsMatches(expected,current),true);
  for(const mutate of [
    c=>c.hooks.SessionStart[0].hooks[0].command+=' changed',
    c=>c.hooks.UserPromptSubmit[0].hooks[0].timeout++,
    c=>c.hooks.SessionEnd[0].matcher='other',
    c=>c.hooks.SessionEnd.splice(0,1),
    c=>c.hooks.SessionStart[0].hooks.push(structuredClone(c.hooks.SessionStart[0].hooks[0]))
  ]){const c=structuredClone(current);mutate(c);assert.equal(m.ownedSettingsMatches(expected,c),false);fs.writeFileSync(s.settings,JSON.stringify(c));await assert.rejects(m.verify(s,{...options,online:true}),{code:'VERIFY_OWNED_SETTINGS_CHANGED'});}
});

test('N-2 stop timeout preserves product owner and code with recovery guidance',async t=>{
  assert.equal(typeof m.stopCoordinator,'function');
  const s=fixture(t),lockFile=path.join(s.registry,'coordinator.lock');
  const old={pid:987654,createdAt:'2026-11-13T00:00:00.000Z',kind:'coordinator',command:'synthetic-owned-coordinator'};
  const raw=JSON.stringify({pid:old.pid,token:'synthetic-stop-token',startedAt:old.createdAt});fs.writeFileSync(lockFile,raw);
  let now=0,sleeps=0;const o={...options,boundaries:{...options.boundaries,inventory:()=>[old],now:()=>now,sleep:async ms=>{now+=ms;sleeps++;}}};
  await m.preflight(s,o);const v=await m.preview(s,o),before=fs.readFileSync(path.join(s.install,'bridge.mjs'));
  await assert.rejects(m.apply(s,{...o,reviewHash:v.reviewHash}),e=>e.code==='COORDINATOR_STOP_TIMEOUT'&&/rollback/.test(e.next));
  assert.equal(now,120000);assert.equal(sleeps,240);assert.equal(fs.readFileSync(lockFile,'utf8'),raw);assert.deepEqual(fs.readFileSync(path.join(s.install,'bridge.mjs')),before);
  const journal=JSON.parse(fs.readFileSync(path.join(s.evidence,'transaction.json')));assert.equal(journal.status,'interrupted');assert.equal(journal.errorCode,'COORDINATOR_STOP_TIMEOUT');assert.deepEqual(journal.ops.map(o=>o.label),['suspend-hooks','stop-request']);
});

test('N-3 documentation declares preflight lock recovery writes',()=>{
  const readme=fs.readFileSync(new URL('./README.md',import.meta.url),'utf8');
  assert.match(readme,/preflight 可能清理本工具残留锁/);
});

test('N-4 unavailable self identity blocks apply and rollback before target writes',async t=>{
  for(const phase of ['apply','rollback'])await t.test(phase,async tt=>{
    const s=fixture(tt);await m.preflight(s,options);const v=await m.preview(s,options);
    if(phase==='rollback')await m.apply(s,{...options,reviewHash:v.reviewHash});
    const reviewed=phase==='apply'?v:await m.rollback(s,options);
    const before={install:m.tree(s.install),registry:m.tree(s.registry),settings:fs.readFileSync(s.settings),config:fs.readFileSync(s.config)};
    for(const query of [()=>{throw Object.assign(Error('CIM unavailable'),{code:'WINDOWS_BOUNDARY_FAILED'});},()=>null,()=>({pid:process.pid})]){
      await assert.rejects(m[phase](s,{...options,apply:true,reviewHash:reviewed.reviewHash,boundaries:{...options.boundaries,processIdentity:query}}),{code:'TOOL_PROCESS_IDENTITY_UNAVAILABLE'});
      assert.deepEqual(m.tree(s.install),before.install);assert.deepEqual(m.tree(s.registry),before.registry);assert.deepEqual(fs.readFileSync(s.settings),before.settings);assert.deepEqual(fs.readFileSync(s.config),before.config);
      if(phase==='apply')assert.equal(fs.existsSync(s.backup),false);
    }
  });
});
