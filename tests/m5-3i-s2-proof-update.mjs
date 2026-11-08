import fs from 'node:fs';
const file='m5/tests/m5-3i-proof.mjs';let s=fs.readFileSync(file,'utf8');
s=s.replace("import {compareEffects} from './support/compare-effects.mjs';", "import {compareEffects} from './support/compare-effects.mjs';\nimport {CORPUS_EXCLUDED_PREFIXES,corpusExcluded,excludedCorpusInventory} from './support/corpus-scope.mjs';");
for(const [a,b]of [['r2-final2.json','s2-final.json'],['r2-ui-repeat2.json','s2-ui-repeat.json'],['r2-before-race2.json','s2-before-race.json'],['r2-b3g2.json','s2-b3g.json'],['r2-n1-red2-','s2-n1-red-'],['r2-base2-lease.json','s2-base-lease.json'],['m5-3i-r2-effects-','m5-3i-s2-effects-']])s=s.replaceAll(a,b);
s=s.replace("'logs/m5-3i-r2-'+label+'.json'", "'logs/m5-3i-s2-'+label+'.json'");
s=s.replaceAll("'red2-failure'","'red-failure'").replaceAll("'red2-receipt'","'red-receipt'").replaceAll("'base2-failure'","'base-failure'").replaceAll("'base2-receipt'","'base-receipt'");
s=s.replace('m.counts.tests===35','m.counts.tests===36');s=s.replace("['cleanup-registry-snapshot','m5-3i-fixture-rename']", "['cleanup-registry-snapshot','m5-3i-fixture-rename','m5-3i-s2-corpus-scope']");
const block=`
const scopeFreeze=read(path.join(mRoot,'logs/s1t-test-freeze-m5-3i-s2-final.json')),scopeStart=read(path.join(mRoot,'logs/m5-3i-s2-start.json'));
check(scopeFreeze.testHash===load(gate.records[0]).testHash,'S2 freeze/run testHash differs');
check(same([...CORPUS_EXCLUDED_PREFIXES],['tests/r3/s1l-','tests/r3/s1o-','tests/fixtures/s1l/','tests/fixtures/s1o/']),'S2 exclusion list broadened');
check(scopeStart.hash===current.treeHash&&scopeStart.protectedFiles.every(f=>sha256(fs.readFileSync(path.join(mRoot,f.file)))===f.sha256),'S2 product or protected existing tests changed');
const corpusScope={excludedPrefixes:[...CORPUS_EXCLUDED_PREFIXES],freeze:scopeFreeze.corpusScope,current:excludedCorpusInventory(mRoot),runs:[],guards:[]};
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
`;
s=s.replace("fs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-code-sha256.json')",block+"\nfs.writeFileSync(path.join(mRoot,'logs/m5-3i-final-code-sha256.json')");
s=s.replace('r2ReceiptBranches,r2Evidence,receipts','r2ReceiptBranches,r2Evidence,corpusScope,receipts');
s=s.replace("'support/compare-effects.mjs','support/run.mjs'", "'support/compare-effects.mjs','support/run.mjs','support/corpus-scope.mjs','support/freeze-tests.mjs'");fs.writeFileSync(file,s);
