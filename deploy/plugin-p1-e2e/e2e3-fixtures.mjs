import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {blocked, checkOrdinaryPath, inRoot, readScopedJson, requireIsolatedProfile} from './isolated-env-ext.mjs';
import {captureWorldEntries} from './snapshot.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const rel = (root, file) => path.relative(root, file).replaceAll('\\', '/');
const dsAgentIds = ['e2e3-ds-1', 'e2e3-ds-2'];

export function paseoProjectDir(cwd) {
  const {root} = path.win32.parse(cwd);
  const suffix = cwd.slice(root.length).replace(/[\\/]+$/, '').replace(/[\\/]+/g, '-');
  const prefix = root.replace(/[:\\/]+/g, '-').replace(/^-+|-+$/g, '');
  return [prefix, suffix].filter(Boolean).join('-') || 'root';
}

function readBytes(env, file) {
  if (!inRoot(env.root, file)) throw blocked('BLOCKED', 'DS baseline path outside isolation');
  checkOrdinaryPath(file);
  return fs.readFileSync(file);
}

async function settleDsBaseline(world, ended) {
  const {env, runtime, paths} = world;
  const {registry} = paths;
  const bindings = path.join(registry, 'bindings.json');
  const before = digest(readBytes(env, bindings));
  await runtime.preProduct(env, world.active.spec);
  await runtime.stopDaemon(env);
  const daemon = await runtime.startDaemon(env, {configure: false});
  const agents = dsAgentIds.map(id => {
    const file = path.join(env.home, 'agents', paseoProjectDir(env.home), id + '.json');
    const bytes = readBytes(env, file);
    const record = JSON.parse(bytes);
    const keys = Object.keys(record);
    const serialized = record.id === id && record.cwd === env.home && record.provider === 'terminal-claude' &&
      typeof record.archivedAt === 'string' && record.lastStatus === 'closed' && record.resumeOnStartup === false &&
      keys.indexOf('resumeOnStartup') < keys.indexOf('persistence') &&
      bytes.equals(Buffer.from(JSON.stringify(record, null, 2)));
    return {file: rel(env.home, file), sha256: digest(bytes), serialized};
  });
  const changedRuns = ended.filter(({file, sha256}) => digest(readBytes(env, path.join(registry, file))) !== sha256)
    .map(({file}) => file);
  const bindingUnchanged = digest(readBytes(env, bindings)) === before;
  return {daemon, agents, changedRuns, bindingUnchanged, safety: runtime.quick(env)};
}

export async function compareArtifact(world, artifact, install, system32) {
  const {env, runtime} = world;
  for (const file of [artifact.path, install]) {
    if (!inRoot(env.root, file)) throw blocked('E2E_SPEC_PATH', 'artifact comparison scope');
    checkOrdinaryPath(file);
  }
  if (digest(fs.readFileSync(artifact.path)) !== artifact.sha256) return {ok: false, code: 'ARTIFACT_HASH_MISMATCH'};
  const exe = path.join(system32, 'tar.exe');
  const list = await runtime.runChild(env, exe, ['-tf', artifact.path]);
  const members = list.stdout?.trim().split(/\r?\n/);
  const safe = /^(?:stage\/|stage\/terminal-chat\/(?:[^:\\/]+\/)*[^:\\/]*\/?)$/;
  if (list.status !== 0 || !members?.length || members.some(file => !safe.test(file) || file.split('/').some(p => p === '..' || p === '.'))) {
    throw blocked('BLOCKED', 'unexpected archive member');
  }
  const extracted = path.join(env.root, 'artifacts/r7b-comparison');
  fs.mkdirSync(extracted);
  const unpack = await runtime.runChild(env, exe, ['-xf', artifact.path, '-C', extracted]);
  if (unpack.status !== 0) return {ok: false, code: 'ARTIFACT_UNPACK_FAILED', unpack};
  const entries = captureWorldEntries(world);
  function files(directory) {
    const prefix = rel(env.root, directory) + '/';
    return Object.fromEntries(Object.entries(entries).flatMap(([file, hash]) =>
      file.startsWith(prefix) && !file.endsWith('/') ? [[file.slice(prefix.length), hash]] : []));
  }
  const reference = files(path.join(extracted, 'stage/terminal-chat'));
  const installed = files(install);
  const missingOrChanged = Object.entries(reference).filter(([name, hash]) => installed[name] !== hash)
    .map(([file, expected]) => ({file, expected, actual: installed[file] ?? null}));
  const initial = world.p0.legacyInstall;
  const extra = Object.keys(installed).filter(name => !Object.hasOwn(reference, name)).map(file => ({
    file, sha256: installed[file], source: initial[file] === installed[file] ? 'r7b rehearsal install baseline' : 'unattributed',
  }));
  return {artifact, checked: Object.keys(reference).length, missingOrChanged, extra, safety: runtime.quick(env),
    ok: missingOrChanged.length === 0 && extra.every(row => row.source !== 'unattributed')};
}

