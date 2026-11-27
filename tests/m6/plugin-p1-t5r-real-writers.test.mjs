import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {noLinks,preflight,preview,rollback,tree} from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {rollbackProjectionIO} from '../../deploy/rollback-projection.mjs';
import {fixture,options} from '../../deploy/test-support.mjs';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';

const at='2026-11-20T00:00:00.000Z';
const encode=value=>JSON.stringify(value,null,2)+'\n';
const readBytes=file=>{try{return fs.readFileSync(file);}catch(error){if(error.code==='ENOENT')return null;throw error;}};
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const payload=sid=>({version:1,data:{sessionId:sid}});

function put(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:encode(value));
}

async function createHarness(t){
  const s=fixture(t);
  assert.equal((await preflight(s,options)).ok,true);
  const reviewed=await preview(s,options);
  const projectWs='wks_project', backgroundWs='wks_background';
  const runtime={
    hiddenTerminal:true,
    managedEnabled:true,
    url:'ws://127.0.0.1:29660/ws',
    hookPort:28468,
    claudePath:process.execPath,
    paseoCli:{program:process.execPath,args:[]},
    nativeMcpPrivateRoot:s.privateRoot
  };
  const registry=name=>path.join(s.registry,name);
  const agentFile=id=>path.join(s.home,'.paseo','agents','project',id+'.json');
  const agents=new Map();
  let terminals=[], ptySeq=0;
  const ledgerFile=registry('bindings.json');
  const state={v:1,bindings:{}};
  const save=()=>atomicJson(ledgerFile,state);
  const client={
    isConnected:true,
    fetchAgent:async({agentId})=>({agent:agents.get(agentId)??null}),
    createWorkspace:async()=>({workspace:{id:backgroundWs}}),
    createTerminal:async(_cwd,name,_opts,{workspaceId})=>{
      const id='pty-'+(++ptySeq);
      terminals.push({id,name,workspaceId});
      return {terminal:{id,name,workspaceId}};
    },
    renameTerminal:async()=>({}),
    listTerminals:async()=>({terminals:[...terminals]}),
    killTerminal:async id=>{
      terminals=terminals.filter(row=>row.id!==id);
      return {};
    }
  };
  const owner=new ManagedOwner({directory:s.registry,runtime,log(){}});
  t.after(()=>owner.drain());

  async function hookEvent(binding,hookEventName,sessionId,transcriptPath,extra={}){
    const input=JSON.stringify({
      hook_event_name:hookEventName,
      session_id:sessionId,
      cwd:s.home,
      transcript_path:transcriptPath,
      ...extra
    });
    const env={
      PASEO_TERMINAL_ID:binding.terminalId,
      PASEO_WORKSPACE_ID:binding.terminalWorkspaceId??binding.workspaceId,
      TERMINAL_MIRROR_REGISTRY:s.registry,
      TERMINAL_CHAT_MANAGED_SESSION:binding.acpSessionId,
      TERMINAL_CHAT_MANAGED_AGENT:binding.agentId,
      TERMINAL_CHAT_MANAGED_RUN:binding.runId,
      TERMINAL_CHAT_LAUNCH_CWD:s.home,
      TERMINAL_CHAT_MANAGED_FRESH:binding.freshSession?'1':''
    };
    const out=await register(input,env);
    assert.equal(out.written||out.staged,true,JSON.stringify({hookEventName,out}));
  }

  function writeLaunchExit(binding,pid){
    put(registry('launch/'+binding.runId+'.started.json'),{
      runId:binding.runId,agentId:binding.agentId,terminalId:binding.terminalId,
      pid,createdAt:'134123456789000000'
    });
    put(registry('launch/'+binding.runId+'.exit.json'),{
      runId:binding.runId,agentId:binding.agentId,pid,code:0,exitedAt:at
    });
  }

  async function startSession({agentId,sid,resumeRequest,claudeSessionId=randomUUID()}){
    const directMcp=prepareDirectOpen(s.privateRoot,sid,{
      url:'http://127.0.0.1:29660/mcp/agents?callerAgentId='+agentId,headers:{}
    });
    const agentRecord={
      id:agentId,provider:'terminal-claude',workspaceId:projectWs,cwd:s.home,
      createdAt:at,updatedAt:at,title:'Hidden '+agentId,
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload(sid)),
        metadata:{retained:{tag:agentId},pluginProviderPersistence:payload(sid)}
      }
    };
    agents.set(agentId,agentRecord);
    put(agentFile(agentId),agentRecord);
    await atomicJson(registry('intents/'+sid+'.json'),{
      agentId,acpSessionId:sid,cwd:s.home,activateRequest:randomUUID(),
      ...(resumeRequest?{resumeRequest}:{}),
      pendingOptions:defaults(),directMcp,
      daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:projectWs,PASEO_AGENT_CWD:s.home}
    });
    await owner.tick(client,terminals,state,save);
    let binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'starting');
    assert.equal(binding.workspaceId,projectWs);
    assert.equal(binding.terminalWorkspaceId,backgroundWs);
    const transcriptPath=path.join(s.home,claudeSessionId+'.jsonl');
    put(transcriptPath,'{"type":"system"}\n');
    await hookEvent(binding,'SessionStart',claudeSessionId,transcriptPath,{source:binding.freshSession?'startup':'resume'});
    await owner.tick(client,terminals,state,save);
    binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'running');
    assert.equal(state.bindings[binding.terminalId].workspaceId,projectWs);
    assert.equal(state.bindings[binding.terminalId].archived,false);
    assert.equal(state.bindings[binding.terminalId].acpSessionId,undefined);
    return {agentId,sid,binding,claudeSessionId,transcriptPath,agentRecord};
  }

  async function stopRunningSession(session,{archive=false,pid=20001,sendSessionEnd=true}={}){
    if(sendSessionEnd)await hookEvent(session.binding,'SessionEnd',session.claudeSessionId,session.transcriptPath,{reason:'prompt_input_exit'});
    writeLaunchExit(session.binding,pid);
    if(archive){
      session.agentRecord.archivedAt=at;
      put(agentFile(session.agentId),session.agentRecord);
    }else{
      terminals=terminals.filter(row=>row.id!==session.binding.terminalId);
    }
    await owner.tick(client,terminals,state,save);
    if(owner.stops.has(session.sid))await owner.stops.get(session.sid);
    const binding=readJson(registry('managed/'+session.sid+'.json'));
    assert.equal(binding.state,archive?'archived':'stopped');
    assert.equal(state.bindings[binding.terminalId].archived,true);
    session.binding=binding;
    return session;
  }

  async function seedRecoveryMissing({agentId,sid}){
    const agentRecord={
      id:agentId,provider:'terminal-claude',workspaceId:projectWs,cwd:s.home,
      createdAt:at,updatedAt:at,title:'Missing '+agentId,
      persistence:{
        provider:'terminal-claude',
        sessionId:'plugin:'+JSON.stringify(payload(sid)),
        metadata:{retained:{tag:agentId},pluginProviderPersistence:payload(sid)}
      }
    };
    agents.set(agentId,agentRecord);
    put(agentFile(agentId),agentRecord);
    await atomicJson(registry('intents/'+sid+'.json'),{
      agentId,acpSessionId:sid,cwd:s.home,activateRequest:randomUUID(),
      recoveryRequired:true,pendingOptions:defaults(),
      daemonEnv:{PASEO_AGENT_ID:agentId,PASEO_WORKSPACE_ID:projectWs,PASEO_AGENT_CWD:s.home}
    });
    await owner.tick(client,terminals,state,save);
    const binding=readJson(registry('managed/'+sid+'.json'));
    assert.equal(binding.state,'recovery-missing');
    assert.equal(binding.terminalId,undefined);
    assert.equal(binding.runId,undefined);
    return {agentId,sid,binding,agentRecord};
  }

  function sealTransaction(){
    const originalRegistry=tree(s.registry);
    for(const [name,digest] of Object.entries(originalRegistry)){
      const object=path.join(s.backup,'objects',digest+'.bin');
      if(!fs.existsSync(object))put(object,fs.readFileSync(registry(name)));
    }
    const journal=path.join(s.evidence,'transaction.json');
    put(journal,{
      version:1,phase:'apply',status:'applied',
      transactionId:'e59e51df-6a25-4518-b3dd-da84f65645ca',
      specHash:sha(encode(s)),reviewHash:reviewed.reviewHash,maintenanceIdentity:reviewed.maintenanceIdentity,
      ops:[],originalInstall:tree(s.install),originalRegistry
    });
    return journal;
  }

  function planDirect(){
    return rollbackProjectionIO(s,{noLinks,read:readBytes,write(){throw Error('unexpected write');}}).plan();
  }

  return {
    s,projectWs,backgroundWs,owner,state,save,registry,agentFile,ledgerFile,
    startSession,stopRunningSession,seedRecoveryMissing,sealTransaction,planDirect,
    preview:()=>rollback(s,options),
    apply:review=>rollback(s,{...options,apply:true,reviewHash:review.reviewHash})
  };
}

