import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {registryGate} from '../../deploy/engine.mjs';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {migrationRollbackApply, migrationRollbackPreview} from '../../deploy/plugin-migration-rollback.mjs';
import {migrationApply, migrationPreview, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {
  buildR7bWorld, createFakeDeps, createFakePaseo, directoryRow
} from './plugin-p1-mg4-world.mjs';

const at = '2026-11-20T00:00:00.000Z';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const payload = sid => ({version: 1, data: {sessionId: sid}});

function put(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value) + '\n');
}

async function setup(t) {
  const spec = validateMigrationSpec(await buildR7bWorld(t));
  const root = fs.realpathSync(spec.rehearsalRoot);
  for (const name of ['sdk', 'vendor']) {
    fs.renameSync(path.join(spec.install, name), path.join(root, 'unused-r7b-' + name));
  }
  const paseo = createFakePaseo(spec, {row: directoryRow(spec.liveDirectoryPlugin, true), running: false});
  const {deps, world} = createFakeDeps(spec, paseo);
  deps.registryGate = async input => {
    const {gate, active} = await registryGate(input, spec.source);
    return {safe: gate.safe === true, active};
  };
  deps.classify = ({registry, agentsRoot}) => classifyMaintenance({registry, agentsRoot: agentsRoot ?? path.join(spec.home, 'agents')});
  return {spec, paseo, deps, world};
}

async function forward({spec, deps}) {
  const {reviewHash} = await migrationPreview(spec, deps);
  const tx = await migrationApply(spec, deps, {reviewHash, stepFactory: migrationStepFactory});
  assert.equal(tx.status, 'applied');
  return tx;
}

async function rollBack({spec, deps}) {
  const preview = await migrationRollbackPreview(spec, deps);
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.equal(preview.actions.includes('project-sessions'), true);
  const journal = await migrationRollbackApply(spec, deps, {
    reviewHash: preview.reviewHash,
    stepFactory: migrationStepFactory
  });
  assert.equal(journal.status, 'rolled-back');
  return {preview, journal};
}

