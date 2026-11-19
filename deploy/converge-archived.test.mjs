import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {converge, restore} from './converge-archived.mjs';
import {ManagedOwner} from '../stage/terminal-chat/managed-owner.mjs';
import {preflight,tree} from './engine.mjs';
import {sha} from './platform.mjs';
import {fixture,options} from './test-support.mjs';

const sid='terminal-test', terminalId='pty-test', runId='run-test', agentId='agent-test';
const put=(file,value)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,JSON.stringify(value)+'\n');return file;};
const get=file=>JSON.parse(fs.readFileSync(file));
const shaFile=file=>sha(fs.readFileSync(file));

function setup(t,{status='closed',archived=true,liveTerminal=false,relatedPid,lockPid,receipt='complete',channel,age=0}={}){
  const s=fixture(t), at=new Date(Date.now()-age).toISOString();
  const old=get(s.oldRuntime), runtime=path.join(s.registry,'terminal-chat-runtime.json');
  put(runtime,old);fs.unlinkSync(s.oldRuntime);s.globalHooks='remove';
  put(s.legacyManifest,{v:2,status:'superseded-by-m6-d1',targets:[s.settings,s.config,runtime]});
  put(s.settings,{hooks:{}});
  put(s.config,{pluginsEnabled:true,daemon:{mcp:{injectIntoAgents:true}},plugins:{
    'terminal-claude-provider':{source:'directory',path:path.join(s.install,'provider'),enabled:true}
  },agents:{providers:{'terminal-claude':{command:[s.nodePath,path.join(s.install,'bridge.mjs')],env:{
    TERMINAL_CHAT_RUNTIME:runtime,TERMINAL_CHAT_REGISTRY:s.registry,TERMINAL_CHAT_DAEMON_URL:old.url,
    TERMINAL_CHAT_PASEO_CONFIG:s.config,TERMINAL_CHAT_LOG_DIR:s.registry
  }}}}});
  const managed=put(path.join(s.registry,'managed',sid+'.json'),{agentId,acpSessionId:sid,runId,terminalId,state:'running',epoch:1});
  put(path.join(s.registry,'bindings.json'),{v:1,bindings:{[terminalId]:{agentId,runId,managed:true,archived:false}}});
  const registration={v:1,managedAgentId:agentId,managedSessionId:sid,acpSessionId:sid,runId,terminalId,
    sessionId:'synthetic',transcriptPath:path.join(s.home,'missing-transcript'),ended:false};
  put(path.join(s.registry,terminalId+'.json'),registration);
  put(path.join(s.registry,'runs',runId+'.json'),registration);
  put(path.join(s.registry,'intents',sid+'.json'),{agentId,acpSessionId:sid,activateRequest:'activation'});
  put(path.join(s.registry,'interactions',runId,'x.json'),{id:'x',state:'pending',context:{}});
  fs.writeFileSync(path.join(s.registry,'interactions',runId,'x.answer'),'answer\n');
  if(relatedPid)put(path.join(s.registry,'launch',runId+'.exit.json'),{agentId,runId,pid:relatedPid});
  const attemptId=randomUUID();
  const receiptFile=put(path.join(s.registry,'native-send-receipts',sid,attemptId+'.json'),{
    version:1,attemptId,agentId,sessionId:sid,runId,ownerPid:999999,phase:receipt,
    ...(receipt==='complete'?{result:'admitted'}:{}),
    ...(channel?{channel,epoch:1,generation:'generation-1',requestRef:'req-1',httpMethod:'POST',rpcMethod:'tools/call'}:{})
  });
  if(lockPid)put(path.join(s.registry,'coordinator.lock'),{pid:lockPid,token:'synthetic',startedAt:'2025-01-01T00:00:00.000Z'});
  const dir=path.join(s.evidence,'archive-proof'), agent=put(path.join(dir,agentId+'.json'),{
    Id:agentId,Status:status,Archived:archived,ArchivedAt:'2025-01-01T00:00:00Z',Provider:'terminal-claude'
  });
  const terminals=put(path.join(dir,'terminals.json'),liveTerminal?[{id:terminalId}]:[]);
  const evidence=put(path.join(dir,'capture.json'),{version:1,capturedAt:at,agents:{[agentId]:shaFile(agent)},terminalsSha256:shaFile(terminals)});
  return {s,evidence,agent,managed,receiptFile};
}