function assertOldReaderCompatible(h,agentId,sid,terminalId,runId){
  const agent=readJson(h.agentFile(agentId));
  assert.equal(agent.persistence.sessionId,sid);
  assert.equal(agent.persistence.nativeHandle,sid);
  assert.equal(terminalSessionId(agent.persistence),sid);
  assert.deepEqual(agent.persistence.metadata,{retained:{tag:agentId},pluginProviderPersistence:payload(sid)});
  const ledger=readJson(h.ledgerFile);
  const row=ledger.bindings[terminalId];
  assert.equal(row.agentId,agentId);
  assert.equal(row.acpSessionId,sid);
  assert.equal(row.runId,runId);
  assert.equal(row.managed,true);
  assert.equal(row.archived,true);
  assert.equal(row.workspaceId,h.projectWs);
  const m=readJson(h.registry('managed/'+sid+'.json'));
  assert.equal(h.owner.matchesIntent(ledger,{agentId,acpSessionId:sid},sid+'.json',m),true);
  const retiredMirror=[...Object.values(ledger.bindings),...(ledger.history??[])].some(
    entry=>entry&&entry.managed!==true&&(entry.agentId===agentId||entry.acpSessionId===sid));
  assert.equal(retiredMirror,false);
}

test('hidden terminal run with distinct terminal and project workspaces projects cleanly and stays old-reader compatible',async t=>{
  for(const missingBinding of [false,true]){
    await t.test(missingBinding?'synthesizes missing binding with project workspace':'updates existing binding',async st=>{
      const h=await createHarness(st);
      const session=await h.startSession({agentId:'agent-hidden',sid:'terminal-hidden'});
      await h.stopRunningSession(session,{archive:true,pid:20010});
      if(missingBinding){
        delete h.state.bindings[session.binding.terminalId];
        await h.save();
      }
      const reg=readJson(h.registry('runs/'+session.binding.runId+'.json'));
      assert.equal(reg.workspaceId,h.backgroundWs);
      assert.equal(session.binding.workspaceId,h.projectWs);
      assert.equal(session.binding.terminalWorkspaceId,h.backgroundWs);
      h.sealTransaction();
      const draft=await h.preview();
      assert.equal((await h.apply(draft)).ok,true);
      assertOldReaderCompatible(h,session.agentId,session.sid,session.binding.terminalId,session.binding.runId);
      assert.equal(h.planDirect().changes.length,0);
      assert.equal((await h.preview()).alreadyRolledBack,true);
    });
  }
});