function createSessionHarness(t, s, {runtimeFile = path.join(s.state, 'terminal-chat-runtime.json'), persistenceMode = 'r7b'} = {}) {
  const projectWs = 'wks_project';
  const backgroundWs = 'wks_background';
  const runtime = readJson(runtimeFile);
  const registry = name => path.join(s.registry, name);
  const agentFile = id => path.join(s.home, 'agents', 'project', id + '.json');
  const agents = new Map();
  let terminals = [];
  let ptySeq = 0;
  const ledgerFile = registry('bindings.json');
  const state = readJson(ledgerFile);
  const save = () => atomicJson(ledgerFile, state);
  const client = {
    isConnected: true,
    fetchAgent: async ({agentId}) => ({agent: agents.get(agentId) ?? null}),
    createWorkspace: async () => ({workspace: {id: backgroundWs}}),
    createTerminal: async (_cwd, name, _opts, {workspaceId}) => {
      const id = 'pty-' + (++ptySeq);
      terminals.push({id, name, workspaceId});
      return {terminal: {id, name, workspaceId}};
    },
    renameTerminal: async () => ({}),
    listTerminals: async () => ({terminals: [...terminals]}),
    killTerminal: async id => {
      terminals = terminals.filter(row => row.id !== id);
      return {};
    }
  };
  const owner = new ManagedOwner({directory: s.registry, runtime, log() {}});
  t.after(() => owner.drain());

  async function hookEvent(binding, hookEventName, sessionId, transcriptPath, extra = {}) {
    const input = JSON.stringify({
      hook_event_name: hookEventName,
      session_id: sessionId,
      cwd: s.home,
      transcript_path: transcriptPath,
      ...extra
    });
    const env = {
      PASEO_TERMINAL_ID: binding.terminalId,
      PASEO_WORKSPACE_ID: binding.terminalWorkspaceId ?? binding.workspaceId,
      TERMINAL_MIRROR_REGISTRY: s.registry,
      TERMINAL_CHAT_MANAGED_SESSION: binding.acpSessionId,
      TERMINAL_CHAT_MANAGED_AGENT: binding.agentId,
      TERMINAL_CHAT_MANAGED_RUN: binding.runId,
      TERMINAL_CHAT_LAUNCH_CWD: s.home,
      TERMINAL_CHAT_MANAGED_FRESH: binding.freshSession ? '1' : ''
    };
    const out = await register(input, env);
    assert.equal(out.written || out.staged, true, JSON.stringify({hookEventName, out}));
  }

  function writeLaunchExit(binding, pid) {
    put(registry('launch/' + binding.runId + '.started.json'), {
      runId: binding.runId,
      agentId: binding.agentId,
      terminalId: binding.terminalId,
      pid,
      createdAt: '134123456789000000'
    });
    put(registry('launch/' + binding.runId + '.exit.json'), {
      runId: binding.runId,
      agentId: binding.agentId,
      pid,
      code: 0,
      exitedAt: at
    });
  }

  async function startSession({agentId, sid, claudeSessionId = randomUUID()}) {
    const directMcp = prepareDirectOpen(s.privateRoot, sid, {
      url: 'http://127.0.0.1:0/mcp/agents?callerAgentId=' + agentId,
      headers: {}
    });
    const persistence = persistenceMode === 'r7b'
      ? {
          provider: 'terminal-claude',
          sessionId: sid,
          nativeHandle: sid,
          metadata: {retained: {tag: agentId}, pluginProviderPersistence: payload(sid)}
        }
      : {
          provider: 'terminal-claude',
          sessionId: 'plugin:' + JSON.stringify(payload(sid)),
          metadata: {retained: {tag: agentId}, pluginProviderPersistence: payload(sid)}
        };
    const agentRecord = {
      id: agentId,
      provider: 'terminal-claude',
      workspaceId: projectWs,
      cwd: s.home,
      createdAt: at,
      updatedAt: at,
      title: 'Hidden ' + agentId,
      persistence
    };
    agents.set(agentId, agentRecord);
    put(agentFile(agentId), agentRecord);
    await atomicJson(registry('intents/' + sid + '.json'), {
      agentId,
      acpSessionId: sid,
      cwd: s.home,
      activateRequest: randomUUID(),
      pendingOptions: defaults(),
      directMcp,
      daemonEnv: {PASEO_AGENT_ID: agentId, PASEO_WORKSPACE_ID: projectWs, PASEO_AGENT_CWD: s.home}
    });
    await owner.tick(client, terminals, state, save);
    let binding = readJson(registry('managed/' + sid + '.json'));
    assert.equal(binding.state, 'starting');
    const transcriptPath = path.join(s.home, claudeSessionId + '.jsonl');
    put(transcriptPath, '{"type":"system"}\n');
    await hookEvent(binding, 'SessionStart', claudeSessionId, transcriptPath, {
      source: binding.freshSession ? 'startup' : 'resume'
    });
    await owner.tick(client, terminals, state, save);
    binding = readJson(registry('managed/' + sid + '.json'));
    assert.equal(binding.state, 'running');
    assert.equal(state.bindings[binding.terminalId].acpSessionId, undefined);
    return {agentId, sid, binding, claudeSessionId, transcriptPath, agentRecord};
  }

  async function stopRunningSession(session, {archive = true, pid = 20001} = {}) {
    await hookEvent(session.binding, 'SessionEnd', session.claudeSessionId, session.transcriptPath, {
      reason: 'prompt_input_exit'
    });
    writeLaunchExit(session.binding, pid);
    if (archive) {
      session.agentRecord.archivedAt = at;
      put(agentFile(session.agentId), session.agentRecord);
    } else {
      terminals = terminals.filter(row => row.id !== session.binding.terminalId);
    }
    await owner.tick(client, terminals, state, save);
    if (owner.stops.has(session.sid)) await owner.stops.get(session.sid);
    const binding = readJson(registry('managed/' + session.sid + '.json'));
    assert.equal(binding.state, archive ? 'archived' : 'stopped');
    assert.equal(state.bindings[binding.terminalId].archived, true);
    session.binding = binding;
    return session;
  }

  return {owner, state, save, registry, agentFile, ledgerFile, startSession, stopRunningSession};
}

