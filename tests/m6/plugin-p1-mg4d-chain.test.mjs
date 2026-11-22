import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {syncBuiltinESMExports} from 'node:module';
import test from 'node:test';
import {noLinks, registryGate} from '../../deploy/engine.mjs';
import {classifyMaintenance} from '../../deploy/maintenance/index.mjs';
import {PLUGIN_ID} from '../../deploy/paseo-plugin-cli.mjs';
import {sha} from '../../deploy/platform.mjs';
import {activationPermitFile, maintenanceInProgress, projectionsRecordFile} from '../../deploy/plugin-migration-activation-contract.mjs';
import {maintenanceMarkerFile, readOrdinary} from '../../deploy/plugin-migration-data.mjs';
import {forwardTransactionFile, rollbackJournalFile} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {migrationRollbackApply, migrationRollbackPreview} from '../../deploy/plugin-migration-rollback.mjs';
import {migrationApply, migrationPreflight, migrationPreview, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {describeProjection, rollbackProjectionIO} from '../../deploy/rollback-projection.mjs';
import {prepareDirectOpen} from '../../stage/terminal-chat/direct-mcp.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {defaults} from '../../stage/terminal-chat/managed-contract.mjs';
import {ManagedOwner} from '../../stage/terminal-chat/managed-owner.mjs';
import {terminalSessionId} from '../../stage/terminal-chat/provider-persistence.mjs';
import {atomicJson, freezeRegistration, registrationPath, writeRegistration} from '../../stage/terminal-chat/registration.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, paseoRewriteConfig, seedCoordinator} from './plugin-p1-mg4-world.mjs';

const steps = [
  'export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited',
  'snapshot-and-mark-maintenance', 'clear-provider-override', 'start-management-daemon',
  'remove-directory-plugin', 'install-git-plugin', 'verify-revision', 'import-settings',
  'publish-projections', 'stop-management-daemon', 'commit-activation'
];
const undo = [
  'keep-settings-export', 'undo-disable-old-plugin', 'undo-stop-daemon', 'undo-verify-writers-exited',
  'keep-maintenance-snapshot', 'undo-clear-provider-override', 'undo-start-management-daemon',
  'reinstall-directory-plugin', 'undo-install-git-plugin', 'keep-verify-revision', 'undo-import-settings',
  'undo-publish-projections', 'undo-stop-management-daemon', 'undo-commit-activation'
];
const fullChain = [
  ...undo.slice(5).reverse(), 'project-sessions', ...undo.slice(0, 5).reverse(),
  'stop-daemon-after-rollback', 'clear-maintenance'
];
const quiesce = ['quiesce-disable-plugin', 'quiesce-stop-daemon', 'quiesce-writers'];
const commands = ['remove', 'installDirectory', 'enable', 'disable', 'daemonStart', 'daemonStop'];
const provider = 'terminal-claude';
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

function diskTree(root, withTimes = false) {
  const entries = {};
  function visit(file, relative) {
    const stat = fs.lstatSync(file, {bigint: true, throwIfNoEntry: false});
    if (!stat) return;
    assert.equal(stat.isSymbolicLink(), false, file);
    entries[relative] = {
      ...(withTimes ? {mtime: stat.mtimeNs, ctime: stat.ctimeNs} : {}),
      content: stat.isDirectory() ? null : sha(fs.readFileSync(file))
    };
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
    projections: readOrdinary(projectionsRecordFile(spec)),
    permit: readOrdinary(activationPermitFile(spec)),
    marker: readOrdinary(maintenanceMarkerFile(spec)),
    install: diskTree(spec.install),
    hostSettings: diskTree(hostSettings(spec)),
    plugin: structuredClone(paseo.state.row),
    daemon: paseo.state.running ? 'running' : 'stopped'
  };
}

function assertS0(w, daemon = w.before.daemon) {
  const actual = s0(w);
  const expected = {...w.before, daemon};
  for (const key of Object.keys(expected)) assert.deepEqual(actual[key], expected[key], 'S0 ' + key);
}

async function setup(t) {
  const spec = validateMigrationSpec(await buildR7bWorld(t));
  const root = fs.realpathSync(spec.rehearsalRoot);
  assert.equal(fs.realpathSync(spec.install), path.join(root, 'install'));
  for (const name of ['sdk', 'vendor']) {
    const directory = path.join(spec.install, name);
    assert.equal(fs.realpathSync(directory), path.join(root, 'install', name));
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
  assert.equal(w.before.config.plugins[PLUGIN_ID].enabled, true);
  assert.equal(w.before.config.plugins[PLUGIN_ID].source, 'directory');
  for (const key of ['protectedRoots', 'projections', 'permit', 'marker']) assert.equal(w.before[key], null, key);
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

function finishForward(tx, w) {
  assert.equal(tx.status, 'applied');
  assert.deepEqual(tx.steps.map(row => row.name), steps);
  assert.equal(w.paseo.state.running, false);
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

const sharedCleanup = [];
test.after(async () => {
  for (const cleanup of sharedCleanup.reverse()) await cleanup();
});

let shared;
async function sharedWorld() {
  if (!shared) {
    const w = await setup({after: fn => sharedCleanup.push(fn)});
    const {reviewHash} = await migrationPreview(w.spec, w.deps);
    const initial = snapshot(w);
    const checkpoints = new Map([[steps[0], initial]]);
    let last = initial;
    const checkpointFactory = cutFactory(migrationStepFactory, (name, method, phase) => {
      if (name !== steps[0] && method === 'plan' && phase === 'before') {
        last = snapshot(w, last);
        checkpoints.set(name, last);
      }
    });
    finishForward(await migrationApply(w.spec, w.deps, {reviewHash, stepFactory: checkpointFactory}), w);
    shared = {w, checkpoints, migrated: snapshot(w, last), reviewHash};
  }
  return shared;
}

async function applied(seed) {
  const {w, migrated, checkpoints} = await sharedWorld();
  if (!seed) {
    restore(w, migrated);
    return w;
  }
  restore(w, checkpoints.get(steps[0]));
  await w.paseo.cli.daemonStop();
  await seed(w.spec);
  const seeded = {...w, before: s0(w)};
  await w.paseo.cli.daemonStart();
  finishForward(await forward(seeded), seeded);
  return seeded;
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
}

function assertForwardPrefix(preview, touched) {
  assert.deepEqual(preview.actions.filter(id => undo.includes(id)), undo.slice(0, touched).reverse());
  assert.equal(preview.actions.includes('project-sessions'), touched >= 9);
  assert.equal(preview.actions.includes('stop-daemon-after-rollback'), touched >= 3);
  assert.equal(preview.actions.includes('clear-maintenance'), touched >= 5);
}

test('D1 applied migration rolls back all 17 actions to S0', async () => {
  const w = await applied();
  const preview = await review(w);
  assert.deepEqual(preview.actions, fullChain);
  await rollBack(w, preview);
  assertS0(w);
});

test('D2 a fresh daemon PID adds three quiesce actions and rolls back to S0', async () => {
  const w = await applied();
  const previousPid = w.paseo.state.pid;
  const {pid} = await w.paseo.cli.daemonStart();
  assert.notEqual(pid, previousPid);
  seedCoordinator(w.spec, w.world);
  const preview = await review(w);
  assert.deepEqual(preview.actions, [...quiesce, ...fullChain]);
  await rollBack(w, preview);
  assert.equal(readOrdinary(path.join(w.spec.registry, 'stop-request.json')), null);
  assert.equal(w.world.rows.coordinator.length, 0);
  assertS0(w);
});

for (const [index, name] of steps.entries()) {
  for (const [point, method, phase, state] of [
    ['before-apply', 'apply', 'before', 'applying'],
    ['after-effect', 'apply', 'after', 'applying'],
    ['before-verify', 'verify', 'before', 'applied']
  ]) {
    test('D3 ' + name + ' ' + point, async () => {
      const {w, checkpoints, reviewHash} = await sharedWorld();
      restore(w, checkpoints.get(name));
      const interrupted = new Error(point);
      const stepFactory = cutFactory(migrationStepFactory, (step, call, side) => {
        if (step === name && call === method && side === phase) throw interrupted;
      });
      await assert.rejects(migrationApply(w.spec, w.deps, {reviewHash, stepFactory}), error => error === interrupted);
      const tx = readJson(forwardTransactionFile(w.spec));
      assert.equal(tx.status, 'interrupted');
      assert.equal(tx.steps[index].state, state);
      assert(tx.steps[index].plan);
      assert(tx.steps.slice(index + 1).every(row => row.state === 'pending' && row.plan === null));
      const touchedStopDaemon = tx.steps.some(row => row.name === 'stop-daemon' && row.plan !== null);
      const interruptedDaemon = w.paseo.state.running ? 'running' : 'stopped';
      const rollbackCallStart = w.paseo.state.calls.length;
      const preview = await review(w);
      assertForwardPrefix(preview, index + 1);
      await rollBack(w, preview);
      if (!touchedStopDaemon) {
        assert.equal(interruptedDaemon, 'running');
        const daemonCalls = w.paseo.state.calls.slice(rollbackCallStart)
          .filter(call => call === 'daemonStop' || call === 'daemonStart');
        assert.deepEqual(daemonCalls, [], 'rollback leaves the daemon alone before stop-daemon');
      }
      assertS0(w, touchedStopDaemon ? 'stopped' : interruptedDaemon);
    });
  }
}

test('D4 a coded forward plan error is reported and its step is excluded', async () => {
  const name = 'clear-provider-override';
  const {w, checkpoints, reviewHash} = await sharedWorld();
  restore(w, checkpoints.get(name));
  const code = 'PROVIDER_OVERRIDE_DRIFT';
  const interrupted = Object.assign(new Error(code), {code});
  const stepFactory = cutFactory(migrationStepFactory, (step, method, phase) => {
    if (step === name && method === 'plan' && phase === 'before') throw interrupted;
  });
  await assert.rejects(migrationApply(w.spec, w.deps, {reviewHash, stepFactory}), error => error === interrupted);
  const tx = readJson(forwardTransactionFile(w.spec));
  assert.equal(tx.status, 'interrupted');
  assert.equal(tx.steps.find(row => row.name === name).plan, null);
  const preview = await review(w);
  assert.deepEqual(preview.inputs.forward.stoppedAt, {name, state: 'pending', code});
  assertForwardPrefix(preview, steps.indexOf(name));
  await rollBack(w, preview);
  assertS0(w);
});

function callCounts(paseo) {
  return Object.fromEntries(commands.map(command => [command, paseo.state.calls.filter(call => call === command).length]));
}

let uncut;
async function rollbackStart(t) {
  if (!uncut) {
    const w = await applied();
    const preview = await review(w);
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
    try {
      await rollBack(w, preview);
    } finally {
      mock.mock.restore();
    }
    assert.deepEqual([...checkpoints.keys()], preview.actions);
    uncut = {w, checkpoints, counts: callCounts(w.paseo)};
  }
  return uncut;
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

for (const id of fullChain) {
  for (const point of ['before-apply', 'after-effect']) {
    test('D5 ' + id + ' ' + point, async t => {
      const {w, checkpoints, counts} = await rollbackStart(t);
      assert(checkpoints.has(id), id);
      restore(w, checkpoints.get(id));
      const preview = await review(w);
      assert.equal(preview.stoppedAt.id, id);
      await cutRollback(t, w, preview, id, point);
      const resumed = await review(w);
      assert.equal(resumed.resume, true);
      assert.equal(resumed.reviewHash, preview.reviewHash);
      assert.equal(resumed.stoppedAt.id, id);
      await rollBack(w, resumed);
      assert.deepEqual(callCounts(w.paseo), counts, 'mutating CLI calls across interruption');
      assertS0(w);
    });
  }
}

test('D6 user provider and daemon MCP edits survive rollback', async () => {
  const w = await applied();
  const extra = {command: ['node', 'extra.mjs'], extends: 'acp'};
  const mcp = {enabled: false, injectIntoAgents: false};
  paseoRewriteConfig(w.spec, config => {
    config.agents.providers.extra = extra;
    config.daemon.mcp = mcp;
  });
  await rollBack(w);
  const config = readJson(w.spec.config);
  assert.deepEqual(config.agents.providers.extra, extra);
  assert.deepEqual(config.daemon.mcp, mcp);
  assert.deepEqual(config.agents.providers[provider], w.before.config.agents.providers[provider]);
});

test('D7 owned provider drift interrupts rollback and the same review hash resumes it', async () => {
  const w = await applied();
  const config = fs.readFileSync(w.spec.config);
  const marker = fs.readFileSync(maintenanceMarkerFile(w.spec));
  paseoRewriteConfig(w.spec, value => { value.agents.providers[provider].command.push('--edited'); });
  const preview = await review(w);
  await assert.rejects(apply(w, preview), {code: 'OWNED_VALUE_EDITED'});
  assert.equal(readJson(rollbackJournalFile(w.spec)).status, 'interrupted');
  const resumed = await review(w);
  assert.deepEqual(resumed.stoppedAt, {id: 'undo-commit-activation', state: 'pending', code: 'OWNED_VALUE_EDITED'});
  assert.deepEqual(fs.readFileSync(maintenanceMarkerFile(w.spec)), marker);
  assert.equal(resumed.reviewHash, preview.reviewHash);
  fs.writeFileSync(w.spec.config, config);
  await rollBack(w, resumed);
  assertS0(w);
});

test('D8 completed apply and preview are read-only and report alreadyRolledBack', async () => {
  const w = await applied();
  const preview = await review(w);
  const journal = await apply(w, preview);
  assert.equal(journal.status, 'rolled-back');
  const locations = diskTree(w.spec.rehearsalRoot, true);
  w.paseo.state.calls.length = 0;
  assert.deepEqual(await apply(w, preview), journal);
  assert.deepEqual(diskTree(w.spec.rehearsalRoot, true), locations);
  const repeated = await review(w);
  assert.equal(repeated.alreadyRolledBack, true);
  assert.equal(repeated.reviewHash, preview.reviewHash);
  assert.deepEqual(diskTree(w.spec.rehearsalRoot, true), locations);
  assert.deepEqual(w.paseo.state.calls, []);
});

test('D9 fresh evidence permits migration preflight after rollback', async () => {
  const w = await applied();
  await rollBack(w);
  await w.paseo.cli.daemonStart();
  const fresh = {...w.spec, evidence: path.join(w.spec.rehearsalRoot, 'fresh-preflight')};
  const result = await migrationPreflight(fresh, w.deps);
  const codes = result.blockers.map(({code}) => code);
  assert(!codes.includes('MAINTENANCE_IN_PROGRESS'), JSON.stringify(result.blockers));
  assert(!codes.includes('PROVIDER_OVERRIDE_DRIFT'), JSON.stringify(result.blockers));
  assert.equal(result.ok, true, JSON.stringify(result.blockers));
});

test('D10 rollback restores runtime.json and another host settings file byte for byte', async () => {
  const original = {
    'runtime.json': Buffer.from(JSON.stringify({version: 1, values: {
      claudePath: null, claudeMinVersion: null, paseoInstallRoot: null, hookPort: 28468,
      nativeMcpHttpsPort: null, hiddenTerminal: true
    }}) + '\r\n'),
    'extra.json': Buffer.from('{ "preserve": true }\r\n')
  };
  const w = await applied(spec => {
    const root = hostSettings(spec);
    fs.mkdirSync(root, {recursive: true});
    for (const [name, bytes] of Object.entries(original)) fs.writeFileSync(path.join(root, name), bytes);
  });
  await rollBack(w);
  for (const [name, bytes] of Object.entries(original)) {
    assert.deepEqual(fs.readFileSync(path.join(hostSettings(w.spec), name)), bytes, name);
  }
  assertS0(w);
});


const payload = sid => ({version: 1, data: {sessionId: sid}});

function put(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value) + '\n');
}

function createSessionHarness(t,s){

  const projectWs='wks_project', backgroundWs='wks_background';
  const runtime=readJson(path.join(s.registry,'terminal-chat-runtime.json'));
  const registry=name=>path.join(s.registry,name);
  const agentFile=id=>path.join(s.home,'agents','project',id+'.json');
  const agents=new Map();
  let terminals=[], ptySeq=0;
  const ledgerFile=registry('bindings.json');
  const state=readJson(ledgerFile);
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
      url:'http://127.0.0.1:0/mcp/agents?callerAgentId='+agentId,headers:{}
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

  return {owner, registry, agentFile, ledgerFile, projectWs, startSession, stopRunningSession};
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
  if(expectedRow!==undefined)assert.deepEqual(row,expectedRow);
  else assert.equal(row.acpSessionId,sid);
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

test('D11 an owner-archived session remains compatible with the old reader', async t => {
  const w = await applied();
  await w.paseo.cli.daemonStart();
  const h = createSessionHarness(t, w.spec);
  const started = await h.startSession({agentId: 'agent-mg4d', sid: 'terminal-mg4d'});
  const session = await h.stopRunningSession(started, {archive: true});
  const managed = h.registry('managed/' + session.sid + '.json');
  const before = fs.readFileSync(managed);
  const rowBefore = readJson(h.ledgerFile).bindings[session.binding.terminalId];
  await rollBack(w);
  assertOldReaderCompatible(h, session.agentId, session.sid, session.binding.terminalId, session.binding.runId, rowBefore);
  assert.deepEqual(fs.readFileSync(managed), before);
});

test('D12 interrupted update restores the original git install and matched marker and permit', async () => {
  const w = await applied();
  const {liveDirectoryPlugin, legacyHistory, ...prior} = w.spec;
  const spec = validateMigrationSpec({
    ...prior, operation: 'update-plugin', commit: 'b'.repeat(40), evidence: path.join(prior.rehearsalRoot, 'update')
  });
  const update = {...w, spec};
  const marker = maintenanceMarkerFile(spec);
  const permit = activationPermitFile(spec);
  const oldMarker = readOrdinary(marker);
  const oldPermit = readOrdinary(permit);
  const oldPlugin = structuredClone(w.paseo.state.row);
  assert(oldMarker);
  assert(oldPermit);
  assert.equal(JSON.parse(oldPermit).markerSha256, sha(oldMarker));
  assert.equal(maintenanceInProgress(spec), false);
  await w.paseo.cli.daemonStart();
  const interrupted = new Error('after start-management-daemon');
  await assert.rejects(forward(update, (name, method, phase) => {
    if (name === 'start-management-daemon' && method === 'verify' && phase === 'after') throw interrupted;
  }), error => error === interrupted);
  const tx = readJson(forwardTransactionFile(spec));
  assert.equal(tx.status, 'interrupted');
  assert.equal(tx.steps.find(row => row.name === 'update-git-plugin').plan, null);
  assert.equal(readJson(marker).operation, 'update-plugin');
  assert.notDeepEqual(readOrdinary(marker), oldMarker);
  assert.deepEqual(readOrdinary(permit), oldPermit);
  assert.equal(maintenanceInProgress(spec), true);
  await rollBack(update);
  assert.deepEqual(readOrdinary(marker), oldMarker);
  assert.deepEqual(readOrdinary(permit), oldPermit);
  assert.equal(readJson(permit).markerSha256, sha(fs.readFileSync(marker)));
  assert.equal(maintenanceInProgress(spec), false);
  assert.deepEqual(w.paseo.state.row, oldPlugin);
  assert.equal(w.paseo.state.row.installation.identity.kind, 'git');
  assert.equal(w.paseo.state.row.enabled, true);
});

test('D13 a maintenance-ended run clears both real preview gates and stays byte-identical', async t => {
  let files, before;
  const w = await applied(async spec => {
    const h = createSessionHarness(t, spec);
    const started = await h.startSession({agentId: 'ds-rne', sid: 'terminal-ds-rne'});
    const archived = await h.stopRunningSession(started, {archive: true, sendSessionEnd: false});
    const {terminalId, runId} = archived.binding;
    files = [runId, undefined].map(id => registrationPath(spec.registry, terminalId, id));
    const run = readJson(files[0]);
    assert.equal(run.ended, false);
    assert.deepEqual(readJson(files[1]), run);
    const ended = await freezeRegistration({...run, event: 'SessionEnd', ended: true, endReason: 'maintenance-exit', updatedAt: at});
    await writeRegistration(spec.registry, ended);
    const io = rollbackProjectionIO(spec, {
      noLinks, read: readOrdinary, agentsRoot: path.join(spec.home, 'agents'),
      write: (file, output) => fs.writeFileSync(file, output)
    });
    for (const change of io.plan().changes) {
      await io.apply(change, describeProjection(change), async () => true, () => {});
    }
    assertOldReaderCompatible(h, archived.agentId, archived.sid, terminalId, runId);
    before = files.map(file => fs.readFileSync(file));
  });
  const preview = await migrationRollbackPreview(w.spec, w.deps);
  const blockers = preview.blockers.map(({code}) => code);
  assert(!blockers.includes('ROLLBACK_GATE_BLOCKED'), JSON.stringify(preview.blockers));
  assert(!blockers.includes('MAINTENANCE_DATA_BLOCKING'), JSON.stringify(preview.blockers));
  assert.equal(preview.ok, true, JSON.stringify(preview.blockers));
  assert.deepEqual(preview.inputs.gates.registry, {safe: true, active: 0});
  assert.equal(preview.inputs.gates.classify.blocking, false);
  await rollBack(w, preview);
  assertS0(w);
  assert.deepEqual(files.map(file => fs.readFileSync(file)), before);
});