test('restarted agent with archived old epoch binding projects current binding and keeps old binding bytes identical',async t=>{
  const h=await createHarness(t);
  const agentId='agent-restarted', sid='terminal-restarted';
  const epoch1=await h.startSession({agentId,sid});
  const oldTerminalId=epoch1.binding.terminalId, oldRunId=epoch1.binding.runId;
  await h.stopRunningSession(epoch1,{archive:false,pid:20021});
  const epoch2=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:epoch1.claudeSessionId});
  assert.equal(epoch2.binding.epoch,2);
  assert.notEqual(epoch2.binding.terminalId,oldTerminalId);
  assert.notEqual(epoch2.binding.runId,oldRunId);
  await h.stopRunningSession(epoch2,{archive:true,pid:20022});
  const ledgerBefore=fs.readFileSync(h.ledgerFile,'utf8');
  const oldKeyPrefix=JSON.stringify(oldTerminalId)+':';
  const oldRowBefore=JSON.stringify(readJson(h.ledgerFile).bindings[oldTerminalId]);
  assert.ok(ledgerBefore.includes(oldKeyPrefix+oldRowBefore));
  h.sealTransaction();
  const draft=await h.preview();
  assert.equal((await h.apply(draft)).ok,true);
  const ledgerAfter=fs.readFileSync(h.ledgerFile,'utf8');
  assert.ok(ledgerAfter.includes(oldKeyPrefix+oldRowBefore),'old epoch binding bytes must stay untouched');
  assert.deepEqual(readJson(h.ledgerFile).bindings[oldTerminalId],JSON.parse(oldRowBefore));
  assertOldReaderCompatible(h,agentId,sid,epoch2.binding.terminalId,epoch2.binding.runId);
  const afterRegistry=tree(h.s.registry), afterAgents=tree(path.join(h.s.home,'.paseo','agents'));
  assert.equal(h.planDirect().changes.length,0);
  assert.equal((await h.preview()).alreadyRolledBack,true);
  assert.deepEqual(tree(h.s.registry),afterRegistry);
  assert.deepEqual(tree(path.join(h.s.home,'.paseo','agents')),afterAgents);
});