test('G1 pre-migration r7b archived managed bindings without acpSessionId keep exact bytes after rollback', async t => {
  const w = await setup(t);
  const h = createSessionHarness(t, w.spec, {persistenceMode: 'r7b'});
  const s1 = await h.stopRunningSession(
    await h.startSession({agentId: 'agent-g1-1', sid: 'terminal-g1-1'}),
    {archive: true, pid: 21001}
  );
  const s2 = await h.stopRunningSession(
    await h.startSession({agentId: 'agent-g1-2', sid: 'terminal-g1-2'}),
    {archive: true, pid: 21002}
  );
  const ledgerBefore = fs.readFileSync(h.ledgerFile);
  const agent1Before = fs.readFileSync(h.agentFile(s1.agentId));
  const agent2Before = fs.readFileSync(h.agentFile(s2.agentId));
  const managed1 = readJson(h.registry('managed/' + s1.sid + '.json'));
  const managed2 = readJson(h.registry('managed/' + s2.sid + '.json'));
  assert.equal(managed1.acpSessionId, s1.sid);
  assert.equal(managed2.acpSessionId, s2.sid);
  const initialLedger = readJson(h.ledgerFile);
  assert.equal(initialLedger.bindings[s1.binding.terminalId].acpSessionId, undefined);
  assert.equal(initialLedger.bindings[s2.binding.terminalId].acpSessionId, undefined);

  await w.paseo.cli.daemonStart();
  await forward(w);
  await rollBack(w);

  assert.deepEqual(fs.readFileSync(h.ledgerFile), ledgerBefore);
  assert.deepEqual(fs.readFileSync(h.agentFile(s1.agentId)), agent1Before);
  assert.deepEqual(fs.readFileSync(h.agentFile(s2.agentId)), agent2Before);
  const afterLedger = readJson(h.ledgerFile);
  assert.equal(afterLedger.bindings[s1.binding.terminalId].acpSessionId, undefined);
  assert.equal(afterLedger.bindings[s2.binding.terminalId].acpSessionId, undefined);
  assert.equal(h.owner.matchesIntent(afterLedger, {agentId: s1.agentId, acpSessionId: s1.sid}, s1.sid + '.json', managed1), true);
  assert.equal(h.owner.matchesIntent(afterLedger, {agentId: s2.agentId, acpSessionId: s2.sid}, s2.sid + '.json', managed2), true);
});

test('G2 pre-migration binding that already has acpSessionId keeps exact bytes after rollback', async t => {
  const w = await setup(t);
  const h = createSessionHarness(t, w.spec, {persistenceMode: 'r7b'});
  const session = await h.stopRunningSession(
    await h.startSession({agentId: 'agent-g2', sid: 'terminal-g2'}),
    {archive: true, pid: 22001}
  );
  h.state.bindings[session.binding.terminalId].acpSessionId = session.sid;
  await h.save();
  const ledgerBefore = fs.readFileSync(h.ledgerFile);
  const agentBefore = fs.readFileSync(h.agentFile(session.agentId));

  await w.paseo.cli.daemonStart();
  await forward(w);
  await rollBack(w);

  assert.deepEqual(fs.readFileSync(h.ledgerFile), ledgerBefore);
  assert.deepEqual(fs.readFileSync(h.agentFile(session.agentId)), agentBefore);
  assert.equal(readJson(h.ledgerFile).bindings[session.binding.terminalId].acpSessionId, session.sid);
});

test('G3 plugin-era managed session missing from bindings uses additions and writes acpSessionId', async t => {
  const w = await setup(t);
  await w.paseo.cli.daemonStart();
  await forward(w);

  await w.paseo.cli.daemonStart();
  const h = createSessionHarness(t, w.spec, {
    runtimeFile: path.join(w.spec.registry, 'terminal-chat-runtime.json'),
    persistenceMode: 'plugin'
  });
  const session = await h.stopRunningSession(
    await h.startSession({agentId: 'agent-g3', sid: 'terminal-g3'}),
    {archive: true, pid: 23001}
  );
  delete h.state.bindings[session.binding.terminalId];
  await h.save();
  await w.paseo.cli.daemonStop();

  await rollBack(w);

  const ledger = readJson(h.ledgerFile);
  const row = ledger.bindings[session.binding.terminalId];
  assert.equal(row.agentId, session.agentId);
  assert.equal(row.acpSessionId, session.sid);
  assert.equal(row.runId, session.binding.runId);
  assert.equal(row.managed, true);
  assert.equal(row.archived, true);
  const agent = readJson(h.agentFile(session.agentId));
  assert.equal(agent.persistence.sessionId, session.sid);
  assert.equal(agent.persistence.nativeHandle, session.sid);
  const managed = readJson(h.registry('managed/' + session.sid + '.json'));
  assert.equal(h.owner.matchesIntent(ledger, {agentId: session.agentId, acpSessionId: session.sid}, session.sid + '.json', managed), true);
});
