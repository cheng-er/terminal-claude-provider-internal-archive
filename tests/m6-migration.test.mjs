import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {preflight, decodePluginHandle} from '../stage/terminal-chat/native-migration.mjs';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'m6-c-fixtures-'));
test.after(()=>fs.rmSync(root,{recursive:true,force:true}));
function fixture(){
 const dir=fs.mkdtempSync(path.join(root,'case-'));
 const put=(name,value)=>fs.writeFileSync(path.join(dir,name),JSON.stringify(value));
 put('candidate.json',{synthetic:true});
 put('version.json',{version:'0.16.0-beta.1'});
 put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'metadata',targetPaseoVersion:'0.16.0-beta.1'});
 put('timeline.json',[]);put('replay.json',{v:1,entries:[]});
 put('queue.json',{v:1,terminalId:'term-1',runId:'run-1',entries:[]});put('approvals.json',[]);
 const agent={agentId:'agent-1',acpSessionId:'terminal-acp-1',claudeSessionId:'claude-1',runId:'run-1',terminalId:'term-1',generation:1,epoch:1,status:'idle',binding:{agentId:'agent-1',sessionId:'claude-1',runId:'run-1',terminalId:'term-1',generation:1,epoch:1},handle:{provider:'terminal-claude',sessionId:'terminal-acp-1'},files:{timeline:'timeline.json',queue:'queue.json',replay:'replay.json',approvals:'approvals.json'}};
 const registry={v:1,format:'m6-offline-inventory',agents:[agent]};put('registry.json',registry);
 const options=Object.fromEntries(['sourceRegistry','candidate','version','config'].map((key,i)=>[key,path.join(dir,['registry.json','candidate.json','version.json','config.json'][i])]));
 return {dir,put,agent,registry,options,save:()=>put('registry.json',registry)};
}
const codes=p=>p.issues.map(i=>i.code);
test('normal inventory is deterministic, read-only and never production-ready',()=>{
 const f=fixture(),before=fs.readFileSync(f.options.sourceRegistry);const a=preflight(f.options),b=preflight(f.options);
 assert.equal(a.eligibleForRehearsal,true);assert.equal(a.productionReady,false);assert.deepEqual(a,b);assert.deepEqual(fs.readFileSync(f.options.sourceRegistry),before);
 assert.equal(a.mappings[0].proposedHandle.metadata.pluginProviderPersistence.data.sessionId,'terminal-acp-1');
 assert.equal(a.mappings[0].agentId,'agent-1');assert.equal(a.policy.replayEmitsNewMessages,false);
});
for(const key of ['agentId','acpSessionId','claudeSessionId','runId','terminalId'])test('duplicate '+key+' blocks',()=>{
 const f=fixture();f.registry.agents.push({...structuredClone(f.agent),agentId:'agent-2',[key]:f.agent[key]});f.save();assert.ok(codes(preflight(f.options)).includes('DUPLICATE_IDENTITY'));
});
for(const [name,edit,expected] of [
 ['missing binding',f=>delete f.agent.binding,'MISSING_BINDING'],
 ['generation conflict',f=>f.agent.binding.generation=2,'BINDING_CONFLICT'],
 ['epoch conflict',f=>f.agent.binding.epoch=2,'BINDING_CONFLICT'],
 ['running',f=>f.agent.status='running','ACTIVE_SESSION'],
 ['missing file',f=>f.agent.files.queue='missing.json','READ_FAILED'],
 ['corrupt JSON',f=>fs.writeFileSync(path.join(f.dir,'queue.json'),'{'),'INVALID_JSON'],
 ['unsettled approval',f=>f.put('approvals.json',[{id:'p1',state:'pending'}]),'PENDING_APPROVAL'],
 ['invalid queue identity',f=>f.put('queue.json',{v:1,terminalId:'other',runId:'run-1',entries:[]}),'QUEUE_IDENTITY'],
 ['outside reference',f=>f.agent.files.queue='../outside.json','UNSAFE_REFERENCE'],
 ['credentials rejected',f=>f.registry.token='SECRET-SENTINEL','CREDENTIAL_FIELD'],
 ['invalid config',f=>f.put('config.json',{providerId:'x'}),'INVALID_CONFIG'],
 ['actual version mismatch',f=>f.put('version.json',{version:'different'}),'VERSION_MISMATCH'],
 ['replay corruption',f=>f.put('replay.json',{v:1,entries:[{id:'x',state:'unknown'}]}),'UNKNOWN_DELIVERY_STATE'],
 ['handle mismatch',f=>f.agent.handle.sessionId='other','HANDLE_CONFLICT'],
 ['missing history',f=>delete f.agent.files.timeline,'MISSING_REFERENCE'],
 ['read error',f=>f.agent.files.queue='.', 'READ_FAILED'],
])test(name,()=>{const f=fixture();edit(f);f.save();const p=preflight(f.options);assert.ok(codes(p).includes(expected),JSON.stringify(p.issues));assert.equal(p.eligibleForRehearsal,false);assert.ok(!JSON.stringify(p).includes('SECRET-SENTINEL'));});
for(const state of ['queued','writing','verifying','unverified'])test('delivery '+state+' blocks without resending',()=>{
 const f=fixture();f.put('queue.json',{v:1,terminalId:'term-1',runId:'run-1',entries:[{id:'message-1',state}]});
 const p=preflight(f.options);assert.ok(codes(p).includes('DELIVERY_'+state.toUpperCase()));assert.equal(p.policy.resendUncertain,false);
});
test('settled entries and resolved approvals can be inventoried',()=>{const f=fixture();f.put('queue.json',{v:1,terminalId:'term-1',runId:'run-1',entries:[{id:'m1',state:'delivered'}]});f.put('approvals.json',[{id:'p1',state:'resolved'}]);assert.equal(preflight(f.options).eligibleForRehearsal,true);});
test('source and candidate changes invalidate prior snapshot',()=>{
 const f=fixture(),p=preflight(f.options);f.put('timeline.json',[{id:'new'}]);assert.ok(codes(preflight({...f.options,expectedSourceHash:p.sourceSnapshotHash})).includes('SOURCE_CHANGED'));
 f.put('candidate.json',{synthetic:2});assert.ok(codes(preflight({...f.options,expectedCandidateHash:p.candidateHash})).includes('CANDIDATE_CHANGED'));
});
test('both official handle representations decode and legacy rejects',()=>{
 const persistence={version:1,data:{sessionId:'terminal-acp-1'}};
 assert.deepEqual(decodePluginHandle({metadata:{pluginProviderPersistence:persistence}}),persistence);
 assert.deepEqual(decodePluginHandle({sessionId:'plugin:'+JSON.stringify(persistence)}),persistence);
 assert.throws(()=>decodePluginHandle({sessionId:'terminal-acp-1'}));
 assert.throws(()=>decodePluginHandle({metadata:{pluginProviderPersistence:{version:-1,data:{}}}}));
 assert.throws(()=>decodePluginHandle({metadata:{pluginProviderPersistence:null},sessionId:'plugin:'+JSON.stringify(persistence)}));
});
test('plugin encoding is an explicit configuration choice',()=>{const f=fixture();f.put('config.json',{providerId:'terminal-claude',persistenceVersion:1,sessionKey:'sessionId',handleMode:'plugin-id',targetPaseoVersion:'0.16.0-beta.1'});assert.ok(preflight(f.options).mappings[0].proposedHandle.sessionId.startsWith('plugin:'));});
test('CLI missing args, blocked plan, and forbidden cleanup return distinct evidence without writes',()=>{
 const cli=path.resolve('stage/terminal-chat/native-migration-cli.mjs');
 assert.equal(spawnSync(process.execPath,[cli],{encoding:'utf8'}).status,1);
 const f=fixture(),args=Object.entries(f.options).flatMap(([k,v])=>['--'+k,v]);const before=fs.readdirSync(f.dir);
 const run=spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});assert.equal(run.status,2);assert.equal(JSON.parse(run.stdout).productionReady,false);
 const cleanup=spawnSync(process.execPath,[cli,...args,'--cleanup'],{encoding:'utf8'});assert.equal(cleanup.status,1);assert.deepEqual(fs.readdirSync(f.dir),before);
});