test('stopped agent projects cleanly with archived matching real writer and idempotent second run',async t=>{
  const h=await createHarness(t);
  const session=await h.startSession({agentId:'agent-stopped',sid:'terminal-stopped'});
  await h.stopRunningSession(session,{archive:false,pid:20030});
  assert.equal(session.binding.state,'stopped');
  assert.equal(readJson(h.ledgerFile).bindings[session.binding.terminalId].archived,true);
  h.sealTransaction();
  const draft=await h.preview();
  assert.equal((await h.apply(draft)).ok,true);
  assertOldReaderCompatible(h,session.agentId,session.sid,session.binding.terminalId,session.binding.runId);
  const afterRegistry=tree(h.s.registry), afterAgents=tree(path.join(h.s.home,'.paseo','agents'));
  assert.equal(h.planDirect().changes.length,0);
  assert.equal((await h.preview()).alreadyRolledBack,true);
  assert.deepEqual(tree(h.s.registry),afterRegistry);
  assert.deepEqual(tree(path.join(h.s.home,'.paseo','agents')),afterAgents);
});

test('rejects ambiguous multiple bindings when two bindings are unarchived or current cannot be identified',async t=>{
  for(const mode of ['two-unarchived','two-archived-none-current']){
    await t.test(mode,async st=>{
      const h=await createHarness(st);
      const agentId='agent-ambiguous', sid='terminal-ambiguous';
      const epoch1=await h.startSession({agentId,sid});
      const oldTerminalId=epoch1.binding.terminalId;
      await h.stopRunningSession(epoch1,{archive:false,pid:20041});
      const epoch2=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:epoch1.claudeSessionId});
      await h.stopRunningSession(epoch2,{archive:true,pid:20042});
      if(mode==='two-unarchived'){
        h.state.bindings[oldTerminalId].archived=false;
        h.state.bindings[epoch2.binding.terminalId].archived=false;
        await h.save();
      }else{
        h.state.bindings[epoch2.binding.terminalId].runId='run-unmatched';
        await h.save();
      }
      assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
    });
  }
});

