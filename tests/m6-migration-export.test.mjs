import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {atomicJson,writeRegistration} from '../stage/terminal-chat/registration.mjs';
import {DeliveryQueue} from '../stage/terminal-chat/delivery.mjs';
import {exportSnapshot, planHandlePatch,MIGRATION_COMPONENT_PINS} from '../stage/terminal-chat/native-migration-export.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-c-export-fixtures-'));test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
const electron='C:/Program Files/Paseo/Paseo.exe';
const official='file:///C:/Program%20Files/Paseo/resources/app.asar/node_modules/@getpaseo/server/dist/server/server/agent/';
// Pin the fixture writer independently so snapshot admission is tested on its own.
const fixtureWriterPins={...MIGRATION_COMPONENT_PINS,'0.17.3':{
 'dist/server/server/agent/agent-storage.js':'963db8135bb922734dcc43ba5c98a5a162f059074d82dfd2a63db4c86eb221f5',
 'dist/server/server/atomic-file.js':'93f2a6b26e04e019cd9c6a7490880dc46cc06a75020f6d05ba3ac29afc57f36c',
 'dist/server/server/agent/agent-projections.js':'62b459c1c9f8ccccad816c219d1294a981fbb830d6045373f97c4cb71afdc568'
}};
function officialRun(code){
 const check=`{const fs=require('fs'),crypto=require('crypto'),base='C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/server',pins=${JSON.stringify(fixtureWriterPins)},version=JSON.parse(fs.readFileSync(base+'/package.json')).version;if(!Object.hasOwn(pins,version))throw Error('OFFICIAL_VERSION_MISMATCH');for(const [f,h]of Object.entries(pins[version]))if(crypto.createHash('sha256').update(fs.readFileSync(base+'/'+f)).digest('hex')!==h)throw Error('OFFICIAL_HASH_MISMATCH');}\n`;
 const p=spawnSync(electron,['-'],{input:check+code,encoding:'utf8',env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});assert.equal(p.status,0,p.stderr);assert.ok(!p.stderr,p.stderr);return p.stdout;
}
// Traditional SessionStart records written before d7b3cc3 (including clear history).
async function traditionalSnapshot(dir,sessionId,previous){
 const transcriptPath=path.join(dir,'transcripts',sessionId+'.jsonl');
 const record={v:1,terminalId:'term-1',workspaceId:'ws-1',sessionId,transcriptPath,cwd:dir,hookCwd:dir,
  event:'SessionStart',source:previous?'clear':'resume',generation:(previous?.generation??0)+1,
  runId:previous?.runId??randomUUID(),startId:randomUUID(),updatedAt:'2026-11-11T00:00:00Z',
  ended:false,endReason:null,sessions:[...(previous?.sessions??[]),{sessionId,transcriptPath}]};
 await writeRegistration(path.join(dir,'registry'),record);
 return record;
}
async function fixture(){
 const dir=fs.mkdtempSync(path.join(root,'case-')),registry=path.join(dir,'registry'),agents=path.join(dir,'agents');
 fs.mkdirSync(path.join(dir,'transcripts'));fs.mkdirSync(path.join(dir,'timelines'));
 const transcript=path.join(dir,'transcripts/claude-1.jsonl');fs.writeFileSync(transcript,JSON.stringify({type:'user',uuid:'record-1',message:{content:'BODY-SENTINEL'}})+'\n');
 const reg=await traditionalSnapshot(dir,'claude-1');
 await atomicJson(path.join(registry,'bindings.json'),{v:1,bindings:{'term-1':{agentId:'agent-1',acpSessionId:'terminal-acp-1',runId:reg.runId,archived:false}},history:[]});
 const q=new DeliveryQueue({directory:registry,terminalId:'term-1',runId:reg.runId,inspect:()=>{throw Error('must not inspect')},write:()=>{throw Error('must not write terminal')},emit:()=>{}});
 q.state.entries=[{id:'message-1',state:'delivered',sessionId:'claude-1',body:'BODY-SENTINEL',display:'BODY-SENTINEL',finishedAt:Date.now()}];q.state.recordMap={'record-1':'message-1'};q.save();q.saveArchive();await q.close();
 officialRun(`(async()=>{const fs=require('fs');const {AgentStorage}=await import(${JSON.stringify(official+'agent-storage.js')});const {InMemoryAgentTimelineStore}=await import(${JSON.stringify(official+'agent-timeline-store.js')});const logger={child(){return this},error(){},warn(){}};const storage=new AgentStorage(${JSON.stringify(agents)},logger);await storage.initialize();await storage.upsert({id:'agent-1',provider:'terminal-claude',cwd:${JSON.stringify(dir)},workspaceId:'ws-1',createdAt:'2026-11-11T00:00:00Z',updatedAt:'2026-11-11T00:00:00Z',title:'BODY-SENTINEL',labels:{test:'kept'},metadata:{arbitrary:{keep:1}},lastStatus:'idle',resumeOnStartup:true,config:{model:'readonly'},launchEnv:{TOKEN:'SECRET-SENTINEL'},persistence:{provider:'terminal-claude',sessionId:'terminal-acp-1',nativeHandle:{keep:true},metadata:{custom:{keep:2}}},unknownFutureField:{keep:3}});await storage.flush();const timeline=new InMemoryAgentTimelineStore();timeline.initialize('agent-1');timeline.append('agent-1',{type:'user_message',text:'BODY-SENTINEL',clientMessageId:'message-1'});fs.writeFileSync(${JSON.stringify(path.join(dir,'timelines/agent-1.json'))},JSON.stringify(timeline.getRows('agent-1')));})().catch(e=>{console.error(e);process.exitCode=1});`);
 const put=(ref,v)=>{fs.mkdirSync(path.dirname(path.join(dir,ref)),{recursive:true});fs.writeFileSync(path.join(dir,ref),JSON.stringify(v));};
 put('snapshot.json',{v:1,productVersion:'0.16.0-beta.1',registry:'registry',agents:'agents',timelines:{'agent-1':'timelines/agent-1.json'},transcriptMap:{}});
 put('candidate.json',{synthetic:true});put('version.json',{version:'0.16.0-beta.1'});put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.16.0-beta.1'});
 const options={snapshotRoot:dir,snapshotManifest:path.join(dir,'snapshot.json'),candidate:path.join(dir,'candidate.json'),version:path.join(dir,'version.json'),config:path.join(dir,'config.json')};
 const agentFile=fs.readdirSync(agents,{recursive:true}).filter(n=>n.endsWith('agent-1.json')).map(n=>path.join(agents,n))[0];
 return {dir,registry,reg,put,options,agentFile,agent:()=>JSON.parse(fs.readFileSync(agentFile))};
}
const codes=p=>p.issues.map(i=>i.code);
test('real product writers export provenance and a deterministic private plan',async()=>{
 const f=await fixture(),before=fs.readFileSync(f.agentFile),a=exportSnapshot(f.options),b=exportSnapshot(f.options);
 assert.deepEqual(a,b);assert.equal(a.offlineChecksPassed,true,JSON.stringify(a.issues));assert.equal(a.productionReady,false);
 assert.equal(a.inventory.agents[0].epoch,null);assert.equal(a.inventory.agents[0].bindingMode,'traditional');
 assert.equal(a.coverage.targetAgents,1);assert.equal(a.patches.length,1);assert.ok(a.origins.some(o=>o.kind==='transcript'));
 assert.ok(!JSON.stringify(a).includes('BODY-SENTINEL'));assert.ok(!JSON.stringify(a).includes('SECRET-SENTINEL'));assert.deepEqual(fs.readFileSync(f.agentFile),before);
 assert.ok(!codes(a).includes('PRODUCTION_ADAPTER_UNVERIFIED'));
});
test('patch keeps all other raw fields, including unknown fields, through official upsert',async()=>{
 const f=await fixture(),raw=f.agent(),p=planHandlePatch(raw,{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId'},'terminal-acp-1');
 const next=structuredClone(raw);for(const op of p.operations){const parts=op.path.split('/').slice(1);let at=next;for(const k of parts.slice(0,-1))at=at[k]??=( {} );at[parts.at(-1)]=op.value;}
 assert.deepEqual(next.persistence.nativeHandle,raw.persistence.nativeHandle);assert.deepEqual(next.persistence.metadata.custom,raw.persistence.metadata.custom);
 const restore=structuredClone(next);restore.persistence.sessionId=raw.persistence.sessionId;delete restore.persistence.metadata.pluginProviderPersistence;assert.deepEqual(restore,raw);
 const copy=path.join(f.dir,'rehearsal-agents');
 officialRun(`(async()=>{const fs=require('fs');const {AgentStorage,parseStoredAgentRecord}=await import(${JSON.stringify(official+'agent-storage.js')});if(parseStoredAgentRecord(${JSON.stringify(next)}).unknownFutureField!==undefined)throw Error('Unknown-field stripping contract changed');const logger={child(){return this},error(){},warn(){}};const s=new AgentStorage(${JSON.stringify(copy)},logger);await s.initialize();await s.upsert(${JSON.stringify(next)});await s.flush();})().catch(e=>{console.error(e);process.exitCode=1});`);
 const file=fs.readdirSync(copy,{recursive:true}).find(n=>n.endsWith('agent-1.json'));assert.deepEqual(JSON.parse(fs.readFileSync(path.join(copy,file))),next);
});
for(const [name,change,code] of [
 ['unsupported version',f=>{const m=JSON.parse(fs.readFileSync(f.options.snapshotManifest));m.productVersion='0.15';f.put('snapshot.json',m);},'UNSUPPORTED_PRODUCT_VERSION'],
 ['missing run',f=>fs.unlinkSync(path.join(f.registry,'runs',f.reg.runId+'.json')),'MISSING_RUN_REGISTRATION'],
 ['missing queue',f=>fs.unlinkSync(path.join(f.registry,'delivery',f.reg.runId+'.json')),'MISSING_DELIVERY_LEDGER'],
 ['missing transcript',f=>fs.unlinkSync(path.join(f.dir,'transcripts/claude-1.jsonl')),'MISSING_TRANSCRIPT'],
 ['unknown registry file',f=>f.put('registry/mystery.json',{v:99}),'UNCLASSIFIED_FILE'],
 ['corrupt registry JSON',f=>fs.writeFileSync(path.join(f.registry,'bindings.json'),'{'),'INVALID_JSON'],
 ['managed missing state',f=>{const b=JSON.parse(fs.readFileSync(path.join(f.registry,'bindings.json')));b.bindings['term-1'].managed=true;f.put('registry/bindings.json',b);},'MISSING_MANAGED_BINDING'],
 ['orphan queue',f=>f.put('registry/delivery/orphan.json',{v:1,entries:[]}),'ORPHAN_DELIVERY'],
 ['queue writing',f=>{const q=JSON.parse(fs.readFileSync(path.join(f.registry,'delivery',f.reg.runId+'.json')));q.entries[0].state='writing';f.put('registry/delivery/'+f.reg.runId+'.json',q);},'DELIVERY_WRITING'],
 ['pending approval',f=>f.put('registry/interactions/'+f.reg.runId+'/request-1.json',{id:'request-1',context:{terminalId:'term-1',runEpoch:f.reg.runId,sessionId:'terminal-acp-1',claudeSessionId:'claude-1'},state:'pending'}),'PENDING_APPROVAL'],
 ['HTTP completion uncertain',f=>f.put('registry/interactions/'+f.reg.runId+'/request-1.json',{id:'request-1',context:{terminalId:'term-1',runEpoch:f.reg.runId,sessionId:'terminal-acp-1',claudeSessionId:'claude-1'},state:'answered',httpFinished:false}),'INTERACTION_NOT_FINISHED'],
 ['duplicate agent record',f=>fs.copyFileSync(f.agentFile,path.join(f.dir,'agents/duplicate.json')),'DUPLICATE_AGENT_RECORD'],
 ['binding conflict',f=>{const b=JSON.parse(fs.readFileSync(path.join(f.registry,'bindings.json')));b.bindings['term-1'].runId='other';f.put('registry/bindings.json',b);},'RUN_BINDING_CONFLICT'],
 ['legacy record path',f=>{fs.copyFileSync(f.agentFile,path.join(f.dir,'agents/agent-1.json'));fs.unlinkSync(f.agentFile);},'STORAGE_RELOCATION_REQUIRES_REVIEW'],
 ['missing timeline',f=>fs.unlinkSync(path.join(f.dir,'timelines/agent-1.json')),'MISSING_TIMELINE_EXPORT'],
 ['null record',f=>fs.writeFileSync(f.agentFile,'null'),'INVALID_AGENT_RECORD'],
 ['malformed queue entry',f=>f.put('registry/delivery/'+f.reg.runId+'.json',{v:1,terminalId:'term-1',runId:f.reg.runId,entries:[null]}),'INVALID_DELIVERY_ID'],
 ['ACP binding conflict',f=>{const b=JSON.parse(fs.readFileSync(path.join(f.registry,'bindings.json')));b.bindings['term-1'].acpSessionId='terminal-other';f.put('registry/bindings.json',b);},'ACP_BINDING_CONFLICT'],
])test(name,async()=>{const f=await fixture();change(f);const result=exportSnapshot(f.options);assert.ok(codes(result).includes(code),JSON.stringify(result.issues));assert.equal(result.offlineChecksPassed,false);});
test('managed state joins separate sources without inventing generation',async()=>{
 const f=await fixture();const b=JSON.parse(fs.readFileSync(path.join(f.registry,'bindings.json')));b.bindings['term-1'].managed=true;f.put('registry/bindings.json',b);
 f.put('registry/managed/terminal-acp-1.json',{v:1,agentId:'agent-1',acpSessionId:'terminal-acp-1',claudeSessionId:'claude-1',runId:f.reg.runId,terminalId:'term-1',epoch:4,state:'stopped'});
 const p=exportSnapshot(f.options);assert.equal(p.inventory.agents[0].epoch,4);assert.equal(p.inventory.agents[0].generation,f.reg.generation);assert.equal(p.offlineChecksPassed,true,JSON.stringify(p.issues));
});
test('history and old runs remain visible and their transcripts are hashed',async()=>{
 const f=await fixture();await traditionalSnapshot(f.dir,'claude-2',f.reg);
 fs.writeFileSync(path.join(f.dir,'transcripts/claude-2.jsonl'),'');const p=exportSnapshot(f.options);assert.ok(p.origins.some(o=>o.ref==='transcripts/claude-1.jsonl'));assert.ok(p.origins.some(o=>o.ref==='transcripts/claude-2.jsonl'));assert.equal(p.inventory.agents[0].claudeSessionId,'claude-2');assert.equal(p.offlineChecksPassed,true,JSON.stringify(p.issues));
});
test('entire snapshot change invalidates plan, including new files',async()=>{
 const f=await fixture(),p=exportSnapshot(f.options);f.put('registry/new-unknown.json',{});assert.ok(codes(exportSnapshot({...f.options,expectedSnapshotHash:p.sourceSnapshotHash})).includes('SNAPSHOT_CHANGED'));
});
test('CLI exports without touching snapshot and compares candidate hash',async()=>{
 const f=await fixture(),p=exportSnapshot(f.options),before=fs.readFileSync(f.agentFile);
 const cli=path.resolve('stage/terminal-chat/native-migration-cli.mjs');
 const result=spawnSync(process.execPath,[cli,...Object.entries(f.options).flatMap(([k,v])=>['--'+k,v]),'--expectedCandidateHash','incorrect'],{encoding:'utf8'});
 assert.equal(result.status,2,result.stderr);assert.ok(codes(JSON.parse(result.stdout)).includes('CANDIDATE_CHANGED'));assert.deepEqual(fs.readFileSync(f.agentFile),before);assert.equal(p.productionReady,false);
});
test('frozen transcript path mapping never reads original outside snapshot',async()=>{
 const f=await fixture(),m=JSON.parse(fs.readFileSync(f.options.snapshotManifest)),external=path.resolve(f.dir,'../NEVER-READ/old-transcript.jsonl');
 for(const ref of ['registry/term-1.json','registry/runs/'+f.reg.runId+'.json']){const r=JSON.parse(fs.readFileSync(path.join(f.dir,ref)));r.transcriptPath=external;r.sessions[0].transcriptPath=external;f.put(ref,r);}
 m.transcriptMap[external]='transcripts/claude-1.jsonl';f.put('snapshot.json',m);
 const p=exportSnapshot(f.options);assert.equal(p.offlineChecksPassed,true,JSON.stringify(p.issues));assert.ok(!JSON.stringify(p).includes('NEVER-READ'));
});
test('old raw configuration and archival history stay represented',async()=>{
 const f=await fixture(),raw=f.agent();raw.config.featureValues={legacy:true};raw.features=[];fs.writeFileSync(f.agentFile,JSON.stringify(raw));
 const state=JSON.parse(fs.readFileSync(path.join(f.registry,'bindings.json')));state.history=[{agentId:'old-agent',terminalId:'term-1',runId:'old-run',archived:true}];f.put('registry/bindings.json',state);
 const p=exportSnapshot(f.options);assert.equal(p.bindingHistory[0].agentId,'old-agent');assert.equal(p.coverage.historyBindings,1);assert.ok(codes(p).includes('UNMAPPED_BINDING'));assert.equal(p.patches[0].rawRecordRequired,true);
});
for(const form of ['encoded','legacy'])test('conflicting '+form+' and metadata identities block export and direct patch',async()=>{
 const f=await fixture(),raw=f.agent();raw.persistence.sessionId=form==='encoded'?'plugin:'+JSON.stringify({version:1,data:{sessionId:'terminal-A'}}):'terminal-A';raw.persistence.metadata.pluginProviderPersistence={version:1,data:{sessionId:'terminal-B'}};fs.writeFileSync(f.agentFile,JSON.stringify(raw));
 const p=exportSnapshot(f.options);assert.ok(codes(p).includes('PERSISTENCE_IDENTITY_CONFLICT'));assert.equal(p.offlineChecksPassed,false);assert.equal(p.patches.length,0);
 assert.throws(()=>planHandlePatch(raw,{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId'},'terminal-B'));
});
test('independent patch rejects a requested identity different from its raw source',()=>{
 const raw={id:'agent-1',provider:'terminal-claude',persistence:{provider:'terminal-claude',sessionId:'terminal-A'}};
 assert.throws(()=>planHandlePatch(raw,{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId'},'terminal-B'));
});
test('version-locked terminal patch rejects unsupported persistence contracts',async()=>{
 const f=await fixture();f.put('config.json',{providerId:'terminal-claude',persistenceVersion:2,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.16.0-beta.1'});
 assert.ok(codes(exportSnapshot(f.options)).includes('UNSUPPORTED_TERMINAL_PERSISTENCE_CONTRACT'));
 assert.throws(()=>planHandlePatch(f.agent(),{providerId:'terminal-claude',persistenceVersion:2,sessionKey:'sessionId'},'terminal-acp-1'));
});
test('official storage BOM and malformed persistence types block export',async()=>{
 const f=await fixture();fs.writeFileSync(f.agentFile,Buffer.concat([Buffer.from('\uFEFF'),fs.readFileSync(f.agentFile)]));assert.ok(codes(exportSnapshot(f.options)).includes('OFFICIAL_STORAGE_BOM_UNSUPPORTED'));
 const raw=JSON.parse(fs.readFileSync(f.agentFile,'utf8').replace(/^\uFEFF/,''));raw.persistence.sessionId=42;fs.writeFileSync(f.agentFile,JSON.stringify(raw));assert.ok(codes(exportSnapshot(f.options)).includes('UNKNOWN_ACP_SESSION'));
});
test('authorized beta.2 snapshot version is supported explicitly',async()=>{
 const f=await fixture();
 const manifest=JSON.parse(fs.readFileSync(path.join(f.dir,'snapshot.json')));manifest.productVersion='0.16.0-beta.2';f.put('snapshot.json',manifest);f.put('version.json',{version:'0.16.0-beta.2'});f.put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.16.0-beta.2'});
 const p=exportSnapshot(f.options);assert.equal(p.offlineChecksPassed,true,JSON.stringify(p.issues));assert.equal(p.actualPaseoVersion,'0.16.0-beta.2');
});
test('authorized 0.16.1 snapshot version is supported explicitly',async()=>{
 const f=await fixture();
 const manifest=JSON.parse(fs.readFileSync(path.join(f.dir,'snapshot.json')));manifest.productVersion='0.16.1';f.put('snapshot.json',manifest);f.put('version.json',{version:'0.16.1'});f.put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.16.1'});
 const p=exportSnapshot(f.options);assert.equal(p.offlineChecksPassed,true,JSON.stringify(p.issues));assert.equal(p.actualPaseoVersion,'0.16.1');
});
test('authorized 0.16.2 snapshot version is supported explicitly',async()=>{
 const f=await fixture();
 const manifest=JSON.parse(fs.readFileSync(path.join(f.dir,'snapshot.json')));manifest.productVersion='0.16.2';f.put('snapshot.json',manifest);f.put('version.json',{version:'0.16.2'});f.put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.16.2'});
 const p=exportSnapshot(f.options);assert.equal(p.offlineChecksPassed,true,JSON.stringify(p.issues));assert.equal(p.actualPaseoVersion,'0.16.2');
});
test('authorized 0.17.3 snapshot version is supported explicitly',async()=>{
 const f=await fixture();
 const version='0.17.3';
 const manifest=JSON.parse(fs.readFileSync(f.options.snapshotManifest));
 f.put('snapshot.json',{...manifest,productVersion:version});
 f.put('version.json',{version});
 f.put('config.json',{...JSON.parse(fs.readFileSync(f.options.config)),targetPaseoVersion:version});
 const result=exportSnapshot(f.options);
 assert.equal(result.offlineChecksPassed,true,JSON.stringify(result.issues));
 assert.equal(result.actualPaseoVersion,version);
});
test('component version table is exact, immutable and retains beta.1 pins',async()=>{
 const {MIGRATION_COMPONENT_PINS:pins}=await import('../stage/terminal-chat/native-migration-export.mjs');assert.deepEqual(Object.keys(pins),['0.16.0-beta.1','0.16.0-beta.2','0.16.1','0.16.2','0.17.3','0.17.4']);
 assert.equal(pins['0.16.0-beta.1']['dist/server/server/agent/agent-storage.js'],'f4c6b4e0acdeb060c1b183a2f853c7e06c9a51d2cfcb3d7fe1d09cfd7e5a7ab6');assert.equal(Object.keys(pins['0.16.0-beta.2']).length,3);assert.equal(Object.keys(pins['0.16.1']).length,3);assert.equal(pins['0.16.1']['dist/server/server/agent/agent-storage.js'],'f4c6b4e0acdeb060c1b183a2f853c7e06c9a51d2cfcb3d7fe1d09cfd7e5a7ab6');assert.deepEqual(pins['0.16.2'],pins['0.16.1']);assert.equal(pins['0.16.0-beta.3'],undefined);assert.ok(Object.isFrozen(pins)&&Object.values(pins).every(Object.isFrozen));
});
test('provider turn review identifies present nativeHandle including null without disclosing values',async()=>{
 const f=await fixture(),raw=f.agent();raw.persistence.nativeHandle=null;fs.writeFileSync(f.agentFile,JSON.stringify(raw));const p=exportSnapshot(f.options);
 assert.ok(p.fieldReviews[0].providerTurnReviewPaths.includes('/persistence/nativeHandle'));assert.ok(p.productionGates.includes('FORMAL_PROVIDER_TURN_FIELD_REVIEW_REQUIRED'));assert.equal(p.productionReady,false);
});
test('provider turn review lists custom metadata, preserves title risk and escapes JSON pointers',async()=>{
 const f=await fixture(),raw=f.agent();delete raw.persistence.nativeHandle;raw.config.mcpServers={synthetic:{}};raw.persistence.metadata={cwd:raw.cwd,mcpServers:{synthetic:{}},pluginProviderPersistence:{version:1,data:{sessionId:'terminal-acp-1'}},title:'SYNTHETIC-TITLE','custom/key~name':'PRIVATE-FIELD-SENTINEL'};fs.writeFileSync(f.agentFile,JSON.stringify(raw));const p=exportSnapshot(f.options);
 assert.deepEqual(p.fieldReviews[0].providerTurnReviewPaths,['/persistence/metadata/custom~1key~0name','/persistence/metadata/title']);assert.ok(!JSON.stringify(p).includes('PRIVATE-FIELD-SENTINEL'));
});
test('only formal persistence and manager-rebuilt fields do not create this extra gate',async()=>{
 const f=await fixture(),raw=f.agent();delete raw.persistence.nativeHandle;raw.config.mcpServers={synthetic:{}};raw.persistence.metadata={cwd:raw.cwd,mcpServers:{synthetic:{}},pluginProviderPersistence:{version:1,data:{sessionId:'terminal-acp-1'}}};fs.writeFileSync(f.agentFile,JSON.stringify(raw));const p=exportSnapshot(f.options);
 assert.deepEqual(p.fieldReviews[0].providerTurnReviewPaths,[]);assert.ok(!p.productionGates.includes('FORMAL_PROVIDER_TURN_FIELD_REVIEW_REQUIRED'));assert.ok(p.productionGates.includes('DAEMON_FIELD_RETENTION_UNVERIFIED'));assert.equal(p.productionReady,false);
});
test('empty custom metadata is conservatively reviewed without claiming a proven additional loss',async()=>{
 const f=await fixture(),raw=f.agent();delete raw.persistence.nativeHandle;raw.persistence.metadata={custom:{}};fs.writeFileSync(f.agentFile,JSON.stringify(raw));const p=exportSnapshot(f.options);
 assert.deepEqual(p.fieldReviews[0].providerTurnReviewPaths,['/persistence/metadata/custom']);assert.ok(p.productionGates.includes('FORMAL_PROVIDER_TURN_FIELD_REVIEW_REQUIRED'));
});
test('cwd and mcpServers are not exempt without the verified reconstruction preconditions',async()=>{
 const f=await fixture(),raw=f.agent();delete raw.persistence.nativeHandle;raw.persistence.metadata={cwd:raw.cwd+'-different',mcpServers:{synthetic:{}}};fs.writeFileSync(f.agentFile,JSON.stringify(raw));const p=exportSnapshot(f.options);assert.deepEqual(p.fieldReviews[0].providerTurnReviewPaths,['/persistence/metadata/cwd','/persistence/metadata/mcpServers']);
});
