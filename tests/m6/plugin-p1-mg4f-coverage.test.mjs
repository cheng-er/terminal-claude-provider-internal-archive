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
import {PLUGIN_ID} from '../../deploy/paseo-plugin-cli.mjs';
import {sha} from '../../deploy/platform.mjs';
import {activationPermitFile} from '../../deploy/plugin-migration-activation-contract.mjs';
import {maintenanceMarkerFile, readOrdinary} from '../../deploy/plugin-migration-data.mjs';
import {forwardTransactionFile, rollbackJournalFile} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {migrationRollbackApply, migrationRollbackPreview} from '../../deploy/plugin-migration-rollback.mjs';
import {migrationApply, migrationPreview, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {
  buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, seedCoordinator
} from './plugin-p1-mg4-world.mjs';

const commands = ['remove', 'installDirectory', 'enable', 'disable', 'daemonStart', 'daemonStop'];
const quiesceActions = ['quiesce-disable-plugin', 'quiesce-stop-daemon', 'quiesce-writers'];
const at = '2026-11-20T00:00:00.000Z';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const hostSettings = spec => path.join(spec.home, 'plugin-settings', PLUGIN_ID);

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

function diskTree(root) {
  const entries = {};
  function visit(file, relative) {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return;
    assert.equal(stat.isSymbolicLink(), false, file);
    entries[relative] = stat.isDirectory() ? null : sha(fs.readFileSync(file));
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file)) visit(path.join(file, name), path.posix.join(relative, name));
    }
  }
  visit(root, '.');
  return entries;
}

function s0({spec, paseo}) {
  const registry = name => readOrdinary(path.join(spec.registry, name));
  return {
    config: readJson(spec.config),
    runtime: registry('terminal-chat-runtime.json'),
    bindings: registry('bindings.json'),
    protectedRoots: registry('terminal-chat-protected-roots.json'),
    projections: readOrdinary(path.join(spec.evidence, 'migration-projections.json')),
    permit: readOrdinary(activationPermitFile(spec)),
    marker: readOrdinary(maintenanceMarkerFile(spec)),
    install: diskTree(spec.install),
    hostSettings: diskTree(hostSettings(spec)),
    plugin: structuredClone(paseo.state.row),
    daemon: paseo.state.running ? 'running' : 'stopped'
  };
}

function assertS0(w, daemon = w.before.daemon, skipKeys = []) {
  const actual = s0(w);
  const expected = {...w.before, daemon};
  for (const key of Object.keys(expected)) {
    if (skipKeys.includes(key)) continue;
    assert.deepEqual(actual[key], expected[key], 'S0 ' + key);
  }
}

async function setup(t) {
  const spec = validateMigrationSpec(await buildR7bWorld(t));
  const root = fs.realpathSync(spec.rehearsalRoot);
  for (const name of ['sdk', 'vendor']) {
    const directory = path.join(spec.install, name);
    fs.renameSync(directory, path.join(root, 'unused-r7b-' + name));
  }
  const paseo = createFakePaseo(spec, {row: directoryRow(spec.liveDirectoryPlugin, true), running: false});
  const {deps, world} = createFakeDeps(spec, paseo);
  deps.registryGate = async input => {
    const {gate, active} = await registryGate(input, spec.source);
    return {safe: gate.safe === true, active};
  };
  deps.classify = ({registry, agentsRoot}) => classifyMaintenance({registry, agentsRoot: agentsRoot ?? path.join(spec.home, 'agents')});
  const w = {spec, paseo, deps, world};
  w.before = s0(w);
  await paseo.cli.daemonStart();
  return w;
}

async function forward({spec, deps}, cut) {
  const options = {
    reviewHash: (await migrationPreview(spec, deps)).reviewHash,
    stepFactory: cut ? cutFactory(migrationStepFactory, cut) : migrationStepFactory
  };
  return migrationApply(spec, deps, options);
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

function callCounts(paseo) {
  return Object.fromEntries(commands.map(command => [command, paseo.state.calls.filter(call => call === command).length]));
}

async function captureRollbackCheckpoints(t, w, preview, onRename) {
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
      onRename?.(journal);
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

const cleanupFns = [];
test.after(async () => {
  for (const dispose of cleanupFns.reverse()) await dispose();
});

const payload = sid => ({version: 1, data: {sessionId: sid}});

function put(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value) + '\n');
}