export async function disposeLegacy(world) {
  const {env, runtime, tools, paths, base} = world;
  const input = path.join(env.root, 'specs/e2e3-dispose.json');
  const {registry, privateRoot} = paths;
  const agentsRoot = path.join(env.home, 'agents');
  const backupDir = path.join(env.root, 'bk/ds');
  const journalFile = path.join(env.root, 'ev/ds-dispose.json');
  fs.writeFileSync(input, JSON.stringify({registry, agentsRoot, privateRoot, backupDir, journalFile, tool: tools.tool1}), {flag: 'wx'});
  await runtime.preProduct(env, world.active.spec);
  const since = Date.now();
  let result;
  let safety;
  try {
    result = await runtime.runChild(env, base.nodePath, [import.meta.filename, env.root, input]);
  } finally {
    safety = await runtime.afterProduct(env, since);
  }
  if (result.json?.error?.code === 'BLOCKED') throw blocked('BLOCKED', result.json.error.message);
  const evidence = {...result.json, result, safety};
  if (result.status !== 0 || result.json?.ok !== true) return {...evidence, ok: false};
  const ended = result.json.ended;
  if (ended?.length !== dsAgentIds.length) return {...evidence, ok: false, code: 'DS_BASELINE_RUNS'};
  const normalization = await settleDsBaseline(world, ended);
  const ok = normalization.agents.every(agent => agent.serialized) && normalization.bindingUnchanged && !normalization.changedRuns.length;
  return {...evidence, normalization, ok, ...(ok ? {} : {code: 'DS_BASELINE_DRIFT'})};
}

