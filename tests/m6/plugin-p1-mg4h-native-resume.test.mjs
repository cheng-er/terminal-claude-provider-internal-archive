import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import test from 'node:test';
import {registryGate} from '../../deploy/engine.mjs';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {sha} from '../../deploy/platform.mjs';
import {readOrdinary} from '../../deploy/plugin-migration-data.mjs';
import {rollbackJournalFile} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {migrationRollbackApply, migrationRollbackPreview} from '../../deploy/plugin-migration-rollback.mjs';
import {migrationApply, migrationPreview, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {
  buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, seedCoordinator
} from './plugin-p1-mg4-world.mjs';

const commands = ['remove', 'installDirectory', 'enable', 'disable', 'daemonStart', 'daemonStop'];
const at = '2026-11-20T00:00:00.000Z';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const payload = sid => ({version: 1, data: {sessionId: sid}});

const execFileSync = childProcess.execFileSync;
test.before(() => {
  const self = JSON.stringify({pid: process.pid});
  const query = "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+[int]$v.pid);";
  let cached;
  childProcess.execFileSync = (file, args, options) => {
    const sameProcess = file === 'powershell.exe' && options?.input === self && args[2] === '-EncodedCommand';
    const script = sameProcess ? Buffer.from(args[3], 'base64').toString('utf16le') : '';
    if (!script.includes(query)) return execFileSync(file, args, options);
    if (cached === undefined) {
      const output = execFileSync(file, args, options);
      assert.equal(JSON.parse(output).pid, process.pid);
      cached = output;
    }
    return cached;
  };
  syncBuiltinESMExports();
});

test.after(() => {
  childProcess.execFileSync = execFileSync;
  syncBuiltinESMExports();
});

const cleanupFns = [];
test.after(async () => {
  for (const dispose of cleanupFns.reverse()) await dispose();
});

function put(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value) + '\n');
}

async function setup(t, {realClassify = true} = {}) {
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
  if (realClassify) {
    deps.classify = ({registry, agentsRoot}) => classifyMaintenance({registry, agentsRoot: agentsRoot ?? path.join(spec.home, 'agents')});
  }
  return {spec, paseo, deps, world};
}

async function forward({spec, deps}) {
  const {reviewHash} = await migrationPreview(spec, deps);
  const tx = await migrationApply(spec, deps, {reviewHash, stepFactory: migrationStepFactory});
  assert.equal(tx.status, 'applied');
  return tx;
}

async function review(w) {
  const preview = await migrationRollbackPreview(w.spec, w.deps);
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.match(preview.reviewHash, /^[a-f0-9]{64}$/);
  return preview;
}

function apply(w, {reviewHash}) {
  return migrationRollbackApply(w.spec, w.deps, {reviewHash, stepFactory: migrationStepFactory});
}

async function rollBack(w, preview) {
  preview ??= await review(w);
  const journal = await apply(w, preview);
  assert.equal(journal.status, 'rolled-back');
  assert.deepEqual(journal.actions.map(({id, state}) => [id, state]), preview.actions.map(id => [id, 'done']));
  return journal;
}

function mutableFiles({spec}) {
  const files = new Map();
  function scan(file) {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return;
    assert.equal(stat.isSymbolicLink(), false, file);
    if (stat.isDirectory()) {
      files.set(file, null);
      for (const name of fs.readdirSync(file)) scan(path.join(file, name));
    } else {
      files.set(file, fs.readFileSync(file));
    }
  }
  for (const root of [spec.home, spec.state, spec.registry, spec.evidence, spec.backup, spec.privateRoot]) scan(root);
  return files;
}

function snapshot(w, previous) {
  const files = mutableFiles(w);
  files.delete(path.join(w.spec.evidence, 'migration.lock'));
  if (previous) {
    for (const [file, bytes] of files) {
      const old = previous.files.get(file);
      if (old && bytes?.equals(old)) files.set(file, old);
    }
  }
  return {files, paseo: structuredClone(w.paseo.state), world: structuredClone(w.world)};
}