function createSessionHarness(t, s) {
  const projectWs = 'wks_project', backgroundWs = 'wks_background';
  const runtime = readJson(path.join(s.registry, 'terminal-chat-runtime.json'));
  const registry = name => path.join(s.registry, name);
  const agentFile = id => path.join(s.home, 'agents', 'project', id + '.json');
  const agents = new Map();
  let terminals = [], ptySeq = 0;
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
      runId: binding.runId, agentId: binding.agentId, terminalId: binding.terminalId,
      pid, createdAt: '134123456789000000'
    });
    put(registry('launch/' + binding.runId + '.exit.json'), {
      runId: binding.runId, agentId: binding.agentId, pid, code: 0, exitedAt: at
    });
  }

  async function startSession({agentId, sid, claudeSessionId = randomUUID()}) {
    const directMcp = prepareDirectOpen(s.privateRoot, sid, {
      url: 'http://127.0.0.1:0/mcp/agents?callerAgentId=' + agentId, headers: {}
    });
    const agentRecord = {
      id: agentId, provider: 'terminal-claude', workspaceId: projectWs, cwd: s.home,
      createdAt: at, updatedAt: at, title: 'Hidden ' + agentId,
      persistence: {
        provider: 'terminal-claude',
        sessionId: 'plugin:' + JSON.stringify(payload(sid)),
        metadata: {retained: {tag: agentId}, pluginProviderPersistence: payload(sid)}
      }
    };
    agents.set(agentId, agentRecord);
    put(agentFile(agentId), agentRecord);
    await atomicJson(registry('intents/' + sid + '.json'), {
      agentId, acpSessionId: sid, cwd: s.home, activateRequest: randomUUID(),
      pendingOptions: defaults(), directMcp,
      daemonEnv: {PASEO_AGENT_ID: agentId, PASEO_WORKSPACE_ID: projectWs, PASEO_AGENT_CWD: s.home}
    });
    await owner.tick(client, terminals, state, save);
    let binding = readJson(registry('managed/' + sid + '.json'));
    assert.equal(binding.state, 'starting');
    const transcriptPath = path.join(s.home, claudeSessionId + '.jsonl');
    put(transcriptPath, '{"type":"system"}\n');
    await hookEvent(binding, 'SessionStart', claudeSessionId, transcriptPath, {source: binding.freshSession ? 'startup' : 'resume'});
    await owner.tick(client, terminals, state, save);
    binding = readJson(registry('managed/' + sid + '.json'));
    assert.equal(binding.state, 'running');
    return {agentId, sid, binding, claudeSessionId, transcriptPath, agentRecord};
  }

  async function stopRunningSession(session, {archive = false, pid = 20001} = {}) {
    await hookEvent(session.binding, 'SessionEnd', session.claudeSessionId, session.transcriptPath, {reason: 'prompt_input_exit'});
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

  return {owner, registry, agentFile, ledgerFile, projectWs, startSession, stopRunningSession};
}

function assertOldReaderCompatible(agentFile, ledgerFile, managedFile, owner, projectWs, agentId, sid, terminalId, runId, expectedRow) {
  const agent = readJson(agentFile);
  assert.equal(agent.persistence.sessionId, sid);
  assert.equal(agent.persistence.nativeHandle, sid);
  assert.equal(terminalSessionId(agent.persistence), sid);
  assert.deepEqual(agent.persistence.metadata, {retained: {tag: agentId}, pluginProviderPersistence: payload(sid)});
  const ledger = readJson(ledgerFile);
  const row = ledger.bindings[terminalId];
  assert.equal(row.agentId, agentId);
  assert.deepEqual(row, expectedRow);
  assert.equal(row.runId, runId);
  assert.equal(row.managed, true);
  assert.equal(row.archived, true);
  assert.equal(row.workspaceId, projectWs);
  const m = readJson(managedFile);
  assert.equal(owner.matchesIntent(ledger, {agentId, acpSessionId: sid}, sid + '.json', m), true);
  const retiredMirror = [...Object.values(ledger.bindings), ...(ledger.history ?? [])].some(
    entry => entry && entry.managed !== true && (entry.agentId === agentId || entry.acpSessionId === sid)
  );
  assert.equal(retiredMirror, false);
}

let f1Baseline;
async function getF1Baseline(t) {
  if (!f1Baseline) {
    const w = await setup({after: fn => cleanupFns.push(fn)});
    const tx = await forward(w);
    assert.equal(tx.status, 'applied');
    await w.paseo.cli.daemonStart();
    seedCoordinator(w.spec, w.world);
    const preview = await review(w);
    assert.deepEqual(preview.actions.slice(0, 3), quiesceActions);
    f1Baseline = await captureRollbackCheckpoints(t, w, preview);
    assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
    assertS0(w);
  }
  return f1Baseline;
}

