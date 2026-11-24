import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createFixture,cleanupFixtures,sourceHashes,reviewFieldBoundary} from './helpers/m6-migration-rehearsal.mjs';
import {classifyTransition} from './helpers/m6-field-boundaries.mjs';
import {exportSnapshot} from '../stage/terminal-chat/native-migration-export.mjs';
test.after(cleanupFixtures);

function enriched(variant='full'){
 const o=createFixture(1),file=o.records[0],raw=JSON.parse(fs.readFileSync(file));
 Object.assign(raw,{lastActivityAt:raw.updatedAt,lastUserMessageAt:raw.createdAt,resumeOnStartup:true,lastModeId:'default',runtimeInfo:{provider:raw.provider,sessionId:raw.persistence.sessionId,model:'readonly',thinkingOptionId:'medium',modeId:'default',extra:{retained:{nested:true}}},controls:[{type:'toggle',key:'flag',label:'Flag'}],lastError:null,requiresAttention:false,attentionReason:null,attentionTimestamp:null,internal:false,background:true,archivedAt:'2026-11-10T00:00:00Z'});
 raw.config={modeId:'default',model:'readonly',thinkingOptionId:'medium',providerOptions:{flag:true,keep:{nested:1}},toolPolicy:{preapproved:[{kind:'mcp',server:'synthetic',tool:'tool'}]},systemPrompt:'BODY-SENTINEL',mcpServers:{synthetic:{command:'synthetic',args:[]}}};
 raw.metadata.extra={text:'BODY-SENTINEL'};raw.persistence.metadata.extra={text:'BODY-SENTINEL'};
 if(variant==='legacy'||variant==='precedence'){raw.features=[{type:'toggle',id:'legacyFlag',label:'Legacy flag',value:true}];raw.config.featureValues={legacyFlag:true,flag:false};if(variant==='legacy')delete raw.controls;}
 if(variant==='nullable'){raw.config={model:null,modeId:null,thinkingOptionId:null,systemPrompt:'',providerOptions:null,mcpServers:null};raw.persistence.nativeHandle='SYNTHETIC-NATIVE-HANDLE';raw.persistence.metadata={};raw.background=false;}
 fs.writeFileSync(file,JSON.stringify(raw,null,2));return {o,file,raw};
}
const rows=r=>r.arms.flatMap(a=>a.transitions.flatMap(t=>t.rows));
for(const variant of ['full','legacy','nullable','precedence'])test('same official cold/title/snapshot chain compares '+variant+' fields without values',()=>{
 const {o,file}=enriched(variant),before=sourceHashes(o),result=reviewFieldBoundary(o,file);
 assert.deepEqual(sourceHashes(o),before);assert.equal(result.migrationAdditionalLossPaths.length,0);assert.equal(result.migrationAdditionalChangePaths.length,0);
 assert.ok(result.baselineLossPaths.includes('/unknownFutureField/keep'));assert.ok(result.blockingPaths.includes('/unknownFutureField/keep'));
 assert.deepEqual(result.blockingPaths,['/unknownFutureField/keep']);
 assert.ok(!JSON.stringify(result).includes('BODY-SENTINEL'));assert.ok(!JSON.stringify(result).includes('SYNTHETIC-ENV-SENTINEL'));assert.ok(!JSON.stringify(result).includes('SYNTHETIC-NATIVE-HANDLE'));
 for(const p of ['/id','/cwd','/workspaceId','/labels/keep','/metadata/nested/keep','/launchEnv/TOKEN'])assert.ok(rows(result).filter(r=>r.path===p).every(r=>r.classification==='retained'),p);
 const native=rows(result).filter(r=>r.path.startsWith('/persistence/nativeHandle'));assert.ok(native.length);assert.ok(native.every(r=>r.classification==='retained'));
 assert.ok(result.arms.every(a=>a.transitions.map(t=>t.chain).join(',')==='cold-load,title-write,apply-snapshot'));
 if(variant==='legacy')assert.ok(result.normalizationPaths.includes('/config/featureValues/legacyFlag'));
 if(variant==='precedence')assert.ok(result.normalizationPaths.includes('/features/0/id'));
 fs.writeFileSync(path.join(o.root,'field-review.json'),JSON.stringify(result));
 const out=path.join(o.root,'field-boundary-'+variant+'.json');fs.writeFileSync(out,JSON.stringify(result,null,2)+'\n');
});
test('arbitrary changes never qualify as compatibility normalization',()=>{
 const rows=classifyTransition({config:{featureValues:{flag:true}}},{config:{providerOptions:{flag:'wrong'}}},'cold-load');
 assert.ok(rows.some(r=>r.classification==='unexplained-change'||r.classification==='unexplained-addition'));
 const unknown=classifyTransition({metadata:{keep:'x'}},{metadata:{}},'apply-snapshot');assert.ok(unknown.some(r=>r.classification==='unexplained-loss'));
 const time=classifyTransition({updatedAt:'2026-11-11T00:00:00Z'},{updatedAt:'2026-11-11T00:00:01.000Z'},'apply-snapshot');assert.equal(time.find(r=>r.path==='/updatedAt').classification,'unexplained-change');
});
test('an unknown feature member is not disguised as feature-to-control folding',()=>{
 const rows=classifyTransition({features:[{type:'toggle',id:'x',label:'X',value:true,future:'unknown'}]},{controls:[{type:'toggle',key:'x',label:'X'}]},'cold-load',fs=>fs.map(f=>({type:f.type,key:f.id,label:f.label})),f=>({type:f.type,id:f.id,label:f.label,value:f.value}));
 assert.equal(rows.find(r=>r.path==='/features/0/future').classification,'unrecognized-field-loss');
});
test('source-bound official review losses remain blockers even when baseline and converted match',()=>{
 const {o,file}=enriched(),review=reviewFieldBoundary(o,file);fs.writeFileSync(path.join(o.sourceRoot,'review.json'),JSON.stringify(review));
 const put=(name,value)=>fs.writeFileSync(path.join(o.sourceRoot,name),JSON.stringify(value));
 put('snapshot.json',{v:1,productVersion:JSON.parse(fs.readFileSync(o.versionFile)).version,registry:'registry',agents:'agents',timelines:{},transcriptMap:{},fieldReviews:{'agent-1':'review.json'}});fs.mkdirSync(path.join(o.sourceRoot,'registry'));put('registry/bindings.json',{v:1,bindings:{},history:[]});
 const options={snapshotRoot:o.sourceRoot,snapshotManifest:path.join(o.sourceRoot,'snapshot.json'),candidate:o.candidateFile,version:o.versionFile,config:o.configFile};
 const p=exportSnapshot(options);assert.ok(p.issues.some(i=>i.code==='FIELD_LOSS_REQUIRES_REVIEW'));assert.equal(p.fieldReviews[0].status,'blocked');
 const reviewedVersion=review.productVersion;
 for(const [file,digest] of Object.entries(review.componentHashes)){
   review.componentHashes[file]='0'.repeat(64);put('review.json',review);
   const result=exportSnapshot(options);
   assert.equal(result.offlineChecksPassed,false);assert.ok(result.issues.some(i=>i.code==='INVALID_FIELD_REVIEW'),file);
   review.componentHashes[file]=digest;
 }
 // A label with the wrong generation's digests is invalid even before snapshot binding.
 review.productVersion=reviewedVersion==='0.17.3'?'0.16.2':'0.17.3';put('review.json',review);
 assert.ok(exportSnapshot(options).issues.some(i=>i.code==='INVALID_FIELD_REVIEW'));
 review.productVersion=reviewedVersion;put('review.json',review);
 const manifest=JSON.parse(fs.readFileSync(options.snapshotManifest));
 put('snapshot.json',{...manifest,productVersion:reviewedVersion==='0.16.2'?'0.16.1':'0.16.2'});
 assert.ok(exportSnapshot(options).issues.some(i=>i.code==='FIELD_REVIEW_VERSION_MISMATCH'));
 put('snapshot.json',manifest);
 const sourceSHA=review.sourceSHA256;review.sourceSHA256='wrong';put('review.json',review);assert.ok(exportSnapshot(options).issues.some(i=>i.code==='FIELD_REVIEW_SOURCE_MISMATCH'));
 review.sourceSHA256=sourceSHA;review.arms=[null];put('review.json',review);assert.ok(exportSnapshot(options).issues.some(i=>i.code==='INVALID_FIELD_REVIEW'));
 const missing=JSON.parse(fs.readFileSync(options.snapshotManifest));delete missing.fieldReviews;put('snapshot.json',missing);const required=exportSnapshot(options);assert.equal(required.fieldReviews[0].status,'required');assert.ok(required.productionGates.includes('OFFICIAL_FIELD_BOUNDARY_REVIEW_REQUIRED'));
 const supported=JSON.parse(fs.readFileSync(file));delete supported.unknownFutureField;fs.writeFileSync(file,JSON.stringify(supported));put('review.json',reviewFieldBoundary(o,file));missing.fieldReviews={'agent-1':'review.json'};put('snapshot.json',missing);
 const reviewed=exportSnapshot(options);assert.equal(reviewed.fieldReviews[0].status,'reviewed-component-only');assert.ok(!reviewed.issues.some(i=>i.code==='FIELD_LOSS_REQUIRES_REVIEW'));assert.ok(reviewed.productionGates.includes('DAEMON_FIELD_RETENTION_UNVERIFIED'));assert.equal(reviewed.productionReady,false);
});
test('supported records without unknown fields have no non-target loss',()=>{
 const {o,file,raw}=enriched();delete raw.unknownFutureField;fs.writeFileSync(file,JSON.stringify(raw));const result=reviewFieldBoundary(o,file);
 assert.deepEqual(result.blockingPaths,[]);assert.deepEqual(result.baselineLossPaths,[]);assert.deepEqual(result.migrationAdditionalLossPaths,[]);assert.deepEqual(result.migrationAdditionalChangePaths,[]);
 fs.writeFileSync(path.join(o.root,'field-boundary-supported.json'),JSON.stringify(result,null,2)+'\n');
});
test('other schema-pruned fields remain blocked rather than being called normalization',()=>{
 const {o,file,raw}=enriched();raw.config.futureOption={keep:1};raw.persistence.futureHandleField={keep:1};raw.runtimeInfo.futureRuntimeField={keep:1};fs.writeFileSync(file,JSON.stringify(raw));const r=reviewFieldBoundary(o,file);
 for(const p of ['/config/futureOption/keep','/persistence/futureHandleField/keep','/runtimeInfo/futureRuntimeField/keep'])assert.ok(r.blockingPaths.includes(p));
 assert.deepEqual(r.migrationAdditionalLossPaths,[]);
 fs.writeFileSync(path.join(o.root,'field-boundary-unknown-nested.json'),JSON.stringify(r,null,2)+'\n');
});
