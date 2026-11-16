// Isolated fixture reproduction of the review's wrong-order rollback at bbb616a.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {fixture,options,repo} from '../../../deploy/test-support.mjs';
test('bbb616a reproduces CT rollback before deploy rollback blocking the deploy gate',async t=>{
 const file=path.join(repo,'deploy','.ct-rework1-baseline.mjs');assert.equal(fs.existsSync(file),false);
 const result=spawnSync('git',['show','bbb616a:deploy/engine.mjs'],{cwd:repo,encoding:'utf8',windowsHide:true});assert.equal(result.status,0);
 fs.writeFileSync(file,result.stdout,{flag:'wx'});t.after(()=>fs.unlinkSync(file));const m=await import(pathToFileURL(file).href);
 const s=fixture(t),record=path.join(s.registry,'managed/terminal-test.json');fs.mkdirSync(path.dirname(record),{recursive:true});fs.writeFileSync(record,JSON.stringify({acpSessionId:'terminal-test',agentId:'agent-test',state:'close-timeout'}));
 const agent=path.join(s.home,'.paseo/agents/project/agent-test.json');fs.mkdirSync(path.dirname(agent),{recursive:true});fs.writeFileSync(agent,JSON.stringify({id:'agent-test',archivedAt:'2026-11-11T03:28:50Z'}));
 const p=await m.resolveCloseTimeout(s,options);await m.resolveCloseTimeout(s,{...options,apply:true,reviewHash:p.reviewHash});
 const d={...s,backup:path.join(s.rehearsalRoot,'deploy-backup'),evidence:path.join(s.rehearsalRoot,'deploy-evidence')};await m.preflight(d,options);const pv=await m.preview(d,options);await m.apply(d,{...options,apply:true,reviewHash:pv.reviewHash});
 const c=await m.rollbackCloseTimeout(s,options);await m.rollbackCloseTimeout(s,{...options,apply:true,reviewHash:c.reviewHash});
 assert.equal(JSON.parse(fs.readFileSync(record)).state,'close-timeout');assert.equal(fs.existsSync(path.join(s.registry,'terminal-chat-runtime.json')),true);
 await assert.rejects(m.rollback(d,options),{code:'ROLLBACK_GATE_BLOCKED'});console.log('REPRO: CT rollback succeeded while deployed; deploy rollback then refused ROLLBACK_GATE_BLOCKED');
});
