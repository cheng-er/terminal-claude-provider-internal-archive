import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {converge, restore} from './converge-archived.mjs';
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
  assert.equal((await converge(s,evidence,{...options,dryRun:true})).ok,true);
  assert.deepEqual(tree(s.registry),original);
  const applied=await converge(s,evidence,options);
  assert.equal(applied.ok,true);
  assert.equal(get(managed).state,'archived');
  assert.equal(get(path.join(s.registry,terminalId+'.json')).ended,true);
  assert.equal(shaFile(receiptFile),original['native-send-receipts/'+sid+'/'+path.basename(receiptFile)]);
  assert.equal((await preflight(s,options)).ok,true);
  assert.equal(Object.keys(tree(s.registry)).filter(file=>file.startsWith('coordinator.lock.stale-')).length,1);
  assert.equal((await restore(s,applied.manifest,options)).ok,true);
  assert.deepEqual(tree(s.registry),original);
});

for(const [label,input,code] of [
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
  const result=await converge(s,evidence,options);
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
  await assert.rejects(converge(s,evidence,options),{code});
  assert.deepEqual(tree(s.registry),original);
});

test('a live ordinary lock refuses maintenance without moving the lock',async t=>{
  const {s,evidence}=setup(t,{lockPid:process.pid}), original=tree(s.registry);
  await assert.rejects(converge(s,evidence,options),{code:'LIVE_COORDINATOR_LOCK'});
  assert.deepEqual(tree(s.registry),original);
});
