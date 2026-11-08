import fs from 'node:fs';
import path from 'node:path';
import {mRoot,validateSut} from './support/snapshot.mjs';
import {manifest,sha256} from './support/manifest.mjs';
import {compareEffects} from './support/compare-effects.mjs';
import {CORPUS_EXCLUDED_PREFIXES,corpusExcluded,excludedCorpusInventory,corpusSources,hashTestCorpus} from './support/corpus-scope.mjs';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
const [gateName='m5-3i-s2-final.json',repeatName='m5-3i-s2-ui-repeat.json',redName='m5-3i-s2-before-race.json',b3gName='m5-3i-s2-b3g.json']=process.argv.slice(2);
const repeatFile=path.join(mRoot,'logs',repeatName);
const gate=read(path.join(mRoot,'logs',gateName)),repeat=fs.existsSync(repeatFile)?read(repeatFile):{complete:false,records:[],missingEvidence:repeatFile},red=read(path.join(mRoot,'logs',redName)),b3g=read(path.join(mRoot,'logs',b3gName));
const failures=[],pairs=[],strictBranches=[],receipts=[],identityNormalizations=[],fixtureEvidence=[];
const check=(v,msg)=>{if(!v)failures.push(msg);};
const load=r=>({...read(r.manifest),manifestFile:r.manifest});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const catalog=read(path.join(mRoot,'tests/cases.json')),strictContract=catalog.cases.find(c=>c.id==='restart-operation-regressions').strictPendingBranch;
check(strictContract.creates===1&&strictContract.stops===0&&strictContract.requiredEvent==='managed-recovery-restart-pending'&&same(strictContract.labels,['pending-start-failed','pending-start-uncertain']),'strict branch registration changed');
check(gate.complete&&gate.records.length===26,'twenty-six final profiles missing');
for(const p of ['A','B','rules','extras','self','known-fail','restart','native','ui','stop-race','stop-lease','stop-receipt','stop-failure'])for(const profile of [p,'legacy-'+p])check(gate.records.some(r=>r.profile===profile),'profile missing '+profile);
check(repeat.complete&&repeat.records.some(r=>r.profile==='ui'),'second complete ui profile missing');
for(const r of [...gate.records,...repeat.records]){
 const m=load(r);validateSut(m.sut,gate.hash);
 check(r.exit===0&&m.exitCode===0&&m.validation.ok&&m.cleanup.ok,'invalid final profile '+r.profile);
 check(m.counts.tests>0&&m.counts.pass===m.counts.tests&&m.counts.fail===0&&m.counts.skip===0,'counts '+r.profile);
 check(m.beforeHash===gate.hash&&m.afterHash===gate.hash&&m.processCheck.exit===0&&m.requiredMissing.length===0,'integrity/cleanup '+r.profile);
 receipts.push({profile:r.profile,manifest:r.manifest,sha256:sha256(fs.readFileSync(r.manifest)),counts:m.counts,cleanup:m.cleanup.ok});
 if(m.suite!=='unit')check(m.branchEvidence?.ok&&m.transportAnalysis?.ok,'branch/transport analysis '+r.profile);
 if(['restart','legacy-restart'].includes(r.profile))for(const label of strictContract.labels){
  const file=path.join(path.dirname(r.manifest),'m5-3h-'+label+'-sequence.json'),s=read(file),pending=s.events.filter(e=>e.event===strictContract.requiredEvent);
  const pass=s.creates===strictContract.creates&&s.stops===strictContract.stops&&pending.length===1;
  check(pass,'case 13 strict branch '+r.profile+'/'+label);strictBranches.push({profile:r.profile,label,file,sha256:sha256(fs.readFileSync(file)),creates:s.creates,stops:s.stops,pending,pass});
 }
 if(['stop-race','legacy-stop-race'].includes(r.profile)){
  const f=path.join(path.dirname(r.manifest),'m5-3i-stop-race.json'),s=read(f);
  check(s.order==='lease-blocked'&&s.final.state==='archived'&&s.final.nativeArchived===true&&!s.final.recoveryRestart,'race green serialization '+r.profile);
 }
 if(['self','legacy-self'].includes(r.profile)){
  check(m.counts.tests===36,'fixture self count '+r.profile);
  for(const c of catalog.cases.filter(c=>['cleanup-registry-snapshot','m5-3i-fixture-rename','m5-3i-s2-corpus-scope'].includes(c.id)))for(const a of c.assertions)check(m.unitObservations.names.includes(a.name),'fixture assertion not observed '+r.profile+'/'+a.name);
  const root=path.dirname(r.manifest),file=path.join(root,'m5-3i-s1-rename-injection.json'),rows=read(file),success=rows.find(x=>x.case==='eventual publish'),exhausted=rows.find(x=>x.case==='exhaustion'),other=rows.find(x=>x.case==='other error');
  check(success?.attempts===3&&success.publishes===1&&same(success.retries.map(x=>x.retry),[1,2]),'rename success injection '+r.profile);
  check(exhausted?.attempts===21&&exhausted.retries.length===20&&exhausted.delays.length===20&&exhausted.delays.every(ms=>ms===50)&&exhausted.originalErrorRethrown,'rename bound/original error '+r.profile);
  check(other?.attempts===1&&other.originalErrorRethrown,'rename non-EPERM injection '+r.profile);
  const images=fs.readdirSync(root).filter(n=>/^s1t-image-cleanup-fixture-.*\.json$/.test(n)).map(n=>({file:n,data:read(path.join(root,n))}));
  check(images.some(x=>x.data.afterCleanup?.treeHash!==x.data.protectedBefore?.treeHash&&x.data.afterCleanup&&x.data.protectedBefore),'content tamper guard injection '+r.profile);
  check(images.some(x=>x.data.afterCleanup?.treeHash===x.data.protectedBefore?.treeHash&&x.data.afterCleanup&&!same(x.data.afterCleanup,x.data.protectedBefore)),'mtime-only guard injection '+r.profile);
  check(images.some(x=>x.data.captureAttempts?.length===2&&x.data.captureAttempts[0].consistent===false&&x.data.captureAttempts[0].cleanup.ok&&x.data.captureAttempts[1].consistent),'capture concurrency injection '+r.profile);
  check(images.every(x=>x.data.cleanup.ok),'fixture injection cleanup '+r.profile);fixtureEvidence.push({profile:r.profile,rename:file,renameSha256:sha256(fs.readFileSync(file)),captureReceipts:images.map(x=>({file:path.join(root,x.file),sha256:sha256(fs.readFileSync(path.join(root,x.file)))}))});
 }
 if(m.suite==='ui'){
  const image=m.runs.find(x=>x.file==='m5-3f-image-ui.mjs'),file=path.join(path.dirname(r.manifest),'evidence/m5-3f-image-ui.json'),data=read(file),f=data.facts.cleanupFixture;
  check(image?.exitCode===0&&data.checks.length===7&&f.schemaVersion===2,'full image duty '+r.profile);
  check(same(f.beforeCopy,f.afterCopy)&&f.copy.treeHash===f.protectedBefore.treeHash&&f.protectedBefore.treeHash===f.beforeCopy.treeHash&&same(f.afterCleanup,f.protectedBefore),'consistent protected image '+r.profile);
  check(f.inputs.includes('recovery-access')&&f.protectedBefore.files.some(x=>x.path.startsWith('recovery-access/'))&&f.protectedInputWriteAttempts.length===0&&f.originalRegistryWriteAttempts.length===0&&f.captureAttempts.every(a=>a.consistent||a.cleanup?.ok)&&f.cleanup.ok,'image domains/guards/cleanup '+r.profile);
  fixtureEvidence.push({profile:r.profile,image:file,sha256:sha256(fs.readFileSync(file)),captureAttempts:f.captureAttempts.length,sourceHash:f.beforeCopy.treeHash,protectedHash:f.protectedBefore.treeHash,workHash:f.copy.treeHash,afterHash:f.afterCleanup.treeHash});
 }
}
check(new Set(receipts.map(r=>load(r).testHash)).size===1,'final corpus differs');
check(new Set(receipts.map(r=>load(r).fixtureHash)).size===1,'final fixture differs');
for(const old of gate.records.filter(r=>r.profile.startsWith('legacy-'))){
 const newer=gate.records.find(r=>r.profile===old.profile.slice(7));if(!newer)continue;
 const a=load(old),b=load(newer);check(same(a.counts,b.counts),'old/new counts '+b.profile);
 const effects=compareEffects(a,b),out=path.join(mRoot,'logs/m5-3i-s2-effects-'+b.profile+'.json');fs.writeFileSync(out,JSON.stringify(effects,null,2));check(effects.pass,'unexplained side effects '+b.profile+': '+effects.failures.join('; '));
 const oldFake=a.rawSideEffects.observedFake.counts,newFake=b.rawSideEffects.observedFake.counts;
 // OS input chunk boundaries are nondeterministic; semantic PTY input is
 // attributed per terminal, and only the registered takeover branch may vary.
 const submissions=m=>(m.transportAnalysis?.terminals??[]).flatMap(t=>{let ordinal=0;const sessionCase=m.runs.find(r=>r.file==='m5-3g-r2-session-scenes.mjs'&&r.caseId===t.caseId);const events=sessionCase?fs.readFileSync(path.join(path.dirname(m.manifestFile),t.fakeTrace),'utf8').trim().split('\n').map(JSON.parse):[];return t.submits.map((s,i)=>{let text=s.text;const match=text.match(/^\/resume ([a-f0-9-]{36})$/);if(match&&sessionCase){const next=t.submits[i+1],receipt=events.find(e=>e.event==='session-switched'&&e.sessionId===match[1]&&e.at>=s.at&&(!next||e.at<=next.at));check(sessionCase.exitCode===0&&sessionCase.proof?.count>0&&!!receipt,'unconfirmed fixture resume UUID '+m.profile+'/'+t.key);if(receipt){text='/resume <confirmed-switch-'+(++ordinal)+'>';identityNormalizations.push({manifest:m.manifestFile,terminalKey:t.key,raw:s.text,normalized:text,submitAt:s.at,switchReceipt:receipt,fakeTrace:t.fakeTrace,fakeHash:t.fakeHash,reason:'session scene generates a random UUID in each isolated run; exact target is confirmed by this fake terminal session-switched receipt and existing session-scene proof'});}}return {key:t.key,text};});}).sort((a,b)=>a.key.localeCompare(b.key)||a.text.localeCompare(b.text));
 const canonical=s=>s.replace(/[A-Z]:[^\r\n]*?[/\\]attachments[/\\][^\r\n]*?\.png/g,'<attachment.png>');
 const oldSub=submissions(a).map(s=>({...s,text:canonical(s.text)})),newSub=submissions(b).map(s=>({...s,text:canonical(s.text)}));
 const queued=s=>s.text==='F queued before takeover',withoutQueue=s=>s.filter(s=>!queued(s));
 check(same(withoutQueue(oldSub),withoutQueue(newSub)),'unexplained fake submit content '+b.profile);
 const queueDelta=newSub.filter(queued).length-oldSub.filter(queued).length;
 for(const key of ['Enter','submit'])check(newFake[key]-oldFake[key]===queueDelta,'unexplained fake '+key+' '+b.profile);
 check(newFake.exitSubmit===oldFake.exitSubmit,'fake exitSubmit differs '+b.profile);
 pairs.push({profile:b.profile,counts:a.counts,oldRaw:a.rawSideEffects.counts,newRaw:b.rawSideEffects.counts,oldFake,newFake,queueDelta,effects:out,pass:effects.pass});
}
for(const r of [...red.records,...b3g.records]){
 const m=load(r);validateSut(m.sut,m.beforeHash);check(r.exit===1&&m.counts.fail>0&&m.counts.skip===0&&m.cleanup.ok&&m.processCheck.exit===0,'invalid expected red '+r.profile);
 check(m.testHash===load(gate.records[0]).testHash&&m.fixtureHash===load(gate.records[0]).fixtureHash,'red/green corpus or fixture differs');
 check(m.beforeHash===m.afterHash,'red snapshot changed');
}
const before=load(red.records[0]),beforeRace=read(path.join(path.dirname(before.manifestFile),'m5-3i-stop-race.json'));
check(before.beforeHash==='18816c7a1bf44a8c53f4eb29d632addc4a0960c4a686d960f5b73354118af041'&&same(before.counts,{tests:3,pass:2,fail:1,skip:0}),'baseline race red counts/hash');
check(beforeRace.order==='persisted'&&beforeRace.events.find(e=>e.event==='owner-persisted')?.binding.state==='archived'&&beforeRace.final.state==='running'&&beforeRace.final.nativeArchived===false,'baseline stale overwrite not proven');
const b3gManifest=load(b3g.records[0]),b3gTap=fs.readFileSync(path.join(path.dirname(b3gManifest.manifestFile),'s1t-tests.log'),'utf8');
check(b3gManifest.beforeHash==='5b9f923d2a1f973f4180f0913b9d368f926530628551a35b08642371cdb2eb3b'&&b3gTap.includes('B3g expected red: pending restart must be absorbed')&&b3gTap.includes('not ok 14 - absorbed starting restart either becomes ready or reports later failure and uncertainty'),'B3g case 13 expected red missing');
const current=manifest(path.join(mRoot,'stage/terminal-chat')),baseline=manifest(before.sut),differences=current.filesList.filter(f=>baseline.filesList.find(b=>b.path===f.path)?.sha256!==f.sha256);
const reworkStart=read(path.join(mRoot,'logs/m5-3i-r2-start.json'));check(reworkStart.protectedFiles.every(f=>sha256(fs.readFileSync(path.join(mRoot,f.file)))===f.sha256),'rework changed protected original tests');
check(current.treeHash===gate.hash&&current.files===265&&same(current.filesList.map(f=>f.path),baseline.filesList.map(f=>f.path)),'stage/inventory changed');
check(same(differences.map(f=>f.path),['managed-bridge.mjs','managed-owner.mjs','terminal-lease.mjs']),'unexpected product diff');
const eol=read(path.join(mRoot,'logs/m5-3i-r2-line-endings.json'));check(eol.every(f=>f.unchangedLineEndingMismatches.length===0)&&eol.find(f=>f.file==='managed-owner.mjs')?.candidateLF===32,'N2 unchanged line endings differ');
const n1Red=['lease'].map(mode=>read(path.join(mRoot,'logs/m5-3i-s2-n1-red-'+mode+'.json'))),baseLease=read(path.join(mRoot,'logs/m5-3i-s2-base-lease.json'));
for(const g of n1Red)for(const r of g.records){const m=load(r);check(m.beforeHash==='eb64f0e7fa45105d928e03b21b5feefcc7e908dede3bdfbf7816dea9b0635f54'&&m.beforeHash===m.afterHash&&m.exitCode===1&&m.counts.fail===m.counts.tests&&m.counts.skip===0&&m.cleanup.ok&&m.processCheck.exit===0,'N1 expected red '+r.profile);check(m.testHash===load(gate.records[0]).testHash,'N1 red corpus differs');}
const oldOrdinary=read(path.join(path.dirname(n1Red[0].records[0].manifest),'m5-3i-r1-lease-ordinary.json')),oldPending=read(path.join(path.dirname(n1Red[0].records[0].manifest),'m5-3i-r1-lease-pending.json'));
check(oldOrdinary.unhandled.some(e=>e.includes('Terminal write lease busy'))&&oldOrdinary.final.state==='running','N1 ordinary unhandled rejection missing');
check(!oldPending.events.some(e=>e.name==='stop-called')&&oldPending.final.state==='close-timeout','N1 pending stop failure missing');
for(const r of baseLease.records){const m=load(r);check(m.beforeHash===baseline.treeHash&&m.exitCode===0&&m.counts.tests===2&&m.counts.pass===2&&m.counts.skip===0&&m.cleanup.ok&&m.testHash===load(gate.records[0]).testHash,'18816c7a availability regression');}
const reworkEvidence=[];
for(const r of gate.records.filter(r=>['stop-lease','legacy-stop-lease'].includes(r.profile)))for(const mode of ['ordinary','pending']){
 const file=path.join(path.dirname(r.manifest),'m5-3i-r1-lease-'+mode+'.json'),s=read(file),stop=s.events.find(e=>e.name==='stop-called'),release=s.events.find(e=>e.name==='lease-released');
 check(s.unhandled.length===0&&s.final.state==='archived'&&s.final.nativeArchived&&s.pendingTasks===0&&stop.at<release.at,'N1 bounded/converged '+r.profile+'/'+mode);
 check(mode==='ordinary'?stop.synchronous&&s.events.some(e=>e.name==='managed-stop-retry'&&e.retryMs===1000):s.events.some(e=>e.name==='managed-stop-receipt-deferred')&&s.events.some(e=>e.name==='ready-at-stop'&&e.error?.includes('interrupted by stop'))&&s.final.recoveryRestart?.status==='failed','N1 retry/fence '+r.profile+'/'+mode);
 reworkEvidence.push({profile:r.profile,mode,file,sha256:sha256(fs.readFileSync(file)),stopAt:stop.at,releaseAt:release.at});
}
for(const r of gate.records.filter(r=>['stop-receipt','legacy-stop-receipt'].includes(r.profile))){const root=path.dirname(r.manifest),merge=read(path.join(root,'m5-3i-r1-receipt-merge.json')),retry=read(path.join(root,'m5-3i-r1-persist-retries.json'));check(merge.final.recoveryRestart?.status==='failed'&&!merge.final.recoveryStart,'N1 owner failure receipt lost '+r.profile);check(retry.stops===1&&retry.writes===3&&retry.events.filter(e=>e.name==='managed-stop-retry'&&e.retryMs===1000).length===2,'N1 persistence interval/repeat-stop '+r.profile);}

