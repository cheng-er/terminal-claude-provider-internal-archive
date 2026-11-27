import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import * as engine from '../../deploy/engine.mjs';
import {fixture, options, reviewedHostOptions} from '../../deploy/test-support.mjs';
import {sha} from '../../deploy/platform.mjs';
import {PLUGIN_ID, pluginRevision} from '../../deploy/paseo-plugin-cli.mjs';
import {checkoutCandidate, legacyHistoryInput, withPluginsEnabled, withoutOwnedGlobalHooks} from './plugin-p1-mg3c-world.mjs';

export const MG4_COMMIT = 'a'.repeat(40);

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortKeys(value[key])]));
  }
  return value;
}

export function paseoRewriteConfig(spec, change) {
  const config = JSON.parse(fs.readFileSync(spec.config, 'utf8').replace(/^\uFEFF/, ''));
  change(config);
  fs.writeFileSync(spec.config, JSON.stringify(sortKeys(config), null, 4));
}

export function directoryRow(dir, enabled) {
  return {
    id: PLUGIN_ID,
    path: dir,
    enabled,
    status: enabled ? 'running' : 'disabled',
    installation: {identity: {kind: 'directory', path: dir}}
  };
}

export function gitRow(spec, installPath, ref, enabled) {
  return {
    id: PLUGIN_ID,
    path: installPath,
    enabled,
    status: enabled ? 'running' : 'disabled',
    installation: {identity: {kind: 'git', remote: spec.remote, pluginPath: spec.pluginPath}, currentRevision: ref}
  };
}

function cliFailure(detail) {
  return Object.assign(new Error('PASEO_CLI_FAILED'), {code: 'PASEO_CLI_FAILED', detail});
}

export function createFakePaseo(spec, {row = null, running = true} = {}) {
  const state = {
    running,
    pid: 51000,
    createdAt: '2026-11-21T00:00:00.000Z',
    seq: 0,
    row,
    uuid: null,
    calls: [],
    before: null,
    after: null
  };
  function requireRunning() {
    if (!state.running) throw cliFailure('DAEMON_NOT_RUNNING');
  }
  function requireRow() {
    requireRunning();
    if (!state.row) throw cliFailure('UNKNOWN');
  }
  function syncConfig() {
    paseoRewriteConfig(spec, config => {
      config.plugins ??= {};
      if (state.row) {
        const source = state.row.installation.identity.kind === 'directory' ? 'directory' : 'git';
        config.plugins[PLUGIN_ID] = {source, path: state.row.path, enabled: state.row.enabled};
      } else {
        delete config.plugins[PLUGIN_ID];
      }
    });
  }
  function setEnabled(enabled) {
    requireRow();
    state.row = {...state.row, enabled, status: enabled ? 'running' : 'disabled'};
    syncConfig();
    return structuredClone(state.row);
  }
  async function call(name, args, run) {
    state.calls.push(name);
    await state.before?.(name, ...args);
    const result = await run();
    await state.after?.(name, ...args);
    return result;
  }
  const cli = {
    list: () => call('list', [], () => {
      requireRunning();
      return state.row ? [structuredClone(state.row)] : [];
    }),
    daemonStatus: () => call('daemonStatus', [], () => (
      state.running ? {localDaemon: 'running', pid: state.pid} : {localDaemon: 'stopped'}
    )),
    daemonStart: () => call('daemonStart', [], () => {
      if (state.running) return {action: 'already_running', pid: state.pid};
      state.running = true;
      state.seq += 1;
      state.pid = 51000 + state.seq;
      state.createdAt = '2026-11-21T00:00:' + String(state.seq).padStart(2, '0') + '.000Z';
      return {action: 'started', pid: state.pid};
    }),
    daemonStop: () => call('daemonStop', [], () => {
      const action = state.running ? 'stopped' : 'not_running';
      state.running = false;
      return {action};
    }),
    disable: () => call('disable', [], () => setEnabled(false)),
    enable: () => call('enable', [], () => setEnabled(true)),
    remove: () => call('remove', [], () => {
      requireRow();
      fs.rmSync(path.join(spec.home, 'plugins', PLUGIN_ID), {recursive: true, force: true});
      fs.rmSync(path.join(spec.home, 'plugin-settings', PLUGIN_ID), {recursive: true, force: true});
      state.row = null;
      state.uuid = null;
      syncConfig();
      return {id: PLUGIN_ID, removed: true};
    }),
    install: input => call('install', [input], () => {
      requireRunning();
      if (state.row) throw cliFailure('UNKNOWN');
      state.uuid = randomUUID();
      state.row = gitRow(spec, checkoutCandidate(spec, state.uuid), input.ref, true);
      syncConfig();
      return structuredClone(state.row);
    }),
    installDirectory: dir => call('installDirectory', [dir], () => {
      requireRunning();
      if (state.row) throw cliFailure('UNKNOWN');
      state.row = directoryRow(dir, true);
      syncConfig();
      return structuredClone(state.row);
    }),
    update: input => call('update', [input], () => {
      requireRow();
      if (state.row.installation.identity.kind !== 'git') throw cliFailure('UNKNOWN');
      if (state.uuid) fs.rmSync(path.join(spec.home, 'plugins', PLUGIN_ID, state.uuid), {recursive: true, force: true});
      state.uuid = randomUUID();
      state.row = gitRow(spec, checkoutCandidate(spec, state.uuid), input.ref, state.row.enabled);
      syncConfig();
      return [{plugin: structuredClone(state.row)}];
    }),
    configGet: key => call('configGet', [key], () => {
      const config = JSON.parse(fs.readFileSync(spec.config, 'utf8').replace(/^\uFEFF/, ''));
      const value = key === 'agents.providers' ? config.agents?.providers : config[key];
      return value === undefined ? {path: key, set: false} : {path: key, set: true, value};
    })
  };
  function processIdentity(pid) {
    if (!state.running || pid !== state.pid) return null;
    return {pid: state.pid, createdAt: state.createdAt, commandSha256: sha('fake-paseo-daemon')};
  }
  return {state, cli, processIdentity};
}