test('rejects run registration whose workspaceId differs from terminalWorkspaceId',async t=>{
  for(const missingBinding of [false,true]){
    await t.test(missingBinding?'without existing binding':'with existing binding',async st=>{
      const h=await createHarness(st);
      const session=await h.startSession({agentId:'agent-ws-bad',sid:'terminal-ws-bad'});
      await h.stopRunningSession(session,{archive:true,pid:20050});
      if(missingBinding){
        delete h.state.bindings[session.binding.terminalId];
        await h.save();
      }
      for(const file of ['runs/'+session.binding.runId+'.json',session.binding.terminalId+'.json']){
        const row=readJson(h.registry(file));
        put(h.registry(file),{...row,workspaceId:h.projectWs});
      }
      assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
    });
  }
});

test('keeps all four non-relaxable conflict rules strictly enforced',async t=>{
  for(const stateName of ['running','start-failed','recovery-missing']){
    await t.test('managed state '+stateName+' conflicts',async st=>{
      const h=await createHarness(st);
      const session=await h.startSession({agentId:'agent-state',sid:'terminal-state'});
      await h.stopRunningSession(session,{archive:true,pid:20060});
      put(h.registry('managed/'+session.sid+'.json'),{...session.binding,state:stateName});
      assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
    });
  }

  for(const runMode of ['ended-false','missing-run']){
    await t.test('run registration '+runMode+' conflicts',async st=>{
      const h=await createHarness(st);
      const session=await h.startSession({agentId:'agent-run',sid:'terminal-run'});
      await h.stopRunningSession(session,{archive:true,pid:20061});
      const runFile=h.registry('runs/'+session.binding.runId+'.json');
      const termFile=h.registry(session.binding.terminalId+'.json');
      if(runMode==='ended-false'){
        for(const file of [runFile,termFile])put(file,{...readJson(file),ended:false});
      }else{
        await fsp.unlink(runFile);
      }
      assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
    });
  }

  await t.test('agent with neither managed record nor any binding conflicts',async st=>{
    const h=await createHarness(st);
    const session=await h.startSession({agentId:'agent-orphan',sid:'terminal-orphan'});
    await h.stopRunningSession(session,{archive:true,pid:20062});
    await fsp.unlink(h.registry('managed/'+session.sid+'.json'));
    delete h.state.bindings[session.binding.terminalId];
    await h.save();
    assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
  });

  for(const badField of ['terminalId','runId']){
    await t.test('invalid '+badField+' format conflicts',async st=>{
      const h=await createHarness(st);
      const session=await h.startSession({agentId:'agent-badid',sid:'terminal-badid'});
      await h.stopRunningSession(session,{archive:true,pid:20063});
      put(h.registry('managed/'+session.sid+'.json'),{...session.binding,[badField]:'../bad/id'});
      assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
    });
  }
});