for (const id of quiesceActions) {
  for (const point of ['before-apply', 'after-effect']) {
    test('F1 ' + id + ' ' + point, async t => {
      const {w, checkpoints, counts} = await getF1Baseline(t);
      restore(w, checkpoints.get(id));
      const preview = await review(w);
      assert.equal(preview.stoppedAt.id, id);

      if (id === 'quiesce-writers' && point === 'after-effect') {
        const stopFile = path.join(w.spec.registry, 'stop-request.json');
        const interruption = new Error('quiesce-writers after stop-request before cleanup');
        const cutStepFactory = cutFactory(migrationStepFactory, (stepName, method, side) => {
          if (stepName === 'verify-writers-exited' && method === 'rollback' && side === 'before') {
            assert.notEqual(readOrdinary(stopFile), null);
            throw interruption;
          }
        });
        await assert.rejects(
          migrationRollbackApply(w.spec, w.deps, {reviewHash: preview.reviewHash, stepFactory: cutStepFactory}),
          error => error === interruption
        );
        const journal = readJson(rollbackJournalFile(w.spec));
        assert.equal(journal.status, 'interrupted');
        const row = journal.actions.find(item => item.id === id);
        assert.equal(row.state, 'applying');
        assert(row.plan);
        assert.notEqual(readOrdinary(stopFile), null);
      } else {
        await cutRollback(t, w, preview, id, point);
      }

      const resumed = await review(w);
      assert.equal(resumed.resume, true);
      assert.equal(resumed.reviewHash, preview.reviewHash);
      assert.equal(resumed.stoppedAt.id, id);
      await rollBack(w, resumed);
      assert.deepEqual(callCounts(w.paseo), counts, 'cumulative mutating CLI calls');
      assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
      assert.equal(w.world.rows.coordinator.length, 0);
      assertS0(w);
    });
  }
}

let f2Baseline;
async function getF2Baseline(t) {
  if (!f2Baseline) {
    const w = await setup({after: fn => cleanupFns.push(fn)});
    const cut = new Error('stop after import-settings');
    await assert.rejects(
      forward(w, (name, method, side) => {
        if (name === 'import-settings' && method === 'apply' && side === 'after') throw cut;
      }),
      error => error === cut
    );
    await w.paseo.cli.daemonStop();
    const preview = await review(w);
    assert.equal(preview.actions[0], 'start-daemon-for-rollback');
    f2Baseline = await captureRollbackCheckpoints(t, w, preview);
    assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
    assertS0(w);
  }
  return f2Baseline;
}

for (const point of ['before-apply', 'after-effect']) {
  test('F2 start-daemon-for-rollback ' + point, async t => {
    const {w, checkpoints, counts} = await getF2Baseline(t);
    const id = 'start-daemon-for-rollback';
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
    assertS0(w);
  });
}

let f3Baseline;
async function getF3Baseline(t) {
  if (!f3Baseline) {
    const w = await setup({after: fn => cleanupFns.push(fn)});
    await w.paseo.cli.daemonStop();
    const originalHostSettings = {
      'runtime.json': Buffer.from(JSON.stringify({
        version: 1,
        values: {
          claudePath: null,
          claudeMinVersion: null,
          paseoInstallRoot: null,
          hookPort: 28468,
          nativeMcpHttpsPort: 18469,
          hiddenTerminal: true
        }
      }) + '\r\n'),
      'extra.json': Buffer.from('{ "preserve": true }\r\n')
    };
    const hostRoot = hostSettings(w.spec);
    fs.mkdirSync(hostRoot, {recursive: true});
    for (const [name, bytes] of Object.entries(originalHostSettings)) {
      fs.writeFileSync(path.join(hostRoot, name), bytes);
    }
    w.before = s0(w);
    await w.paseo.cli.daemonStart();
    seedCoordinator(w.spec, w.world);
    const tx = await forward(w);
    assert.equal(tx.status, 'applied');

    await w.paseo.cli.daemonStart();
    const h = createSessionHarness({after: fn => cleanupFns.push(fn)}, w.spec);
    const started = await h.startSession({agentId: 'agent-mg4f', sid: 'terminal-mg4f'});
    const session = await h.stopRunningSession(started, {archive: true});
    const expectedBindingRow = readJson(h.ledgerFile).bindings[session.binding.terminalId];
    await w.paseo.cli.daemonStop();

    const preview = await review(w);
    assert.equal(preview.actions.includes('project-sessions'), true);
    assert.equal(preview.actions.includes('undo-verify-writers-exited'), true);
    assert.equal(preview.actions.includes('undo-import-settings'), true);

    const hostRuntimeFile = path.join(hostRoot, 'runtime.json');
    let observedHostRuntimeBeforeRemove = null;
    const origRemove = w.paseo.cli.remove;
    w.paseo.cli.remove = () => {
      observedHostRuntimeBeforeRemove = readOrdinary(hostRuntimeFile);
      return origRemove();
    };
    let captured;
    try {
      captured = await captureRollbackCheckpoints(t, w, preview);
    } finally {
      w.paseo.cli.remove = origRemove;
    }

    assert.equal(observedHostRuntimeBeforeRemove, null, 'undo-import-settings must revert imported runtime.json before remove');
    const projectRow = captured.journal.actions.find(row => row.id === 'project-sessions');
    assert(projectRow.plan.summary.changes.length > 0, 'project-sessions must perform real writes');

    const agentFile = h.agentFile(session.agentId);
    const managedFile = h.registry('managed/' + session.sid + '.json');
    assertOldReaderCompatible(
      agentFile, h.ledgerFile, managedFile, h.owner, h.projectWs,
      session.agentId, session.sid, session.binding.terminalId, session.binding.runId, expectedBindingRow
    );
    assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
    assertS0(w, 'stopped', ['bindings']);

    f3Baseline = {
      ...captured,
      originalHostSettings,
      hostRuntimeFile,
      agentFile,
      ledgerFile: h.ledgerFile,
      managedFile,
      expectedAgentBytes: fs.readFileSync(agentFile),
      expectedBindingsBytes: fs.readFileSync(h.ledgerFile),
      expectedManagedBytes: fs.readFileSync(managedFile),
      sessionMeta: {
        owner: h.owner,
        projectWs: h.projectWs,
        agentId: session.agentId,
        sid: session.sid,
        terminalId: session.binding.terminalId,
        runId: session.binding.runId,
        expectedBindingRow
      }
    };
  }
  return f3Baseline;
}