async function cleanFixture(root, input) {
  const env = {root, home: path.join(root, 'home')};
  requireIsolatedProfile(env);
  const {registry, agentsRoot, privateRoot, backupDir, journalFile, tool} = readScopedJson(env, input);
  for (const file of [registry, agentsRoot, privateRoot, backupDir, journalFile, tool]) {
    if (!inRoot(root, file)) throw blocked('BLOCKED', 'DS fixture path outside isolation');
    checkOrdinaryPath(file);
  }
  const load = file => {
    const source = path.join(tool, file);
    checkOrdinaryPath(source);
    return import(pathToFileURL(source).href);
  };
  const [{ManagedOwner, managedPath}, {atomicJson}, {register}, {defaults}, {prepareDirectOpen, recordDirectLaunch,
    completeDirectLaunch}, {disposePreview, disposeApply}, {resolveCoordinatorRuntimeFile}] = await Promise.all([
    load('stage/terminal-chat/managed-owner.mjs'), load('stage/terminal-chat/registration.mjs'),
    load('stage/terminal-chat/hook/register.mjs'), load('stage/terminal-chat/managed-contract.mjs'),
    load('stage/terminal-chat/direct-mcp.mjs'), load('deploy/maintenance/dispose.mjs'), load('stage/terminal-chat/coordinator.mjs'),
  ]);
  const config = readScopedJson(env, path.join(env.home, 'config.json'));
  const address = config.daemon.listen;
  if (!/^127\.0\.0\.1:2\d{4}$/.test(address)) throw blocked('BLOCKED', 'DS endpoint outside isolation');
  const cwd = env.home;
  const workspaceId = 'e2e3-fixture-workspace';
  const bindings = path.join(registry, 'bindings.json');
  const state = readScopedJson(env, bindings);
  const save = () => atomicJson(bindings, state);
  const runtime = readScopedJson(env, resolveCoordinatorRuntimeFile(undefined, registry));
  const claudePath = path.join(root, 'no-claude', 'claude.exe');
  checkOrdinaryPath(claudePath);
  if (runtime.claudePath !== claudePath || fs.lstatSync(claudePath, {throwIfNoEntry: false}) ||
    runtime.url !== 'ws://' + address + '/ws' || runtime.nativeMcpPrivateRoot !== privateRoot ||
    runtime.registry !== registry || runtime.hiddenTerminal !== true || runtime.managedEnabled !== true ||
    !path.isAbsolute(runtime.paseoCli?.program ?? '') || !Array.isArray(runtime.paseoCli.args)) {
    throw blocked('BLOCKED', 'DS fixture runtime is outside the r7b isolation contract');
  }
  const owner = new ManagedOwner({directory: registry, runtime, log() {}});
  let terminals = [];
  let next = 0;
  const agents = new Map();
  const client = {
    isConnected: true,
    fetchAgent: async ({agentId}) => ({agent: agents.get(agentId) ?? null}),
    createWorkspace: async () => ({workspace: {id: 'e2e3-fixture-hidden'}}),
    createTerminal: async (_cwd, name, _opts, options) => {
      const terminal = {id: 'e2e3-pty-' + ++next, name, workspaceId: options.workspaceId};
      terminals.push(terminal);
      return {terminal};
    },
    renameTerminal: async () => ({}),
    listTerminals: async () => ({terminals}),
    killTerminal: async id => {
      terminals = terminals.filter(item => item.id !== id);
      return {};
    },
  };
  const readBinding = id => readScopedJson(env, managedPath(registry, id));
  const paths = [];
  try {
    for (const agentId of dsAgentIds) {
      const sid = 'terminal-' + agentId;
      const time = new Date().toISOString();
      const persistence = {version: 1, data: {sessionId: sid}};
      const agent = {id: agentId, provider: 'terminal-claude', workspaceId, cwd, createdAt: time, updatedAt: time,
        title: 'Archived E2E3 fixture', resumeOnStartup: false, persistence: {provider: 'terminal-claude',
          sessionId: sid, nativeHandle: sid, metadata: {pluginProviderPersistence: persistence}}};
      agents.set(agentId, agent);
      const directMcp = prepareDirectOpen(privateRoot, sid, {url: 'http://' + address + '/mcp/agents?callerAgentId=' + agentId, headers: {}});
      await atomicJson(path.join(registry, 'intents', sid + '.json'), {agentId, acpSessionId: sid, cwd,
        activateRequest: randomUUID(), pendingOptions: defaults(), directMcp,
        daemonEnv: {PASEO_AGENT_ID: agentId, PASEO_WORKSPACE_ID: workspaceId, PASEO_AGENT_CWD: cwd}});
      await owner.tick(client, terminals, state, save);
      const starting = readBinding(sid);
      if (starting.state !== 'starting') throw new Error('DS fixture owner did not start the simulated record');
      const sessionId = randomUUID();
      const event = await register(JSON.stringify({hook_event_name: 'SessionStart', source: 'startup',
        session_id: sessionId, cwd, transcript_path: path.join(root, 'no-claude', sessionId + '.jsonl')}), {
        PASEO_TERMINAL_ID: starting.terminalId, PASEO_WORKSPACE_ID: starting.terminalWorkspaceId ?? workspaceId,
        TERMINAL_MIRROR_REGISTRY: registry, TERMINAL_CHAT_MANAGED_SESSION: sid, TERMINAL_CHAT_MANAGED_AGENT: agentId,
        TERMINAL_CHAT_MANAGED_RUN: starting.runId, TERMINAL_CHAT_LAUNCH_CWD: cwd, TERMINAL_CHAT_MANAGED_FRESH: '1',
      });
      if (!event.written && !event.staged) throw new Error('DS fixture registration failed');
      await owner.tick(client, terminals, state, save);
      const running = readBinding(sid);
      if (running.state !== 'running') throw new Error('DS fixture owner did not publish the run');
      const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {cwd: root, env: process.env,
        windowsHide: true, stdio: ['pipe', 'ignore', 'ignore']});
      const closed = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      try {
        const launch = await recordDirectLaunch(registry, running, child.pid, running.terminalId);
        await completeDirectLaunch(registry, launch, AbortSignal.timeout(8_000));
      } finally {
        child.stdin.end();
        if (await closed !== 0) throw new Error('DS fixture process failed');
      }
      await atomicJson(path.join(registry, 'launch', running.runId + '.exit.json'), {
        runId: running.runId, agentId, pid: child.pid, code: 0, exitedAt: new Date().toISOString(),
      });
      const archived = {...agent, archivedAt: new Date().toISOString()};
      agents.set(agentId, archived);
      await atomicJson(path.join(agentsRoot, paseoProjectDir(cwd), agentId + '.json'), archived);
      await owner.tick(client, terminals, state, save);
      if (owner.stops.has(sid)) await owner.stops.get(sid);
      if (readBinding(sid).state !== 'archived') throw new Error('DS fixture did not archive the simulated binding');
      paths.push('runs/' + running.runId + '.json');
    }
  } finally {
    await owner.drain();
  }
  const scope = {registry, agentsRoot};
  const preview = await disposePreview(scope);
  const selected = paths.every(file => preview.actions?.some(row => row.action === 'end-run' && row.path === file));
  if (!selected) return {preview, expected: paths, ok: false, code: 'DS_END_RUN_MISSING'};
  const apply = await disposeApply({...scope, reviewHash: preview.reviewHash, backupDir, journalFile});
  const ended = paths.map(file => {
    const run = path.join(registry, file);
    return {file, endReason: readScopedJson(env, run).endReason, sha256: digest(fs.readFileSync(run))};
  });
  return {preview, apply, ended, runFile: ended[0].file, runHash: ended[0].sha256,
    ok: apply.ok === true && ended.every(row => row.endReason === 'maintenance-exit')};
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    console.log(JSON.stringify(await cleanFixture(...process.argv.slice(2))));
  } catch (error) {
    console.log(JSON.stringify({error: {code: error.code, message: error.message}}));
    process.exitCode = 2;
  }
}