export function blankInventory() {
  return {bridge: [], claude: [], coordinator: [], unexpected: [], desktop: []};
}

export function createFakeDeps(spec, paseo) {
  const world = {clock: 1700000000000, rows: blankInventory()};
  const deps = {
    reviewedHostOptions: reviewedHostOptions(spec),
    resolveReviewedHost: async () => ({
      version: '0.16.2',
      entry: {installIdentity: {
        paseoExe: {fileVersion: null, sha256: sha('fixture Paseo.exe')},
        appAsar: {sha256: sha('fixture app.asar')}
      }}
    }),
    pluginCli: paseo.cli,
    pluginRevision,
    processIdentity: paseo.processIdentity,
    classify: async () => ({items: [], counts: {}, blocking: false}),
    registryGate: async () => ({active: [], safe: true}),
    inventory: () => structuredClone(world.rows),
    now: () => world.clock,
    async sleep(ms) {
      world.clock += ms;
      const lock = path.join(spec.registry, 'coordinator.lock');
      if (fs.existsSync(path.join(spec.registry, 'stop-request.json')) && fs.existsSync(lock)) {
        world.rows = blankInventory();
        fs.unlinkSync(lock);
      }
    }
  };
  return {world, deps};
}

export function seedCoordinator(spec, world, pid = 31001) {
  const token = randomUUID();
  const startedAt = new Date(world.clock).toISOString();
  world.rows.coordinator = [{pid, createdAt: startedAt, command: 'node coordinator.mjs'}];
  fs.writeFileSync(path.join(spec.registry, 'coordinator.lock'), JSON.stringify({pid, token, startedAt}), {flag: 'wx'});
  return token;
}

export async function buildR7bWorld(t) {
  const spec = fixture(t);
  fs.cpSync(spec.source, spec.install, {recursive: true});
  const preflight = await engine.preflight(spec, options);
  if (!preflight.ok) throw Object.assign(new Error('R7B_WORLD_PREFLIGHT'), {blockers: preflight.blockers});
  const preview = await engine.preview(spec, options);
  const applied = await engine.apply(spec, {...options, reviewHash: preview.reviewHash});
  if (applied.ok !== true) throw new Error('R7B_WORLD_APPLY');
  withoutOwnedGlobalHooks(spec);
  withPluginsEnabled(spec);
  Object.assign(spec, {
    operation: 'migrate-plugin',
    stateRoot: spec.state,
    protectedPaths: [spec.registry],
    commit: MG4_COMMIT,
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    liveDirectoryPlugin: path.join(spec.install, 'provider')
  });
  spec.evidence = path.join(spec.rehearsalRoot, 'migration');
  spec.backup = path.join(spec.rehearsalRoot, 'objects-backup');
  fs.mkdirSync(spec.evidence, {recursive: true});
  spec.rollbackArtifact = {path: path.join(spec.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')};
  fs.writeFileSync(spec.rollbackArtifact.path, 'backup');
  spec.legacyHistory = legacyHistoryInput(spec);
  return spec;
}

export function cutFactory(base, cut) {
  return (name, context) => {
    const step = base(name, context);
    if (!step) return step;
    const wrapped = {name: step.name};
    for (const [method, run] of Object.entries(step)) {
      if (typeof run !== 'function') continue;
      wrapped[method] = async (...args) => {
        await cut(name, method, 'before', args);
        const result = await run(...args);
        await cut(name, method, 'after', result);
        return result;
      };
    }
    return wrapped;
  };
}