for (const id of ['project-sessions', 'undo-verify-writers-exited', 'undo-import-settings']) {
  for (const point of ['before-apply', 'after-effect']) {
    test('F3 ' + id + ' ' + point, async t => {
      const {
        w, checkpoints, counts, hostRuntimeFile,
        agentFile, ledgerFile, managedFile,
        expectedAgentBytes, expectedBindingsBytes, expectedManagedBytes, sessionMeta
      } = await getF3Baseline(t);

      restore(w, checkpoints.get(id));
      if (id === 'undo-import-settings') {
        assert.notEqual(readOrdinary(hostRuntimeFile), null, 'imported runtime.json must exist before undo-import-settings');
      }
      const preview = await review(w);
      assert.equal(preview.stoppedAt.id, id);
      await cutRollback(t, w, preview, id, point);
      const resumed = await review(w);
      assert.equal(resumed.resume, true);
      assert.equal(resumed.reviewHash, preview.reviewHash);
      assert.equal(resumed.stoppedAt.id, id);

      let observedHostRuntimeBeforeRemove = null;
      const origRemove = w.paseo.cli.remove;
      w.paseo.cli.remove = () => {
        observedHostRuntimeBeforeRemove = readOrdinary(hostRuntimeFile);
        return origRemove();
      };
      try {
        await rollBack(w, resumed);
      } finally {
        w.paseo.cli.remove = origRemove;
      }

      if (id === 'undo-import-settings') {
        assert.equal(observedHostRuntimeBeforeRemove, null, 'undo-import-settings must revert imported runtime.json before remove');
      }
      assert.deepEqual(callCounts(w.paseo), counts, 'cumulative mutating CLI calls');
      assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
      assert.deepEqual(fs.readFileSync(agentFile), expectedAgentBytes);
      assert.deepEqual(fs.readFileSync(ledgerFile), expectedBindingsBytes);
      assert.deepEqual(fs.readFileSync(managedFile), expectedManagedBytes);
      assertOldReaderCompatible(
        agentFile, ledgerFile, managedFile, sessionMeta.owner, sessionMeta.projectWs,
        sessionMeta.agentId, sessionMeta.sid, sessionMeta.terminalId, sessionMeta.runId, sessionMeta.expectedBindingRow
      );
      assertS0(w, 'stopped', ['bindings']);
    });
  }
}

for (const [label, stepName, code, expectedDaemon] of [
  ['front', 'disable-old-plugin', 'PLUGIN_STATE_UNEXPECTED', 'running'],
  ['middle', 'install-git-plugin', 'MIGRATION_REVISION_MISMATCH', 'stopped'],
  ['back', 'commit-activation', 'ACTIVATION_PERMIT_DRIFT', 'stopped']
]) {
  test('F4 failed forward step ' + label + ' (' + stepName + ') rolls back to S0', async t => {
    const w = await setup(t);
    const coded = Object.assign(new Error(code), {code});
    await assert.rejects(
      forward(w, (name, method, side) => {
        if (name === stepName && method === 'verify' && side === 'before') throw coded;
      }),
      error => error === coded
    );

    const tx = readJson(forwardTransactionFile(w.spec));
    assert.equal(tx.status, 'failed');
    const failedRow = tx.steps.find(row => row.name === stepName);
    assert.equal(failedRow.state, 'failed');
    assert.equal(failedRow.code, code);

    const preview = await review(w);
    assert.deepEqual(preview.inputs.forward.stoppedAt, {name: stepName, state: 'failed', code});
    await rollBack(w, preview);
    assertS0(w, expectedDaemon);
  });
}
