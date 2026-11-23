import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {noLinks,registryGate,tree,visitTree} from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {rollbackProjectionIO} from '../../deploy/rollback-projection.mjs';
import {fixture} from '../../deploy/test-support.mjs';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';

const at='2026-11-20T00:00:00.000Z';
const encode=value=>JSON.stringify(value,null,2)+'\n';
const readJson=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const payload=sid=>({version:1,data:{sessionId:sid}});

function put(file,value){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,typeof value==='string'||Buffer.isBuffer(value)?value:encode(value));
}


import {loadObject, readOrdinary} from '../../deploy/plugin-migration-data.mjs';
import {migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationAgentsRoot} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {pluginRollbackActionFactory} from '../../deploy/plugin-migration-rollback-plugin.mjs';
import {legacyHistoryInput} from './plugin-p1-mg3c-world.mjs';
import {blankInventory, createFakeDeps, createFakePaseo, seedCoordinator} from './plugin-p1-mg4-world.mjs';

function createHarness(t){
  const s=fixture(t);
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

  return {s, projectWs, owner, registry, agentFile, ledgerFile, startSession, stopRunningSession};
}

function assertOldReaderCompatible(h,agentId,sid,terminalId,runId,expectedRow){
  const agent=readJson(h.agentFile(agentId));
  assert.equal(agent.persistence.sessionId,sid);
  assert.equal(agent.persistence.nativeHandle,sid);
  assert.equal(terminalSessionId(agent.persistence),sid);
  assert.deepEqual(agent.persistence.metadata,{retained:{tag:agentId},pluginProviderPersistence:payload(sid)});
  const ledger=readJson(h.ledgerFile);
  const row=ledger.bindings[terminalId];
  assert.equal(row.agentId,agentId);
  assert.deepEqual(row,expectedRow);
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

function setup(t, running = false) {
  const h = createHarness(t);
  const home = path.join(h.s.home, '.paseo');
  const rollbackArtifact = {path: path.join(h.s.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')};
  put(rollbackArtifact.path, 'backup');
  const spec = validateMigrationSpec({
    ...h.s, home, config: path.join(home, 'config.json'), operation: 'migrate-plugin',
    stateRoot: h.s.state, protectedPaths: [h.s.registry], rollbackArtifact,
    commit: 'a'.repeat(40), remote: 'https://example.org/plugin.git', pluginPath: 'stage/terminal-chat',
    liveDirectoryPlugin: path.join(h.s.install, 'provider'), legacyHistory: legacyHistoryInput(h.s)
  });
  const paseo = createFakePaseo(spec, {running});
  const {deps, world} = createFakeDeps(spec, paseo);
  deps.registryGate = async input => {
    assert.equal(input, spec);
    const {gate, active} = await registryGate(input, spec.source);
    return {active, safe: gate.safe === true};
  };
  const context = {spec, deps, tx: null};
  const step = pluginRollbackActionFactory('project-sessions', context);
  return {...h, ...context, step, paseo, world};
}

const roundTrip = value => JSON.parse(JSON.stringify(value));
const verifyOk = {ok: true, code: null};

function readProjection(spec, extra = {}) {
  return rollbackProjectionIO(spec, {noLinks, read: readOrdinary, write() {
    assert.fail('unexpected projection write');
  }, ...extra});
}

async function archive(h, number = 1) {
  const session = await h.startSession({agentId: 'agent-' + number, sid: 'terminal-' + number});
  return h.stopRunningSession(session, {archive: true, pid: 20000 + number});
}

async function planFor(h) {
  const plan = await h.step.plan();
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.equal(plan.digest, migrationReviewHash(plan.summary));
  return roundTrip(plan);
}

function assertCompatible(h, session, expectedRow) {
  assertOldReaderCompatible(h, session.agentId, session.sid, session.binding.terminalId, session.binding.runId, expectedRow);
}

test('B3 projection defaults to the user home and accepts an explicit Paseo agents root', async t => {
  const h = setup(t);
  const session = await archive(h);
  const old = readProjection(h.s).plan();
  const custom = readProjection(h.spec, {agentsRoot: migrationAgentsRoot(h.spec)}).plan();
  assert.deepEqual(custom, old);
  assert.equal(custom.agents['agent/project/' + session.agentId + '.json'], sha(fs.readFileSync(h.agentFile(session.agentId))));
  assert.equal(custom.changes.length, 2);
});

test('B21 plan and apply rethrow daemon pauses for each action', async t => {
  const h = setup(t, true);
  const pauses = [
    ['project-sessions', 'MIGRATION_DAEMON_RUNNING'],
    ['undo-install-git-plugin', 'MIGRATION_DAEMON_NOT_RUNNING'],
    ['reinstall-directory-plugin', 'MIGRATION_DAEMON_NOT_RUNNING'],
    ['undo-disable-old-plugin', 'MIGRATION_DAEMON_NOT_RUNNING']
  ];
  for (const [id, pause] of pauses) {
    h.paseo.state.running = id === 'project-sessions';
    const step = pluginRollbackActionFactory(id, h);
    for (const method of ['plan', 'apply']) {
      await assert.rejects(step[method](), error =>
        error.message === 'MIGRATION_DAEMON_STATE' && error.pause === pause && !Object.hasOwn(error, 'code'));
    }
  }
});

test('B22 projects an archived session for the r7b reader without changing its managed record', async t => {
  const h = setup(t);
  const session = await archive(h);
  const managed = h.registry('managed/' + session.sid + '.json');
  const before = fs.readFileSync(managed);
  const ledgerBefore = fs.readFileSync(h.ledgerFile);
  const rowBefore = readJson(h.ledgerFile).bindings[session.binding.terminalId];
  const plan = await planFor(h);
  assert.deepEqual(plan.summary.changes.map(change => change.key), ['agent/project/' + session.agentId + '.json']);
  assert.equal(plan.summary.changes.some(change => change.key === 'bindings.json'), false);
  assert.equal((await h.step.apply(plan)).ok, true);
  assert.deepEqual(await h.step.verify(plan), verifyOk);
  assert.deepEqual(fs.readFileSync(h.ledgerFile), ledgerBefore);
  assertCompatible(h, session, rowBefore);
  assert.deepEqual(fs.readFileSync(managed), before);
  assert.deepEqual(readProjection(h.spec, {agentsRoot: migrationAgentsRoot(h.spec), preserveExistingBinding: true}).plan().changes, []);
});

test('B23 the gate blocks a running session before checking its unresolved receipt', async t => {
  const h = setup(t);
  const session = await h.startSession({agentId: 'agent-live', sid: 'terminal-live'});
  const gate = h.deps.registryGate;
  let checked = 0;
  h.deps.registryGate = async spec => {
    checked++;
    assert.equal(fs.existsSync(h.registry('coordinator.lock')), false);
    const result = await gate(spec);
    assert(result.active.some(row => row.sessionId === session.sid));
    return result;
  };
  const agentsRoot = migrationAgentsRoot(h.spec);
  const readAgents = () => {
    const files = new Map();
    visitTree(agentsRoot, (file, name) => files.set(name, fs.readFileSync(file)));
    return files;
  };
  const before = tree(h.spec.registry);
  const agentsBefore = readAgents();
  assert.deepEqual(await h.step.plan(), {ok: false, code: 'ROLLBACK_GATE_BLOCKED'});
  assert.equal(checked, 1);
  assert.deepEqual(tree(h.spec.registry), before);
  assert.deepEqual(readAgents(), agentsBefore);
  assert.equal(fs.existsSync(h.spec.backup), false);
});

test('B24 live inventory and a coordinator lock each block session rollback', async t => {
  const h = setup(t);
  const expected = {ok: false, code: 'ROLLBACK_WRITERS_ALIVE'};
  seedCoordinator(h.spec, h.world);
  const lock = h.registry('coordinator.lock');
  const lockBytes = fs.readFileSync(lock);
  h.world.rows = blankInventory();
  assert.deepEqual(await h.step.plan(), expected);
  assert.deepEqual(fs.readFileSync(lock), lockBytes);
  fs.unlinkSync(lock);
  h.world.rows.coordinator = [{pid: 31001}];
  const before = tree(h.spec.registry);
  assert.deepEqual(await h.step.plan(), expected);
  assert.deepEqual(tree(h.spec.registry), before);
});

test('B25 changed launch receipt makes apply stale before any writes', async t => {
  const h = setup(t);
  const session = await archive(h);
  const plan = await planFor(h);
  const file = h.registry('launch/' + session.binding.runId + '.exit.json');
  const record = readJson(file);
  put(file, {...record, code: 1});
  const before = tree(h.spec.registry);
  assert.deepEqual(await h.step.apply(plan), {ok: false, code: 'STALE_ROLLBACK_PROJECTION'});
  assert.equal(fs.existsSync(h.spec.backup), false);
  assert.deepEqual(tree(h.spec.registry), before);
});

test('B26 resuming a partially completed projection only writes the remaining change', async t => {
  const h = setup(t);
  const sessions = [await archive(h, 1), await archive(h, 2)];
  const rowsBefore = sessions.map(session => readJson(h.ledgerFile).bindings[session.binding.terminalId]);
  const plan = await planFor(h);
  assert.equal((await h.step.apply(plan)).ok, true);
  const files = new Map(sessions.map(({agentId}) => ['agent/project/' + agentId + '.json', h.agentFile(agentId)]));
  files.set('bindings.json', h.ledgerFile);
  const last = plan.summary.changes.at(-1);
  fs.writeFileSync(files.get(last.key), loadObject(h.spec, last.before));
  const times = plan.summary.changes.slice(0, -1).map(change => {
    const file = files.get(change.key);
    const oldTime = new Date('2020-01-01T00:00:00Z');
    fs.utimesSync(file, oldTime, oldTime);
    return [file, fs.statSync(file).mtimeMs];
  });
  assert.equal((await h.step.apply(plan)).ok, true);
  for (const [file, mtime] of times) assert.equal(fs.statSync(file).mtimeMs, mtime);
  assert.equal(sha(fs.readFileSync(files.get(last.key))), last.after);
  assert.deepEqual(await h.step.verify(plan), verifyOk);
  for (const [index, session] of sessions.entries()) assertCompatible(h, session, rowsBefore[index]);
});

test('B27 migration projection reads and updates agents directly under Paseo home', async t => {
  const h = setup(t);
  const session = await archive(h);
  const plan = await planFor(h);
  const key = 'agent/project/' + session.agentId + '.json';
  const file = h.agentFile(session.agentId);
  assert.notEqual(plan.summary.agents[key], undefined);
  const agent = plan.summary.changes.find(change => change.key === key);
  assert(agent);
  assert.equal((await h.step.apply(plan)).ok, true);
  assert.equal(sha(fs.readFileSync(file)), agent.after);
  assert.equal(readJson(file).persistence.sessionId, session.sid);
});

function assertConfidentialBytesAbsent(serialized, ...secrets) {
  for (const bytes of secrets) {
    for (const encoding of ['utf8', 'base64', 'hex']) {
      const text = bytes.toString(encoding);
      const escaped = JSON.stringify(text).slice(1, -1);
      assert.equal(serialized.includes(text) || serialized.includes(escaped), false,
        `Confidential bytes in rollback output (${encoding})`);
    }
  }
}

test('B28 original binding and agent bytes are recoverable and absent from results', async t => {
  const h = setup(t);
  const session = await archive(h);
  const bindingBytes = fs.readFileSync(h.ledgerFile);
  const agentKey = 'agent/project/' + session.agentId + '.json';
  const agentBytes = fs.readFileSync(h.agentFile(session.agentId));
  const plan = await planFor(h);
  const result = await h.step.apply(plan);
  assert.equal(result.ok, true);
  assert.deepEqual(Object.keys(plan.summary).sort(), ['agents', 'changes', 'processExits', 'receipts']);
  assert.equal(plan.summary.changes.find(item => item.key === 'bindings.json'), undefined);
  assert.deepEqual(fs.readFileSync(h.ledgerFile), bindingBytes);
  const change = plan.summary.changes.find(item => item.key === agentKey);
  assert.deepEqual(Object.keys(change).sort(), ['after', 'before', 'key']);
  assert.equal(change.before, sha(agentBytes));
  assert.deepEqual(loadObject(h.spec, change.before), agentBytes);
  const serialized = JSON.stringify({plan, result});
  await t.test('R5 normal rollback output excludes the original binding and agent bytes', () => {
    assertConfidentialBytesAbsent(serialized, bindingBytes, agentBytes);
  });
  assert.equal(serialized.includes('"type":"Buffer"'), false);
});

test('R4 agent hex embedded in a deeply nested result string is rejected', () => {
  const agentBytes = Buffer.from('{"v":1,"agent":"fixture"}\n');
  const serialized = JSON.stringify({result: {details: [{message: 'debug: ' + agentBytes.toString('hex') + ' (end)'}]}});
  assert.throws(() => assertConfidentialBytesAbsent(serialized, agentBytes), {
    code: 'ERR_ASSERTION',
    message: /^Confidential bytes in rollback output \(hex\)/
  });
});

test('R6 a shared JSON fragment in legitimate output is accepted', () => {
  const bindingBytes = Buffer.from('{"v":1,"bindings":{}}\n');
  const agentBytes = Buffer.from('{"v":1,"agent":"fixture"}\n');
  const serialized = JSON.stringify({result: {message: 'schema has "v":1'}});
  assertConfidentialBytesAbsent(serialized, bindingBytes, agentBytes);
});

test('B31 a gate pass preserves the unresolved direct launch error', async t => {
  const h = setup(t);
  const session = await archive(h);
  const prefix = h.registry('launch/' + session.binding.runId);
  fs.unlinkSync(prefix + '.started.json');
  fs.unlinkSync(prefix + '.exit.json');
  const before = tree(h.spec.registry);
  assert.deepEqual(await h.deps.registryGate(h.spec), {safe: true, active: []});
  assert.deepEqual(await h.step.plan(), {ok: false, code: 'UNRESOLVED_DIRECT_LAUNCH'});
  assert.deepEqual(tree(h.spec.registry), before);
});