test('isolated negative cases guard rule 1 state check, current-row identification, and old-epoch archived requirement',async t=>{
  for(const stateName of ['running','start-failed','recovery-missing']){
    await t.test('rule 1 isolated: managed state '+stateName+' with matching unarchived binding conflicts',async st=>{
      const h=await createHarness(st);
      const session=await h.startSession({agentId:'agent-iso-r1',sid:'terminal-iso-r1'});
      await h.stopRunningSession(session,{archive:true,pid:20101});
      put(h.registry('managed/'+session.sid+'.json'),{...session.binding,state:stateName});
      h.state.bindings[session.binding.terminalId].archived=false;
      await h.save();
      assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
    });
  }

  await t.test('multi-binding isolated: current row missing with two archived old epochs conflicts',async st=>{
    const h=await createHarness(st);
    const agentId='agent-iso-cur', sid='terminal-iso-cur';
    const e1=await h.startSession({agentId,sid});
    await h.stopRunningSession(e1,{archive:false,pid:20111});
    const e2=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:false,pid:20112});
    const e3=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e3,{archive:true,pid:20113});
    assert.equal(e3.binding.epoch,3);
    delete h.state.bindings[e3.binding.terminalId];
    await h.save();
    assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
  });

  await t.test('multi-binding isolated: valid current row with one unarchived old epoch conflicts',async st=>{
    const h=await createHarness(st);
    const agentId='agent-iso-old', sid='terminal-iso-old';
    const e1=await h.startSession({agentId,sid});
    const oldTerminalId=e1.binding.terminalId;
    await h.stopRunningSession(e1,{archive:false,pid:20121});
    const e2=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:20122});
    h.state.bindings[oldTerminalId].archived=false;
    await h.save();
    assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
  });
});

test('old epoch run with ended false passes with old bytes intact while current run ended false conflicts',async t=>{
  await t.test('old epoch run ended false is accepted and left byte-identical',async st=>{
    const h=await createHarness(st);
    const agentId='agent-u1-old', sid='terminal-u1-old';
    const e1=await h.startSession({agentId,sid});
    const oldTerminalId=e1.binding.terminalId, oldRunId=e1.binding.runId;
    await h.stopRunningSession(e1,{archive:false,pid:20131,sendSessionEnd:false});
    assert.equal(readJson(h.registry('runs/'+oldRunId+'.json')).ended,false);
    assert.equal(readJson(h.registry(oldTerminalId+'.json')).ended,false);
    const e2=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:20132,sendSessionEnd:true});
    assert.equal(readJson(h.registry('runs/'+e2.binding.runId+'.json')).ended,true);
    const ledgerBefore=fs.readFileSync(h.ledgerFile,'utf8');
    const oldKeyPrefix=JSON.stringify(oldTerminalId)+':';
    const oldRowBefore=JSON.stringify(readJson(h.ledgerFile).bindings[oldTerminalId]);
    assert.ok(ledgerBefore.includes(oldKeyPrefix+oldRowBefore));
    const oldRunBytesBefore=fs.readFileSync(h.registry('runs/'+oldRunId+'.json'));
    h.sealTransaction();
    const draft=await h.preview();
    assert.equal((await h.apply(draft)).ok,true);
    assert.ok(fs.readFileSync(h.ledgerFile,'utf8').includes(oldKeyPrefix+oldRowBefore));
    assert.deepEqual(fs.readFileSync(h.registry('runs/'+oldRunId+'.json')),oldRunBytesBefore);
    assertOldReaderCompatible(h,agentId,sid,e2.binding.terminalId,e2.binding.runId);
    assert.equal(h.planDirect().changes.length,0);
  });

  await t.test('current epoch run ended false still conflicts even with archived old epoch',async st=>{
    const h=await createHarness(st);
    const agentId='agent-u1-cur', sid='terminal-u1-cur';
    const e1=await h.startSession({agentId,sid});
    await h.stopRunningSession(e1,{archive:false,pid:20141,sendSessionEnd:true});
    const e2=await h.startSession({agentId,sid,resumeRequest:randomUUID(),claudeSessionId:e1.claudeSessionId});
    await h.stopRunningSession(e2,{archive:true,pid:20142,sendSessionEnd:false});
    assert.equal(readJson(h.registry('runs/'+e2.binding.runId+'.json')).ended,false);
    assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
  });
});

test('real recovery-missing record without terminalId, runId, or bindings throws ROLLBACK_PROJECTION_CONFLICT',async t=>{
  const h=await createHarness(t);
  await h.seedRecoveryMissing({agentId:'agent-m4',sid:'terminal-m4'});
  assert.deepEqual(h.state.bindings,{});
  assert.throws(()=>h.planDirect(),{code:'ROLLBACK_PROJECTION_CONFLICT'});
});
