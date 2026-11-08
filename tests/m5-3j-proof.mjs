import fs from 'node:fs';
import path from 'node:path';
import {mRoot,validateSut} from './support/snapshot.mjs';
import {manifest,sha256} from './support/manifest.mjs';
import {inputUnitProof} from './m5-3j-input-proof.mjs';
import {compareEffects} from './support/compare-effects.mjs';
import {corpusSources,hashTestCorpus,CORPUS_EXCLUDED_PREFIXES} from './support/corpus-scope.mjs';
const read=p=>JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));
const [gateLabel='final4',repeatLabel='repeat',freezeLabel='final3',redLabel='final-red']=process.argv.slice(2);
try{
const gate=read(path.join(mRoot,'logs/m5-3j-'+gateLabel+'.json')),repeat=read(path.join(mRoot,'logs/m5-3j-'+repeatLabel+'.json'));
const freeze=read(path.join(mRoot,'logs/m5-3j-test-freeze-'+freezeLabel+'.json'));
const redFile=path.join(mRoot,'artifacts/runs/m5-3j-'+redLabel+'/manifest.json'),red=read(redFile);
const failures=[],pairs=[],identityNormalizations=[];
const check=(v,m)=>{if(!v)failures.push(m);},same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const negative=read(path.join(mRoot,'logs/m5-3j-s1-input-proof-negative.json'));
check(negative.passed&&negative.checks.length===11&&negative.checks.every(c=>c.expected===c.actual),'input proof negative controls');
const load=r=>({...read(r.manifest),manifestFile:r.manifest});
const streamRecords=m=>m.transportAnalysis.terminals.map(t=>{const file=path.join(path.dirname(m.manifestFile),t.fakeTrace),events=fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse),chunks=events.filter(e=>e.event==='input'),raw=chunks.map(e=>e.data).join('');let canonical=raw.replace(/[A-Z]:[^\r\n]*?[/\\]attachments[/\\][^\r\n]*?\.png/g,'<attachment.png>');const normalized=identityNormalizations.filter(n=>n.manifest===m.manifestFile&&n.terminalKey===t.key);for(const n of normalized)canonical=canonical.replace(n.raw,n.normalized);const queueFrame='\x1b[200~F queued before takeover\x1b[201~\r',queuedCount=canonical.split(queueFrame).length-1;canonical=canonical.replaceAll(queueFrame,'');return {key:t.key,trace:t.fakeTrace,sourceHash:sha256(fs.readFileSync(file)),chunks:chunks.length,rawBytes:Buffer.byteLength(raw),rawHash:sha256(raw),normalizedHash:sha256(canonical),queuedCount,normalizations:normalized};}).sort((a,b)=>a.key.localeCompare(b.key));
const required=['A','B','rules','extras','self','known-fail','restart','stop-race','stop-lease','stop-receipt','stop-failure','m5-3j','native','ui'];
check(gate.complete&&gate.records.length===28,'full 28-profile matrix missing');
for(const p of required)for(const profile of [p,'legacy-'+p])check(gate.records.some(r=>r.profile===profile),'profile missing '+profile);
check(repeat.complete&&repeat.records.length===1&&repeat.records[0].profile==='ui','second full UI missing');
for(const r of [...gate.records,...repeat.records]){
 const m=load(r);validateSut(m.sut,gate.hash);
 check(r.exit===0&&m.exitCode===0&&m.validation.ok&&m.cleanup.ok&&m.processCheck.exit===0,'failed gate '+r.profile);
 check(m.counts.tests>0&&m.counts.tests===m.counts.pass&&m.counts.fail===0&&m.counts.skip===0,'invalid counts '+r.profile);
 check(m.testHash===freeze.testHash&&m.beforeHash===gate.hash&&m.afterHash===gate.hash&&m.requiredMissing.length===0,'integrity '+r.profile);
 check(same(m.corpusScope.excludedPrefixes,CORPUS_EXCLUDED_PREFIXES),'exclusion policy '+r.profile);
 if(m.suite!=='unit'){check(m.branchEvidence?.ok&&m.transportAnalysis?.ok,'branch/transport '+r.profile);const input=inputUnitProof(m),file=path.join(mRoot,'logs/'+path.basename(path.dirname(r.manifest))+'-input-units.json');fs.writeFileSync(file,JSON.stringify(input,null,2));check(input.passed&&input.units.length>0,'input units '+r.profile+': '+input.failures.join('; '));}
}
for(const old of gate.records.filter(r=>r.profile.startsWith('legacy-'))){
 const newer=gate.records.find(r=>r.profile===old.profile.slice(7)),a=load(old),b=load(newer);
 check(same(a.counts,b.counts),'old/new counts '+b.profile);check(a.fixtureHash===b.fixtureHash,'fixture '+b.profile);
 const effects=compareEffects(a,b),file=path.join(mRoot,'logs/m5-3j-effects-'+b.profile+'.json');fs.writeFileSync(file,JSON.stringify(effects,null,2));
 check(effects.pass,'unexplained SDK effects '+b.profile+': '+effects.failures.join('; '));
 const submissions=m=>(m.transportAnalysis?.terminals??[]).flatMap(t=>{
  let ordinal=0;const scene=m.runs.find(r=>r.file==='m5-3g-r2-session-scenes.mjs'&&r.caseId===t.caseId);
  const events=scene?fs.readFileSync(path.join(path.dirname(m.manifestFile),t.fakeTrace),'utf8').trim().split('\n').map(JSON.parse):[];
  return t.submits.map((s,i)=>{let text=s.text;const match=text.match(/^\/resume ([a-f0-9-]{36})$/);
   if(match&&scene){const next=t.submits[i+1],receipt=events.find(e=>e.event==='session-switched'&&e.sessionId===match[1]&&e.at>=s.at&&(!next||e.at<=next.at));check(scene.exitCode===0&&scene.proof?.count>0&&receipt,'unconfirmed resume '+m.profile+'/'+t.key);if(receipt){text='/resume <confirmed-switch-'+(++ordinal)+'>';identityNormalizations.push({manifest:m.manifestFile,terminalKey:t.key,raw:s.text,normalized:text,receipt,fakeTrace:t.fakeTrace,fakeHash:t.fakeHash});}}
   text=text.replace(/[A-Z]:[^\r\n]*?[/\\]attachments[/\\][^\r\n]*?\.png/g,'<attachment.png>');return {key:t.key,text};});
 }).sort((a,b)=>a.key.localeCompare(b.key)||a.text.localeCompare(b.text));
 const x=submissions(a),y=submissions(b),queued=s=>s.text==='F queued before takeover';
 check(same(x.filter(s=>!queued(s)),y.filter(s=>!queued(s))),'fake submit contents '+b.profile);
 const delta=y.filter(queued).length-x.filter(queued).length,af=a.rawSideEffects.observedFake.counts,bf=b.rawSideEffects.observedFake.counts;
 for(const key of ['Enter','submit'])check(bf[key]-af[key]===delta,'unexplained fake '+key+' '+b.profile);
 check(bf.exitSubmit===af.exitSubmit,'fake exitSubmit '+b.profile);
 if(a.suite!=='unit'){
 const oldStreams=streamRecords(a),newStreams=streamRecords(b),streamPassed=same(oldStreams.map(s=>({key:s.key,hash:s.normalizedHash})),newStreams.map(s=>({key:s.key,hash:s.normalizedHash})))&&newStreams.reduce((n,s)=>n+s.queuedCount,0)-oldStreams.reduce((n,s)=>n+s.queuedCount,0)===delta;
 const streamFile=path.join(mRoot,'logs/m5-3j-pty-streams-'+b.profile+'.json');fs.writeFileSync(streamFile,JSON.stringify({old:a.manifestFile,new:b.manifestFile,oldStreams,newStreams,queueDelta:delta,passed:streamPassed},null,2));check(streamPassed,'raw PTY byte streams '+b.profile);
 const au=inputUnitProof(a),bu=inputUnitProof(b),ordered=u=>u.units.filter(x=>!x.queuedTakeover).map(x=>({key:x.terminalKey,body:x.canonicalBodyHash,Enter:x.EnterCount})).sort((x,y)=>x.key.localeCompare(y.key));
 check(same(ordered(au),ordered(bu)),'per-unit ordered inputs '+b.profile);
 check(bu.units.filter(u=>u.queuedTakeover).length-au.units.filter(u=>u.queuedTakeover).length===delta,'per-unit queued branch '+b.profile);
}
 pairs.push({profile:b.profile,old:a.manifestFile,new:b.manifestFile,counts:a.counts,oldRaw:a.rawSideEffects.counts,newRaw:b.rawSideEffects.counts,oldFake:af,newFake:bf,queueDelta:delta,effects:file,pass:effects.pass});
}
const uiFirst=load(gate.records.find(r=>r.profile==='ui')),uiSecond=load(repeat.records[0]),uiRepeatEffects=compareEffects(uiFirst,uiSecond),uiRepeatEffectFile=path.join(mRoot,'logs/m5-3j-effects-ui-repeat.json');
fs.writeFileSync(uiRepeatEffectFile,JSON.stringify(uiRepeatEffects,null,2));check(same(uiFirst.counts,uiSecond.counts),'UI repeat counts');check(uiRepeatEffects.pass,'UI repeat SDK effects: '+uiRepeatEffects.failures.join('; '));
const uiUnits=m=>read(path.join(mRoot,'logs/'+path.basename(path.dirname(m.manifestFile))+'-input-units.json')).units,uiQueueDelta=uiUnits(uiSecond).filter(u=>u.queuedTakeover).length-uiUnits(uiFirst).filter(u=>u.queuedTakeover).length;
const uiOrdered=m=>uiUnits(m).filter(u=>!u.queuedTakeover).map(u=>({key:u.terminalKey,body:u.canonicalBodyHash,Enter:u.EnterCount})).sort((a,b)=>a.key.localeCompare(b.key));check(same(uiOrdered(uiFirst),uiOrdered(uiSecond)),'UI repeat per-unit inputs');
const uiOldStreams=streamRecords(uiFirst),uiNewStreams=streamRecords(uiSecond),uiStreamPass=same(uiOldStreams.map(s=>({key:s.key,hash:s.normalizedHash})),uiNewStreams.map(s=>({key:s.key,hash:s.normalizedHash})))&&uiNewStreams.reduce((n,s)=>n+s.queuedCount,0)-uiOldStreams.reduce((n,s)=>n+s.queuedCount,0)===uiQueueDelta;
fs.writeFileSync(path.join(mRoot,'logs/m5-3j-pty-streams-ui-repeat.json'),JSON.stringify({old:uiFirst.manifestFile,new:uiSecond.manifestFile,oldStreams:uiOldStreams,newStreams:uiNewStreams,queueDelta:uiQueueDelta,passed:uiStreamPass},null,2));check(uiStreamPass,'UI repeat raw PTY streams');
const uiRepeatComparison={effects:uiRepeatEffectFile,pass:uiRepeatEffects.pass&&uiStreamPass,queueDelta:uiQueueDelta};
check(red.beforeHash==='fcdc8994a2850abf603425726ae5301669a0942926ae199cfb22d06b399daaa7'&&red.afterHash===red.beforeHash,'red baseline hash');
check(red.exitCode===1&&red.counts.fail>0&&red.counts.skip===0&&red.cleanup.ok&&red.processCheck.exit===0,'red regression proof');
check(red.testHash===freeze.testHash,'red/green corpus mismatch');
check(red.counts.tests===9&&red.counts.fail===9,'all nine new regressions must be red on B3i');
const redTap=fs.readFileSync(path.join(path.dirname(redFile),'s1t-tests.log'),'utf8');
for(const name of ['retention keeps expired ledgers for live runs','retention keeps unknown identities and unsettled replay or delivery references'])check(redTap.includes('not ok')&&red.runs.some(r=>r.failures?.some(f=>f.includes(name))),'missing red '+name);
const mutation=read(path.join(mRoot,'logs/m5-3j-s1-r2-guard-mutation.json')),guardRedRoot=path.join(mRoot,'artifacts/runs/m5-3j-s1-r2-guard-red'),guardRed=read(path.join(guardRedRoot,'manifest.json')),loss=read(path.join(guardRedRoot,'m5-3j-writing-loss.json'));
check(guardRed.beforeHash===mutation.treeHash&&guardRed.afterHash===mutation.treeHash&&guardRed.counts.fail===2&&guardRed.counts.pass===0&&guardRed.testHash===freeze.testHash&&guardRed.cleanup.ok,'writing guard mutation red');
check(loss.events.some(e=>e.event==='activity-poll'&&e.writing)&&loss.during>loss.before&&loss.writes.length===2&&loss.writes[1].data==='\r','guard removal must overwrite loss baseline and emit Enter');
const mutated=manifest(mutation.sut),candidate=manifest(path.join(mRoot,'artifacts/snapshots',gate.hash,'terminal-chat'));
check(same(mutated.filesList.filter(f=>candidate.filesList.find(c=>c.path===f.path)?.sha256!==f.sha256).map(f=>f.path),['bridge.mjs']),'mutation scope');
check(fs.readFileSync(path.join(candidate.root,'bridge.mjs'),'utf8').replace("   if(delivery?.state.entries.some(e=>e.state==='writing'))return {ready:false,reason:'writing'};",'')===fs.readFileSync(path.join(mutated.root,'bridge.mjs'),'utf8'),'mutation removes only guard');
for(const label of ['candidate','baseline']){
 const root=path.join(mRoot,'artifacts/runs/m5-3j-s1-r2-exit-'+label+'-red'),m=read(path.join(root,'manifest.json')),e=read(path.join(root,'m5-3j-exit-once.json'));
 check(m.counts.tests===1&&m.counts.fail===1&&m.cleanup.ok&&m.testHash===freeze.testHash&&same(e.received.map(x=>x.data),['\x1b[200~/exit\x1b[201~','\r','\r']),'exit-once red '+label);
}
const originalGuard=read(path.join(mRoot,'artifacts/runs/m5-3j-s1-r2-original-guard-green/manifest.json'));
check(originalGuard.beforeHash==='60c46c9d7983ed2a6d167d5d002800ff7a33177f64a0126221a64bfdcea29bec'&&originalGuard.afterHash===originalGuard.beforeHash&&originalGuard.counts.pass===2&&originalGuard.exitCode===0&&originalGuard.cleanup.ok&&originalGuard.testHash===freeze.testHash,'original writing guard green');
for(const profile of ['m5-3j','legacy-m5-3j']){
 const r=gate.records.find(r=>r.profile===profile),root=path.dirname(r.manifest),e=read(path.join(root,'m5-3j-exit-once.json')),loss=read(path.join(root,'m5-3j-writing-loss.json'));
 check(same(e.received.map(x=>x.data),['\x1b[200~/exit\x1b[201~','\r']),'fixed exit raw sequence '+profile);
 check(loss.during===loss.before&&loss.writes.length===1&&loss.events.some(e=>e.event==='activity-poll'&&e.writing),'fixed writing baseline '+profile);
}
const oldOwner=fs.readFileSync(path.join(mRoot,'artifacts/snapshots',originalGuard.beforeHash,'terminal-chat/managed-owner.mjs'),'utf8');
check(oldOwner.replace("if(forceHidden&&frame.reason==='draft'&&!entered){","if(forceHidden&&frame.reason==='draft'&&!entered&&!queued){")===fs.readFileSync(path.join(candidate.root,'managed-owner.mjs'),'utf8'),'authorized one-line owner delta only');
const current=manifest(path.join(mRoot,'stage/terminal-chat')),base=manifest(path.join(mRoot,'artifacts/snapshots',red.beforeHash,'terminal-chat'));
const differences=current.filesList.filter(f=>base.filesList.find(b=>b.path===f.path)?.sha256!==f.sha256).map(f=>f.path);
check(current.treeHash===gate.hash&&current.files===265&&same(differences,['bridge.mjs','delivery.mjs','managed-owner.mjs']),'final product diff');
check(same(current.filesList.map(f=>f.path),base.filesList.map(f=>f.path)),'file inventory');
check(hashTestCorpus({files:corpusSources(mRoot),core:freeze.core.map(r=>({...r,sha256:sha256(fs.readFileSync(path.join(mRoot,'tests/support',r.file)))})),catalog:sha256(fs.readFileSync(path.join(mRoot,'tests/cases.json'))),legacy:sha256(fs.readFileSync(path.join(mRoot,'tests/fixtures/legacy-upgrade.test.mjs')))})===freeze.testHash,'final corpus drift');
const passed=failures.length===0,out=path.join(mRoot,'logs/m5-3j-final-convergence.json');
const derivationSources=['tests/m5-3j-proof.mjs','tests/m5-3j-input-proof.mjs','tests/m5-3j-input-proof-check.mjs','tests/support/compare-effects.mjs','logs/m5-3j-s1-input-proof-negative.json'].map(file=>({file,sha256:sha256(fs.readFileSync(path.join(mRoot,file)))}));
fs.writeFileSync(out,JSON.stringify({at:new Date().toISOString(),hash:gate.hash,testHash:freeze.testHash,gate,repeat,red:{manifest:redFile,counts:red.counts,cleanup:red.cleanup.ok},differences,pairs,uiRepeatComparison,identityNormalizations,negativeControls:negative,derivationSources,failures,passed},null,2));
console.log(JSON.stringify({out,passed,failures,pairs:pairs.length}));process.exitCode=passed?0:1;

}catch(error){const out=path.join(mRoot,'logs/m5-3j-final-convergence.json');fs.writeFileSync(out,JSON.stringify({passed:false,convergenceExecuted:false,gateLabel,repeatLabel,freezeLabel,reason:'Required final evidence missing or invalid; never acceptance',error:String(error.stack??error)},null,2));console.error(String(error));process.exitCode=1;}