function restore(w, saved) {
  const current = mutableFiles(w);
  for (const [file, bytes] of [...current].reverse()) {
    if (!saved.files.has(file)) {
      if (bytes === null) fs.rmdirSync(file);
      else fs.unlinkSync(file);
    }
  }
  for (const [file, bytes] of saved.files) {
    if (!current.has(file) && bytes === null) fs.mkdirSync(file);
    else if (bytes !== null && !current.get(file)?.equals(bytes)) fs.writeFileSync(file, bytes);
  }
  Object.assign(w.paseo.state, structuredClone(saved.paseo));
  Object.assign(w.world, structuredClone(saved.world));
}

function callCounts(paseo) {
  return Object.fromEntries(commands.map(command => [command, paseo.state.calls.filter(call => call === command).length]));
}

async function captureRollbackCheckpoints(t, w, preview) {
  w.paseo.state.calls.length = 0;
  const file = rollbackJournalFile(w.spec);
  const rename = fsp.rename;
  const checkpoints = new Map();
  let last;
  const mock = t.mock.method(fsp, 'rename', async (from, to) => {
    await rename(from, to);
    if (to === file) {
      const journal = readJson(file);
      const next = journal.actions.find(row => row.state !== 'done');
      if (journal.status === 'running' && next?.state === 'pending' && !checkpoints.has(next.id)) {
        last = snapshot(w, last);
        checkpoints.set(next.id, last);
      }
    }
  });
  let journal;
  try {
    journal = await rollBack(w, preview);
  } finally {
    mock.mock.restore();
  }
  assert.deepEqual([...checkpoints.keys()], preview.actions);
  return {w, checkpoints, counts: callCounts(w.paseo), journal};
}

async function cutRollback(t, w, preview, id, point) {
  const file = rollbackJournalFile(w.spec);
  const rename = fsp.rename;
  const interruption = new Error(id + ' ' + point);
  let applyingSaves = 0;
  const mock = t.mock.method(fsp, 'rename', async (from, to) => {
    if (to === file) {
      const proposed = readJson(from);
      const current = proposed.actions.find(row => row.state !== 'done');
      if (proposed.status === 'running' && current?.id === id && current.state === 'applying') {
        applyingSaves++;
        if (point === 'after-effect' && applyingSaves === 2) throw interruption;
        if (point === 'before-apply' && applyingSaves === 1) {
          await rename(from, to);
          throw interruption;
        }
      }
    }
    return rename(from, to);
  });
  try {
    await assert.rejects(apply(w, preview), error => error === interruption);
  } finally {
    mock.mock.restore();
  }
  const journal = readJson(file);
  assert.equal(journal.status, 'interrupted');
  const index = preview.actions.indexOf(id);
  assert.equal(journal.actions[index].state, 'applying');
  assert(journal.actions[index].plan);
  assert(journal.actions.slice(0, index).every(row => row.state === 'done'));
  assert(journal.actions.slice(index + 1).every(row => row.state === 'pending'));
}