check(fs.readFileSync(path.join(mRoot,'stage/terminal-chat/managed-bridge.mjs'),'utf8').includes(reworkStart.bridgeGate),'accepted bridge fence changed');
const r2Evidence=[],r2Controls={};
for(const [label,hash,counts]of [
 ['red-failure',reworkStart.code.treeHash,{tests:5,pass:0,fail:5,skip:0}],
 ['red-receipt',reworkStart.code.treeHash,{tests:4,pass:3,fail:1,skip:0}],
 ['base-failure',baseline.treeHash,{tests:5,pass:2,fail:3,skip:0}],
 ['base-receipt',baseline.treeHash,{tests:4,pass:2,fail:2,skip:0}]
]){const g=read(path.join(mRoot,'logs/m5-3i-s2-'+label+'.json'));r2Controls[label]=g;for(const r of g.records){const m=load(r);check(m.beforeHash===hash&&m.afterHash===hash&&same(m.counts,counts)&&m.cleanup.ok&&m.processCheck.exit===0&&m.testHash===load(gate.records[0]).testHash,'R2 control '+label);}}
const r2RedRoot=path.dirname(r2Controls['red-failure'].records[0].manifest),r2RedTrace=Object.fromEntries(['persistent-stop','closed-client','current-client','retry-limit','drain'].map(mode=>[mode,read(path.join(r2RedRoot,'m5-3i-r2-'+mode+'.json'))]));
check(r2RedTrace['persistent-stop'].calls>1&&!r2RedTrace['persistent-stop'].visible.notice&&!r2RedTrace['persistent-stop'].drained&&r2RedTrace['persistent-stop'].pending>0,'R2 persistent stop expected-red cause');
check(r2RedTrace['closed-client'].calls>1&&!r2RedTrace['closed-client'].visible.notice&&!r2RedTrace['closed-client'].drained,'R2 closed client expected-red cause');
check(r2RedTrace['current-client'].used.length>1&&r2RedTrace['current-client'].used.every(x=>x==='scheduled'),'R2 stale client expected-red cause');
check(r2RedTrace['retry-limit'].writes>4&&!r2RedTrace['retry-limit'].journal&&!r2RedTrace.drain.drained,'R2 unbounded persistence/drain expected-red cause');
const r2ReceiptBranches=[];
for(const [label,expected]of [['base-receipt',['pass','fail','fail','pass']],['red-receipt',['pass','pass','pass','fail']]]){
 const file=path.join(path.dirname(r2Controls[label].records[0].manifest),'s1t-tests.log'),tap=fs.readFileSync(file,'utf8'),actual=[...tap.matchAll(/^(not )?ok [1-4] - /gm)].map(m=>m[1]?'fail':'pass');
 check(same(actual,expected),'R2 receipt per-case expectation '+label);r2ReceiptBranches.push({label,file,expected,actual,sha256:sha256(fs.readFileSync(file))});
}
for(const r of gate.records.filter(r=>['stop-failure','legacy-stop-failure'].includes(r.profile))){
 const root=path.dirname(r.manifest),traces=Object.fromEntries(['persistent-stop','closed-client','current-client','retry-limit','drain'].map(mode=>[mode,read(path.join(root,'m5-3i-r2-'+mode+'.json'))]));
 for(const mode of ['persistent-stop','closed-client']){const t=traces[mode];check(t.calls===1&&t.visible.state==='close-timeout'&&!!t.visible.notice?.text&&t.drained&&t.pending===0&&t.unhandled.length===0&&t.events.some(e=>e.name==='managed-stop-error'&&e.error===t.visible.error),'R2 stop failure/log '+r.profile+'/'+mode);}
 check(same(traces['current-client'].used,['scheduled','current'])&&traces['current-client'].visible.state==='archived','R2 fresh client '+r.profile);
 const capped=traces['retry-limit'];check(capped.calls===1&&capped.writes===4&&capped.pending===0&&capped.journal?.stopped===true&&capped.visible.state==='archived'&&!!capped.visible.notice?.text&&capped.events.filter(e=>e.name==='managed-stop-retry').length===3,'R2 finite post-stop retry '+r.profile);
 const d=traces.drain;check(d.drained&&d.drainMs<17000&&d.journal?.stopped&&d.replay?.binding.state==='archived'&&d.replay.journalRemoved&&d.unhandled.length===0,'R2 bounded drain/replay '+r.profile);
 r2Evidence.push({profile:r.profile,traces:Object.fromEntries(Object.keys(traces).map(mode=>{const f=path.join(root,'m5-3i-r2-'+mode+'.json');return [mode,{file:f,sha256:sha256(fs.readFileSync(f)),...traces[mode]}];}))});
}


