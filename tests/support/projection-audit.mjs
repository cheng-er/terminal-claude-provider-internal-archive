import fs from 'node:fs';
import path from 'node:path';
import {mRoot} from './snapshot.mjs';
import {sha256,readJson} from './manifest.mjs';
const catalog=readJson(path.join(mRoot,'tests/cases.json'));
const files=catalog.cases.filter(c=>c.tags.includes('inherited')&&c.suite!=='unit');
const rows=[];
for(const c of files){
 const source=fs.readFileSync(path.join(mRoot,'tests/r3',c.file),'utf8');
 for(const [i,line]of source.split('\n').entries())if(/await (?:wait|fixtureReady|waitProjection)\(/.test(line)){
  let classification='independent event/condition wait',basis='The awaited condition is itself the observation; subsequent assertions remain unchanged.';
  if(/hiddenRestartCompleted/.test(line)){classification='ordered completion gate';basis='takeover-worker.mjs:32-33 requires managed running before completeHiddenRestart; takeover.mjs:199-217 validates binding/registration, awaits restart-release (retired bindings saved), then persists hiddenRestartCompleted/restoredSource.';}
  else if(/row\(\).*state==='done'/.test(line)){classification='ordered takeover completion';basis='takeover-worker.mjs switch effect saves bindings before persisting managed; takeover done follows the awaited effects. Both row done and managed visibility are awaited.';}
  else if(c.file==='m5-3g-r2-session-scenes.mjs'&&/waitProjection/.test(line)){classification='corrected cross-file readiness';basis='Supplement 5: await all three UUID projections and recheck recorded values after one original 70ms poll; 45s timeout and all original assertions retained.';}
  else if(/fixtureReady/.test(line)&&/hotfix|restart-failure/.test(c.file)){classification='corrected fake-log readiness';basis='fake-claude.mjs:25 calls synchronous SessionStart before logging ready; managed running alone does not order that log. Await both conditions and recheck after one unchanged 100ms poll; original timeout/assertions retained.';}
  else if(c.file==='m5-3f-manual-title.mjs'&&line.includes('/restart-terminal')){classification='known product gap retained';basis='B3G-RESTART-STALE-TERMINALS, Supplement 4: do not weaken running/new-run predicate or original title assertion.';}
  else if(c.file==='m5-3f-rv-e2e.mjs'&&line.includes('fake()')){classification='uncertain fixture transition retained for main session';basis='fake() selects the currently managed run and reads its log directly; an earlier RV red observed ENOENT during a run transition. Requires choosing whether to pin the submitted run or follow replacement; no speculative fallback or assertion removal.';}
  else if(/state.*running/.test(line)&&/launch|job/.test(line)){classification='launch file ordered before running';basis='managed-owner.start writes launch spec before creating terminal; running persistence requires identity registration. Original old-run ended assertions test behavior, not a guessed readiness delay.';}
  else if(/state.*running/.test(line)){classification='binding readiness with separate event gates';basis='Binding assertions read the same managed record. Control acknowledgements/submission/notice/takeover/exit waits are separately retained; no global sleep added.';}
  rows.push({file:'tests/r3/'+c.file,line:i+1,caseId:c.id,classification,basis,source:line.trim(),sourceHash:sha256(source)});
 }
}
const out={at:new Date().toISOString(),authorization:'M5-4-S1-T-补充5.md',scope:'All 28 inherited non-unit modules selected by cases.json; every await wait/fixtureReady/waitProjection line inventoried. This is a source review, not a claim to prove all asynchronous interleavings.',files:files.length,rows,uncertain:rows.filter(r=>r.classification.startsWith('uncertain')),assertionAudit:'logs/s1t-fixture-sync-assertions.json',redEvidence:'artifacts/runs/s1t-baseline-adjudicated-native/evidence/m5-3g-r2-session-scenes.json',productProjection:'takeover-worker.mjs:102-106 intentionally persists managed, then bindings; not a product defect'};
fs.writeFileSync(path.join(mRoot,'logs/s1t-projection-wait-inventory.json'),JSON.stringify(out,null,2));
console.log(JSON.stringify({files:out.files,waitLines:rows.length,uncertain:out.uncertain.map(r=>r.file+':'+r.line)}));
