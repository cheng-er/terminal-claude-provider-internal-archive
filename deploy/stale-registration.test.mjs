import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {fixture,options,repo} from './test-support.mjs';
import {sha} from './platform.mjs';

const moduleFile = pathToFileURL(path.join(repo, 'deploy/engine.mjs')).href;

// Shape of a real registration left by a Claude that ran inside a managed
// terminal and never delivered SessionEnd (seen on 2026-11-15 real preflight).
function orphan(s, terminalId, managedSessionId, extra = {}) {
  fs.writeFileSync(path.join(s.registry, terminalId + '.json'), JSON.stringify({
    v: 1, managedAgentId: 'agent-' + terminalId, managedSessionId, acpSessionId: managedSessionId,
    terminalId, workspaceId: 'wks_test', sessionId: 'sess-' + terminalId, event: 'SessionStart', ended: false, endReason: null, ...extra,
  }));
}
function managed(s, acpSessionId, state) {
  fs.mkdirSync(path.join(s.registry, 'managed'), {recursive: true});
  fs.writeFileSync(path.join(s.registry, 'managed', acpSessionId + '.json'), JSON.stringify({agentId: 'agent-x', acpSessionId, state, terminalId: 'other'}));
}

test('orphan registration of a stopped managed session is reported stale, not active', async t => {
  const m = await import(moduleFile);
  const s = fixture(t);
  managed(s, 'terminal-aaaa', 'stopped');
  orphan(s, 'term-1', 'terminal-aaaa');
  const r = await m.preflight(s, options);
  assert.deepEqual(r.active, []);
  assert.equal(r.ok, true, JSON.stringify(r.blockers));
  assert.deepEqual(r.staleManagedRegistrations, [{terminalId: 'term-1', managedSessionId: 'terminal-aaaa', managedState: 'stopped'}]);
});

test('registration stays active when its managed session is not final or missing', async t => {
  const m = await import(moduleFile);
  for (const [label, setup] of [
    ['running', s => { managed(s, 'terminal-bbbb', 'running'); orphan(s, 'term-2', 'terminal-bbbb'); }],
    ['close-timeout', s => { managed(s, 'terminal-cccc', 'close-timeout'); orphan(s, 'term-3', 'terminal-cccc'); }],
    ['missing managed record', s => { orphan(s, 'term-4', 'terminal-dddd'); }],
    ['no managedSessionId', s => { fs.writeFileSync(path.join(s.registry, 'term-5.json'), JSON.stringify({v: 1, terminalId: 'term-5', ended: false})); }],
    ['acpSessionId differs', s => { managed(s, 'terminal-eeee', 'stopped'); orphan(s, 'term-6', 'terminal-eeee', {acpSessionId: 'terminal-ffff'}); }],
  ]) {
    await t.test(label, async t2 => {
      const s = fixture(t2);
      setup(s);
      const r = await m.preflight(s, options);
      assert.equal(r.ok, false, label);
      assert.ok(r.blockers.some(b => b.startsWith('ACTIVE_CONVERSATIONS') || b.startsWith('ROLLBACK_GATE_BLOCKED')), label + ' ' + JSON.stringify(r.blockers));
      assert.equal(r.staleManagedRegistrations.length, 0, label);
    });
  }
});

test('a traditional binding keeps the registration active even if a managed record is final', async t => {
  const m = await import(moduleFile);
  const s = fixture(t);
  managed(s, 'terminal-gggg', 'stopped');
  orphan(s, 'term-7', 'terminal-gggg');
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), JSON.stringify({v: 1, bindings: {'term-7': {agentId: 'a', runId: 'r', archived: false}}}));
  const r = await m.preflight(s, options);
  assert.equal(r.ok, false);
  assert.ok(r.active.some(a => a.terminalId === 'term-7'));
});

test('active start admits an archived r5 hook registration without acpSessionId only with exact identity',async t=>{
  const {preflight}=await import(moduleFile);
  const s=fixture(t), session='terminal-r5-test', terminalId='term-r5', agentId='agent-r5',runId='run-r5';
  const file=path.join(s.evidence,'active-baseline.json');
  const reg={managedAgentId:agentId,acpSessionId:undefined,runId};
  managed(s,session,'archived');
  const state=path.join(s.registry,'managed',session+'.json');
  fs.writeFileSync(state,JSON.stringify({v:1,acpSessionId:session,state:'archived',terminalId,agentId,runId}));
  orphan(s,terminalId,session,reg);
  assert.equal((await preflight(s,options)).ok,false);
  fs.writeFileSync(file,JSON.stringify({version:1,start:'active',fingerprint:sha(JSON.stringify(s))}));
  assert.equal((await preflight(s,options)).ok,true);
  for(const difference of [{runId:'different'},{managedAgentId:'different'},{acpSessionId:'different'}]){
    orphan(s,terminalId,session,{...reg,...difference});
    assert.equal((await preflight(s,options)).ok,false);
  }
});