const scopeFreeze=read(path.join(mRoot,'logs/s1t-test-freeze-m5-3i-s2-final.json')),scopeStart=read(path.join(mRoot,'logs/m5-3i-s2-start.json'));
check(scopeFreeze.testHash===load(gate.records[0]).testHash,'S2 freeze/run testHash differs');
const currentSources=corpusSources(mRoot),currentCorpusHash=hashTestCorpus({files:currentSources,core:scopeFreeze.core.map(f=>({file:f.file,sha256:sha256(fs.readFileSync(path.join(mRoot,'tests/support',f.file)))})),catalog:sha256(fs.readFileSync(path.join(mRoot,'tests/cases.json'))),legacy:sha256(fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs')))});
check(currentCorpusHash===scopeFreeze.testHash,'S2 source/core/catalog drift after freeze, including newly added non-excluded files');
check(same([...CORPUS_EXCLUDED_PREFIXES],['tests/r3/s1l-','tests/r3/s1o-','tests/fixtures/s1l/','tests/fixtures/s1o/']),'S2 exclusion list broadened');
check(scopeStart.hash===current.treeHash&&scopeStart.protectedFiles.every(f=>sha256(fs.readFileSync(path.join(mRoot,f.file)))===f.sha256),'S2 product or protected existing tests changed');
const corpusScope={excludedPrefixes:[...CORPUS_EXCLUDED_PREFIXES],freeze:scopeFreeze.corpusScope,current:excludedCorpusInventory(mRoot),currentCorpusHash,currentSourceCount:currentSources.length,runs:[],guards:[]};
for(const r of [...gate.records,...repeat.records,...red.records,...b3g.records,...n1Red.flatMap(g=>g.records),...baseLease.records,...Object.values(r2Controls).flatMap(g=>g.records)]){
 const m=load(r),scope=m.corpusScope,a=read(path.join(path.dirname(r.manifest),'adaptation.json'));
 check(m.testHash===scopeFreeze.testHash,'S2 included run testHash '+r.profile);
 check(scope&&same(scope.excludedPrefixes,[...CORPUS_EXCLUDED_PREFIXES])&&scope.excludedFiles.length===scope.excludedFileCount&&new Set(scope.excludedFiles).size===scope.excludedFileCount&&Object.values(scope.countsByPrefix).reduce((n,v)=>n+v,0)===scope.excludedFileCount&&scope.excludedFiles.every(f=>corpusExcluded(f)),'S2 exclusion receipt '+r.profile);
 check(a.transforms.every(t=>!corpusExcluded(t.source))&&same(a.corpusScope,scope),'S2 runner enumerated excluded source '+r.profile);
 corpusScope.runs.push({profile:r.profile,manifest:r.manifest,...scope});
 if(['self','legacy-self'].includes(r.profile)){
  const file=path.join(path.dirname(r.manifest),'m5-3i-s2-corpus-guard.json'),g=read(file);
  check(g.before===g.excludedOnly&&g.after!==g.before&&g.excludedStable&&g.outsideAdditionDetected&&g.sources.some(f=>f.source==='tests/r3/m5-3i-outside-prefix.mjs')&&g.sources.length===2&&g.inventory.excludedFileCount===4&&Object.values(g.inventory.countsByPrefix).every(n=>n===1)&&g.cleanup,'S2 outside-prefix drift guard '+r.profile);
  corpusScope.guards.push({profile:r.profile,file,sha256:sha256(fs.readFileSync(file)),...g});
 }
}
const scopeRed=read(path.join(mRoot,'logs/m5-3i-s2-guard-red.json')),scopeRedManifest=load(scopeRed.records[0]),scopeRedTap=fs.readFileSync(path.join(path.dirname(scopeRed.records[0].manifest),'s1t-tests.log'),'utf8');
check(scopeRed.records[0].exit===1&&same(scopeRedManifest.counts,{tests:36,pass:35,fail:1,skip:0})&&scopeRedManifest.cleanup.ok&&scopeRedTap.includes('only the four authorized prefixes may be omitted'),'S2 guard expected-red cause');
corpusScope.expectedRed={manifest:scopeRed.records[0].manifest,testHash:scopeRedManifest.testHash,counts:scopeRedManifest.counts,reason:'before exclusion implementation; intentionally different harness, separate from same-corpus product controls'};

fs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-code-sha256.json'),JSON.stringify({...current,baselineHash:baseline.treeHash,startHash:reworkStart.code.treeHash,differences,fromStartDifferences:current.filesList.filter(f=>reworkStart.code.filesList.find(b=>b.path===f.path)?.sha256!==f.sha256)},null,2));
const out=path.join(mRoot,'logs/m5-3i-final-convergence.json'),result={at:new Date().toISOString(),hash:gate.hash,testHash:load(gate.records[0]).testHash,fixtureHash:load(gate.records[0]).fixtureHash,gate,repeat,red,b3g,n1Red,baseLease,reworkEvidence,r2Controls,r2RedTrace,r2ReceiptBranches,r2Evidence,corpusScope,receipts,pairs,strictBranches,identityNormalizations,fixtureEvidence,failures,passed:failures.length===0,algorithmHashes:Object.fromEntries(['m5-3i-proof.mjs','m5-3i-gates.mjs','support/compare-effects.mjs','support/run.mjs','support/corpus-scope.mjs','support/freeze-tests.mjs'].map(f=>[f,sha256(fs.readFileSync(path.join(mRoot,'tests',f)))]))};
fs.writeFileSync(out,JSON.stringify(result,null,2));console.log(JSON.stringify({out,passed:result.passed,failures}));process.exitCode=result.passed?0:1;