test('dry run is read-only, apply clears both gates, restore returns all registry file hashes',async t=>{
  const {s,evidence,managed,receiptFile}=setup(t,{lockPid:999999});
  const original=tree(s.registry), prior=await preflight(s,options);
  assert.deepEqual(prior.blockers,['ACTIVE_CONVERSATIONS','UNVERIFIED_COORDINATOR_LOCK']);
  assert.equal((await converge(s,evidence,{...options,dryRun:true,expectedEvidenceSha256:shaFile(evidence)})).ok,true);
  assert.deepEqual(tree(s.registry),original);
  const applied=await converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)});
  assert.equal(applied.ok,true);
  assert.equal(get(managed).state,'archived');
  assert.equal(get(path.join(s.registry,terminalId+'.json')).ended,true);
  assert.equal(shaFile(receiptFile),original['native-send-receipts/'+sid+'/'+path.basename(receiptFile)]);
  assert.equal((await preflight(s,options)).ok,true);
  assert.equal(Object.keys(tree(s.registry)).filter(file=>file.startsWith('coordinator.lock.stale-')).length,1);
  assert.equal((await restore(s,applied.manifest,options)).ok,true);
  assert.deepEqual(tree(s.registry),original);
});

test('Paseo 0.16.2 archived idle terminal-Claude agent converges',async t=>{
  const {s,evidence,managed}=setup(t,{status:'idle'});
  const result=await converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)});
  assert.equal(result.ok,true,JSON.stringify(result.skipped));
  assert.equal(get(managed).state,'archived');
});

for(const [label,input,code] of [
  ['Paseo 0.16.2 idle without archive',{status:'idle',archived:false},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['Paseo 0.16.2 archived running',{status:'running'},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['Paseo 0.16.2 archived error',{status:'error'},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['Paseo 0.16.2 archived initializing',{status:'initializing'},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['Paseo 0.16.2 archived unknown status',{status:'unrecognized'},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['Paseo 0.16.2 archived idle with terminal present',{status:'idle',liveTerminal:true},'TERMINAL_STILL_PRESENT'],
  ['Paseo 0.16.2 archived idle with live run PID',{status:'idle',relatedPid:process.pid},'RELATED_PROCESS_LIVE'],
  ['agent still open',{status:'running'},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['agent not archived',{archived:false},'AGENT_NOT_CLOSED_ARCHIVED'],
  ['terminal present',{liveTerminal:true},'TERMINAL_STILL_PRESENT'],
  ['run PID present',{relatedPid:process.pid},'RELATED_PROCESS_LIVE'],
  ['native receipt unresolved',{receipt:'unknown'},'NATIVE_RUN_SEND_UNRESOLVED'],
  ['native receipt in flight',{receipt:'in-flight'},'NATIVE_RUN_SEND_UNRESOLVED'],
  ['MCP unresolved',{receipt:'unknown',channel:'mcp'},'NATIVE_RUN_SEND_UNRESOLVED'],
  ['MCP in flight',{receipt:'in-flight',channel:'mcp'},'NATIVE_RUN_SEND_UNRESOLVED']
])test(label+' leaves the record and receipt byte-identical',async t=>{
  const {s,evidence}=setup(t,input), original=tree(s.registry);
  const result=await converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)});
  assert.equal(result.ok,false);
  assert.equal(result.skipped[0].code,code);
  assert.deepEqual(tree(s.registry),original);
});

for(const [label,input,mutate,code] of [
  ['old',{age:7200001},()=>{},'ARCHIVE_EVIDENCE_EXPIRED'],
  ['altered',{},file=>fs.appendFileSync(file,' '),'ARCHIVE_EVIDENCE_HASH'],
  ['missing',{},file=>fs.unlinkSync(file),'ARCHIVE_EVIDENCE_MISSING']
])test(label+' capture fails before any change',async t=>{
  const {s,evidence,agent}=setup(t,input), original=tree(s.registry);
  mutate(agent);
  await assert.rejects(converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)}),{code});
  assert.deepEqual(tree(s.registry),original);
});