function createSessionHarness(t, s, {persistenceMode = 'r7b', startSeq = 0} = {}) {
  const projectWs = 'wks_project';
  const backgroundWs = 'wks_background';
  const runtime = readJson(path.join(s.registry, 'terminal-chat-runtime.json'));
  const registry = name => path.join(s.registry, name);
  const agentFile = id => path.join(s.home, 'agents', 'project', id + '.json');
  const agents = new Map();
  let terminals = [];
  let ptySeq = startSeq;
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

function assertMixedBindingsResult(baseline) {
  const {
    owner, ledgerFile, agentFile, registry,
    preNoSid, preWithSid, addedSession,
    preMigrationKeys, preAgent1Bytes, preAgent2Bytes
  } = baseline;
  const ledger = readJson(ledgerFile);
  assert.deepEqual(
    Object.keys(ledger.bindings).sort(),
    [...preMigrationKeys, addedSession.terminalId].sort()
  );
  assert.deepEqual(ledger.bindings[preNoSid.terminalId], preNoSid.row);
  assert.equal(ledger.bindings[preNoSid.terminalId].acpSessionId, undefined);
  assert.deepEqual(ledger.bindings[preWithSid.terminalId], preWithSid.row);
  assert.equal(ledger.bindings[preWithSid.terminalId].acpSessionId, preWithSid.sid);

  const addedRow = ledger.bindings[addedSession.terminalId];
  assert.equal(addedRow.agentId, addedSession.agentId);
  assert.equal(addedRow.acpSessionId, addedSession.sid);
  assert.equal(addedRow.runId, addedSession.runId);
  assert.equal(addedRow.managed, true);
  assert.equal(addedRow.archived, true);

  assert.deepEqual(fs.readFileSync(agentFile(preNoSid.agentId)), preAgent1Bytes);
  assert.deepEqual(fs.readFileSync(agentFile(preWithSid.agentId)), preAgent2Bytes);
  const addedAgent = readJson(agentFile(addedSession.agentId));
  assert.equal(addedAgent.persistence.sessionId, addedSession.sid);
  assert.equal(addedAgent.persistence.nativeHandle, addedSession.sid);
  for (const item of [preNoSid, preWithSid, addedSession]) {
    const m = readJson(registry('managed/' + item.sid + '.json'));
    assert.equal(owner.matchesIntent(ledger, {agentId: item.agentId, acpSessionId: item.sid}, item.sid + '.json', m), true);
  }
}

let h1BaselinePromise;
async function getH1Baseline(t) {
  if (!h1BaselinePromise) {
    h1BaselinePromise = (async () => {
      const lifetime = {after: fn => cleanupFns.push(fn)};
      const w = await setup(lifetime);
      const r7b = createSessionHarness(lifetime, w.spec, {persistenceMode: 'r7b'});
      const s1 = await r7b.stopRunningSession(
        await r7b.startSession({agentId: 'agent-h1-no-sid', sid: 'terminal-h1-no-sid'}),
        {archive: true, pid: 24001}
      );
      const s2 = await r7b.stopRunningSession(
        await r7b.startSession({agentId: 'agent-h1-with-sid', sid: 'terminal-h1-with-sid'}),
        {archive: true, pid: 24002}
      );
      r7b.state.bindings[s2.binding.terminalId].acpSessionId = s2.sid;
      await r7b.save();

      const preLedger = readJson(r7b.ledgerFile);
      const preNoSid = {
        agentId: s1.agentId,
        sid: s1.sid,
        terminalId: s1.binding.terminalId,
        row: preLedger.bindings[s1.binding.terminalId]
      };
      const preWithSid = {
        agentId: s2.agentId,
        sid: s2.sid,
        terminalId: s2.binding.terminalId,
        row: preLedger.bindings[s2.binding.terminalId]
      };
      assert.equal(preNoSid.row.acpSessionId, undefined);
      assert.equal(preWithSid.row.acpSessionId, s2.sid);
      const preMigrationKeys = Object.keys(preLedger.bindings);
      const preAgent1Bytes = fs.readFileSync(r7b.agentFile(s1.agentId));
      const preAgent2Bytes = fs.readFileSync(r7b.agentFile(s2.agentId));

      await w.paseo.cli.daemonStart();
      seedCoordinator(w.spec, w.world);
      await forward(w);

      await w.paseo.cli.daemonStart();
      const pluginHarness = createSessionHarness(lifetime, w.spec, {persistenceMode: 'plugin', startSeq: 2});
      const s3 = await pluginHarness.stopRunningSession(
        await pluginHarness.startSession({agentId: 'agent-h1-add', sid: 'terminal-h1-add'}),
        {archive: true, pid: 24003}
      );
      delete pluginHarness.state.bindings[s3.binding.terminalId];
      await pluginHarness.save();
      await w.paseo.cli.daemonStop();

      const preview = await review(w);
      assert.equal(preview.actions.includes('project-sessions'), true);
      assert.equal(preview.actions.includes('undo-verify-writers-exited'), true);
      assert.equal(preview.actions.includes('undo-import-settings'), true);

      const captured = await captureRollbackCheckpoints(t, w, preview);
      assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);

      return {
        ...captured,
        owner: pluginHarness.owner,
        ledgerFile: pluginHarness.ledgerFile,
        agentFile: pluginHarness.agentFile,
        registry: pluginHarness.registry,
        preNoSid,
        preWithSid,
        addedSession: {
          agentId: s3.agentId,
          sid: s3.sid,
          terminalId: s3.binding.terminalId,
          runId: s3.binding.runId
        },
        preMigrationKeys,
        preAgent1Bytes,
        preAgent2Bytes,
        expectedBindingsBytes: fs.readFileSync(pluginHarness.ledgerFile)
      };
    })();
  }
  return h1BaselinePromise;
}