test('a live ordinary lock refuses maintenance without moving the lock',async t=>{
  const {s,evidence}=setup(t,{lockPid:process.pid}), original=tree(s.registry);
  await assert.rejects(converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)}),{code:'LIVE_COORDINATOR_LOCK'});
  assert.deepEqual(tree(s.registry),original);
});

const convergeModule = new URL('./converge-archived.mjs',import.meta.url).href;

import {spawnSync} from 'node:child_process';



test('a fault following replacements restores every original file and unchanged receipts', async t => {
  const {s,evidence,managed,receiptFile}=setup(t,{lockPid:999999});
  const original=tree(s.registry);
  const target=path.join(s.registry,'interactions',runId,'x.answer');
  const unlink=fs.unlinkSync;
  const fault=Object.assign(new Error('injected write fault'),{code:'EIO'});
  fs.unlinkSync=function(file,...args) {
    if (file===target) throw fault;
    return unlink.call(this,file,...args);
  };
  try { await assert.rejects(converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)}),{code:'EIO'}); }
  finally { fs.unlinkSync=unlink; }
  const base=path.join(s.evidence,'archived-convergence');
  const manifest=path.join(base,fs.readdirSync(base)[0],'transaction.json');
  assert.equal(get(manifest).status,'prepared');
  assert.equal(get(managed).state,'archived');
  assert.equal(fs.existsSync(target),true);
  assert.equal(shaFile(receiptFile),original['native-send-receipts/'+sid+'/'+path.basename(receiptFile)]);
  assert.notDeepEqual(tree(s.registry),original);
  assert.equal((await restore(s,manifest,options)).ok,true);
  assert.deepEqual(tree(s.registry),original);
});

test('hard interruption restores the entire registry file hash map', async t => {
  const {s,evidence,managed}=setup(t,{lockPid:999999});
  const original=tree(s.registry);
  const target=path.join(s.registry,'interactions',runId,'x.answer');
  const childPath=path.join(s.home,'interrupt-child.mjs');
  fs.writeFileSync(childPath,`
    import fs from 'node:fs';
    import {converge} from ${JSON.stringify(convergeModule)};
    import {createHash} from 'node:crypto';
    const [spec,proof,target]=process.argv.slice(2);
    const unlink=fs.unlinkSync;
    fs.unlinkSync=function(file,...args) {
      if (file===target) process.exit(73);
      return unlink.call(this,file,...args);
    };
    await converge(JSON.parse(spec),proof,{expectedEvidenceSha256:createHash("sha256").update(fs.readFileSync(proof)).digest("hex"),rehearsal:true,existingServerNames:[],boundaries:{inventory:()=>[],ports:()=>({listening:[],reserved:[]})}});
  `);
  const child=spawnSync(process.execPath,[childPath,JSON.stringify(s),evidence,target],{encoding:'utf8',timeout:30000,windowsHide:true});
  assert.equal(child.status,73,child.stderr || String(child.error ?? ''));
  const base=path.join(s.evidence,'archived-convergence');
  const manifest=path.join(base,fs.readdirSync(base)[0],'transaction.json');
  assert.equal(get(manifest).status,'prepared');
  assert.equal(get(managed).state,'archived');
  assert.equal(fs.existsSync(target),true);
  assert.equal((await restore(s,manifest,options)).ok,true);
  const actual=tree(s.registry);
  console.log('hard-interruption restore extra file paths', Object.keys(actual).filter(file=>!(file in original)));
  assert.deepEqual(Object.keys(actual).filter(file=>!(file in original)),[]);
  assert.deepEqual(actual,original);
});