test('H2 uninterrupted rollback preserves pre-migration r7b bindings and adds plugin-era binding', async t => {
  const baseline = await getH1Baseline(t);
  assertMixedBindingsResult(baseline);
});

for (const id of ['project-sessions', 'undo-verify-writers-exited', 'undo-import-settings']) {
  for (const point of ['before-apply', 'after-effect']) {
    test('H1 ' + id + ' ' + point, async t => {
      const baseline = await getH1Baseline(t);
      const {w, checkpoints, counts, ledgerFile, expectedBindingsBytes} = baseline;

      restore(w, checkpoints.get(id));
      const preview = await review(w);
      assert.equal(preview.stoppedAt.id, id);
      await cutRollback(t, w, preview, id, point);
      const resumed = await review(w);
      assert.equal(resumed.resume, true);
      assert.equal(resumed.reviewHash, preview.reviewHash);
      assert.equal(resumed.stoppedAt.id, id);
      await rollBack(w, resumed);

      assert.deepEqual(callCounts(w.paseo), counts, 'cumulative mutating CLI calls');
      assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
      assert.deepEqual(fs.readFileSync(ledgerFile), expectedBindingsBytes);
      assertMixedBindingsResult(baseline);
    });
  }
}

test('H3 mismatched acpSessionId on existing archived managed binding is rejected with ledger bytes unchanged', async t => {
  const w = await setup(t, {realClassify: false});
  const h = createSessionHarness(t, w.spec, {persistenceMode: 'r7b'});
  const session = await h.stopRunningSession(
    await h.startSession({agentId: 'agent-h3', sid: 'terminal-h3'}),
    {archive: true, pid: 25001}
  );
  h.state.bindings[session.binding.terminalId].acpSessionId = 'terminal-other';
  await h.save();
  const ledgerBefore = fs.readFileSync(h.ledgerFile);

  await w.paseo.cli.daemonStart();
  await forward(w);

  await t.test('preview blocks with MAINTENANCE_DATA_BLOCKING under real classifyMaintenance', async () => {
    const savedClassify = w.deps.classify;
    w.deps.classify = ({registry, agentsRoot}) => classifyMaintenance({
      registry,
      agentsRoot: agentsRoot ?? path.join(w.spec.home, 'agents')
    });
    try {
      const preview = await migrationRollbackPreview(w.spec, w.deps);
      assert.equal(preview.ok, false);
      assert.equal(preview.blockers.some(blocker => blocker.code === 'MAINTENANCE_DATA_BLOCKING'), true);
      assert.deepEqual(fs.readFileSync(h.ledgerFile), ledgerBefore);
    } finally {
      w.deps.classify = savedClassify;
    }
  });

  await t.test('apply rejects at project-sessions with ROLLBACK_PROJECTION_CONFLICT', async () => {
    const preview = await review(w);
    await assert.rejects(
      apply(w, preview),
      error => error?.code === 'ROLLBACK_PROJECTION_CONFLICT'
    );
    const journal = readJson(rollbackJournalFile(w.spec));
    assert.equal(journal.status, 'interrupted');
    const row = journal.actions.find(action => action.id === 'project-sessions');
    assert.equal(row.state, 'pending');
    assert.equal(row.code, 'ROLLBACK_PROJECTION_CONFLICT');
    assert.deepEqual(fs.readFileSync(h.ledgerFile), ledgerBefore);
  });
});