test('a live PTY referenced by an inconsistent binding is not archived', async t => {
  const {s,evidence}=setup(t);
  const file=path.join(s.registry,'bindings.json'), bindings=get(file);
  const other='pty-other';
  bindings.bindings[other]={agentId,runId,managed:true,archived:false};
  put(file,bindings);
  const list=put(path.join(path.dirname(evidence),'terminals.json'),[{id:other}]);
  put(evidence,{...get(evidence),terminalsSha256:shaFile(list)});
  const original=tree(s.registry);
  const result=await converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)});
  console.log('inconsistent-binding result',result.ok,result.skipped, 'live binding archived',get(file).bindings[other].archived);
  assert.equal(get(file).bindings[other].archived,false);
  assert.deepEqual(tree(s.registry),original);
});

test('successful offline settlement clears the product stop-wait flag and writes its archive marker', async t => {
  const {s,evidence,managed}=setup(t);
  put(managed,{...get(managed),stopWait:{attemptId:'fixture',rpcMethod:'tools/call',since:'2025-01-01T00:00:00Z'}});
  const fixtureQueue={v:1,terminalId,runId,entries:[{id:'waiting',state:'queued',source:'human',
    body:'queued fixture',display:'queued fixture',createdAt:Date.now()}],recordMap:{},rate:{events:[],pausedUntil:0}};
  const queue=put(path.join(s.registry,'delivery',runId+'.json'),fixtureQueue);
  const onlineRoot=path.join(s.home,'queue-reference');
  const onlineFile=put(path.join(onlineRoot,'delivery',runId+'.json'),fixtureQueue);
  await new ManagedOwner({directory:onlineRoot,runtime:{},log:()=>{}}).stop(null,get(managed),[]);
  const original=tree(s.registry);
  const result=await converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)});
  assert.equal(result.ok,true);
  const marker=path.join(s.registry,'terminal-writes',terminalId+'.archive');
  console.log('product-state parity', {stopWaitPresent:Object.hasOwn(get(managed),'stopWait'),archiveMarkerPresent:fs.existsSync(marker)});
  assert.deepEqual([Object.hasOwn(get(managed),'stopWait'), fs.existsSync(marker)],[false,true]);
  const queueState=file=>{
    const saved=get(file);
    for(const item of saved.entries) delete item.finishedAt;
    return saved;
  };
  assert.deepEqual(queueState(queue),queueState(onlineFile));
  assert.equal(get(queue).entries[0].state,'cancelled');
  assert.equal((await restore(s,result.manifest,options)).ok,true);
  assert.deepEqual(tree(s.registry),original);
});

test('rewriting capture timestamp after the cycle recorded the SHA is refused',async t=>{
  const {s,evidence}=setup(t,{age:7200001});
  const expectedEvidenceSha256=shaFile(evidence);
  put(evidence,{...get(evidence),capturedAt:new Date().toISOString()});
  const original=tree(s.registry);
  await assert.rejects(converge(s,evidence,{...options,expectedEvidenceSha256}),{code:'ARCHIVE_EVIDENCE_BINDING'});
  assert.deepEqual(tree(s.registry),original);
});

test('a backup write failure can prove preparation did not change any registry byte',async t=>{
  const {s,evidence}=setup(t,{lockPid:999999});
  const original=tree(s.registry), realWrite=fs.writeFileSync;
  fs.writeFileSync=function(file,...args){
    if(typeof file==='string'&&file.includes(path.sep+'objects'+path.sep))throw Object.assign(Error('fixture'),{code:'EIO'});
    return realWrite.call(this,file,...args);
  };
  try { await assert.rejects(converge(s,evidence,{...options,expectedEvidenceSha256:shaFile(evidence)}),{code:'EIO'}); }
  finally{fs.writeFileSync=realWrite;}
  const tool=await import('./converge-archived.mjs');
  assert.equal(typeof tool.restorePreparation,'function','missing recoverable preparation path');
  assert.equal((await tool.restorePreparation(s,options)).untouched,true);
  assert.deepEqual(tree(s.registry),original);
});
