import fs from 'node:fs';
import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {noLinks, visitTree} from './engine.mjs';
import {PLUGIN_ID} from './paseo-plugin-cli.mjs';
import {fail, sha, withRegistryLock} from './platform.mjs';
import {pluginInstallPath} from './plugin-migration-activation-contract.mjs';
import {casWrite, loadObject, readOrdinary, requireDaemon, storeObject} from './plugin-migration-data.mjs';
import {forwardRow, migrationAgentsRoot, ROLLBACK_ACTIONS} from './plugin-migration-rollback-contract.mjs';
import {migrationReviewHash} from './plugin-migration.mjs';
import {describeProjection, rollbackProjectionIO} from './rollback-projection.mjs';

const pluginState = 'ROLLBACK_PLUGIN_STATE_UNEXPECTED';
const settingsDrift = 'ROLLBACK_SETTINGS_DRIFT';
const writersAlive = 'ROLLBACK_WRITERS_ALIVE';
const staleProjection = 'STALE_ROLLBACK_PROJECTION';
const daemonPauses = new Set(['MIGRATION_DAEMON_RUNNING', 'MIGRATION_DAEMON_NOT_RUNNING']);
const actionCodes = new Set([
  pluginState, 'ROLLBACK_DIRECTORY_PLUGIN_MISSING', settingsDrift, writersAlive,
  'ROLLBACK_GATE_BLOCKED', staleProjection, 'ROLLBACK_PROJECTION_READBACK',
  'ROLLBACK_LEASE_LOST', 'ROLLBACK_AGENT_PATH_OVERLAP', 'UNRESOLVED_DIRECT_LAUNCH',
  'ROLLBACK_PROJECTION_CONFLICT', 'PASEO_CLI_FAILED', 'PASEO_CLI_TIMEOUT',
  'PASEO_CLI_BAD_JSON', 'PASEO_CLI_INVALID_INPUT', 'PLUGIN_INSTALL_PATH_INVALID',
  'BACKUP_CORRUPT', 'BOM_FORBIDDEN', 'LINK_FORBIDDEN', 'NON_REGULAR_FILE',
  'MIGRATION_JOURNAL_INCOMPLETE'
]);

function sameDirectory(expected, observed) {
  return typeof observed === 'string' && path.isAbsolute(observed) && path.relative(expected, observed) === '';
}

function classifyPlugin(spec, list) {
  const rows = list.filter(row => row?.id === PLUGIN_ID);
  if (rows.length === 0) return {kind: 'absent', row: null};
  if (rows.length !== 1) fail(pluginState);
  const [row] = rows;
  const identity = row.installation?.identity;
  if (identity?.kind === 'directory' && spec.operation === 'migrate-plugin' &&
      sameDirectory(spec.liveDirectoryPlugin, row.path) && sameDirectory(spec.liveDirectoryPlugin, identity.path)) {
    return {kind: 'directory', row};
  }
  if (identity?.kind === 'git') {
    try {
      pluginInstallPath(spec, row);
    } catch (error) {
      if (error.code === 'PLUGIN_INSTALL_PATH_INVALID') fail(pluginState);
      throw error;
    }
    return {kind: 'git', row};
  }
  fail(pluginState);
}

async function rollbackStep(name, {spec, deps, tx, stepFactory}) {
  const row = forwardRow(tx, name);
  const result = await stepFactory(name, {spec, deps}).rollback(row.journal, row.plan);
  return result.ok ? {ok: true} : {ok: false, code: result.code};
}

function undoInstall(context) {
  const {spec, deps, tx} = context;
  const classify = async () => classifyPlugin(spec, await deps.pluginCli.list());
  return {
    async plan() {
      forwardRow(tx, 'install-git-plugin');
      return {plugin: (await classify()).kind === 'git' ? 'remove' : 'none'};
    },
    async apply() {
      if ((await classify()).kind === 'git') return rollbackStep('install-git-plugin', context);
      return {ok: true};
    },
    async verify() {
      if ((await classify()).kind === 'git') fail(pluginState);
    }
  };
}

function settingsPath(root, name) {
  const file = path.join(root, name);
  if (name.includes('\\') || name.includes(':') || path.relative(root, file).split(path.sep).join('/') !== name ||
      name.split('/').some(part => !part || part === '..')) fail(settingsDrift);
  return file;
}

function settingsTarget(spec, tx, root) {
  const prefix = 'plugin-settings/' + PLUGIN_ID + '/';
  const {files} = forwardRow(tx, 'snapshot-and-mark-maintenance').plan.summary;
  const settings = Object.fromEntries(Object.entries(files)
    .filter(([name]) => name.startsWith(prefix))
    .map(([name, digest]) => [name.slice(prefix.length), digest]));
  const {source, hostFileSha256} = forwardRow(tx, 'export-settings').plan.summary;
  const hasRuntime = Object.hasOwn(settings, 'runtime.json');
  if (source === 'host-settings' ? !hasRuntime || settings['runtime.json'] !== hostFileSha256 :
      source !== 'runtime-derived' || hasRuntime) fail(settingsDrift);
  for (const [name, digest] of Object.entries(settings)) {
    settingsPath(root, name);
    loadObject(spec, digest);
  }
  return settings;
}

function currentSettings(root) {
  noLinks(root);
  const entries = [];
  if (fs.lstatSync(root, {throwIfNoEntry: false})) {
    visitTree(root, (file, name) => {
      const raw = readOrdinary(file);
      if (raw !== null) entries.push([name, sha(raw)]);
    });
  }
  return Object.fromEntries(entries);
}

function restoreSettings(spec, root, settings) {
  const current = currentSettings(root);
  for (const [name, digest] of Object.entries(current)) {
    if (!Object.hasOwn(settings, name) || settings[name] !== digest) fail(settingsDrift);
  }
  for (const [name, digest] of Object.entries(settings)) {
    const file = settingsPath(root, name);
    if (!Object.hasOwn(current, name)) {
      casWrite(file, loadObject(spec, digest), {before: null, after: digest, code: settingsDrift});
    }
  }
}

function reinstallDirectory({spec, deps, tx}) {
  const cli = deps.pluginCli;
  const directory = spec.liveDirectoryPlugin;
  const root = path.join(spec.home, 'plugin-settings', PLUGIN_ID);
  const classify = async () => classifyPlugin(spec, await cli.list());
  return {
    async plan() {
      const remove = forwardRow(tx, 'remove-directory-plugin').plan.summary;
      if (!directory || !sameDirectory(directory, remove.path)) fail(pluginState);
      noLinks(directory);
      if (!fs.lstatSync(directory, {throwIfNoEntry: false})?.isDirectory()) fail('ROLLBACK_DIRECTORY_PLUGIN_MISSING');
      const {kind} = await classify();
      if (kind === 'git') fail(pluginState);
      return {plugin: kind === 'absent' ? 'install' : 'present', directory, settings: settingsTarget(spec, tx, root)};
    },
    async apply({summary}) {
      if ((await classify()).kind === 'absent') await cli.installDirectory(directory);
      const {kind, row} = await classify();
      if (kind !== 'directory') fail(pluginState);
      if (row.enabled !== false) await cli.disable();
      restoreSettings(spec, root, summary.settings);
      return {ok: true};
    },
    async verify({summary}) {
      const {kind, row} = await classify();
      if (kind !== 'directory' || row.enabled !== false) fail(pluginState);
      if (!equal(currentSettings(root), summary.settings)) fail(settingsDrift);
    }
  };
}

function undoDisable(context) {
  const {spec, deps, tx} = context;
  async function state() {
    const original = forwardRow(tx, 'disable-old-plugin').plan.summary;
    const list = await deps.pluginCli.list();
    const {kind} = classifyPlugin(spec, list);
    const current = deps.pluginRevision(list);
    const expectedKind = spec.operation === 'migrate-plugin' ? 'directory' : 'git';
    if (kind !== expectedKind || !current.found || current.kind !== original.kind ||
        current.currentRevision !== original.currentRevision) fail(pluginState);
    return {original, current};
  }
  return {
    async plan() {
      const {original, current} = await state();
      if (original.enabled !== true) return {plugin: 'keep'};
      return {plugin: current.enabled === true ? 'already' : 'enable'};
    },
    async apply() {
      const {original, current} = await state();
      if (original.enabled === true && current.enabled !== true) return rollbackStep('disable-old-plugin', context);
      return {ok: true};
    },
    async verify() {
      const {original, current} = await state();
      if (current.enabled !== (original.enabled === true)) fail(pluginState);
    }
  };
}

function receiptsMatch(io, summary) {
  return equal(io.receipts(), {hashes: summary.receipts, processExits: summary.processExits});
}

function assertProjectionMatches(projection, summary, reviewed) {
  if (Object.keys(projection.agents).length !== Object.keys(summary.agents).length) fail(staleProjection);
  for (const [key, digest] of Object.entries(projection.agents)) {
    if (!Object.hasOwn(summary.agents, key) ||
        (digest !== summary.agents[key] && digest !== reviewed.get(key)?.after)) fail(staleProjection);
  }
  for (const change of projection.changes) {
    if (!equal(describeProjection(change), reviewed.get(change.key))) fail(staleProjection);
  }
}

function projectSessions({spec, deps}) {
  const assertStopped = () => {
    if (Object.values(deps.inventory(spec)).some(rows => rows.length !== 0)) fail(writersAlive);
  };
  const preflight = () => {
    assertStopped();
    if (fs.lstatSync(path.join(spec.registry, 'coordinator.lock'), {throwIfNoEntry: false})) fail(writersAlive);
  };
  const projectionIO = () => rollbackProjectionIO(spec, {
    noLinks, read: readOrdinary, agentsRoot: migrationAgentsRoot(spec), preserveExistingBinding: true,
    write(file, output, before) {
      return casWrite(file, output, {before, after: sha(output), code: staleProjection});
    }
  });
  return {
    async plan() {
      preflight();
      const {safe, active} = await deps.registryGate(spec);
      if (safe !== true || active.length) fail('ROLLBACK_GATE_BLOCKED');
      const io = projectionIO();
      return withRegistryLock(spec, () => {
        const receipts = io.receipts();
        const projection = io.plan();
        return {
          agents: projection.agents, receipts: receipts.hashes, processExits: receipts.processExits,
          changes: projection.changes.map(describeProjection)
        };
      });
    },
    async apply({summary}) {
      preflight();
      const io = projectionIO();
      return withRegistryLock(spec, async owner => {
        if (!receiptsMatch(io, summary)) fail(staleProjection);
        const projection = io.plan();
        const reviewed = new Map(summary.changes.map(change => [change.key, change]));
        assertProjectionMatches(projection, summary, reviewed);
        for (const change of projection.changes) {
          if (change.raw !== null) storeObject(spec, change.raw);
          await io.apply(change, reviewed.get(change.key), owner, assertStopped);
        }
        return {ok: true};
      });
    },
    verify({summary}) {
      preflight();
      const io = projectionIO();
      if (io.plan().changes.length !== 0 || !receiptsMatch(io, summary)) fail('ROLLBACK_PROJECTION_READBACK');
    }
  };
}

const actions = {
  'undo-install-git-plugin': undoInstall,
  'reinstall-directory-plugin': reinstallDirectory,
  'undo-disable-old-plugin': undoDisable,
  'project-sessions': projectSessions
};

export function pluginRollbackActionFactory(id, context) {
  if (!Object.hasOwn(actions, id)) return null;
  const step = actions[id](context);
  function invoke(run) {
    return async (...args) => {
      try {
        await requireDaemon(context.deps, ROLLBACK_ACTIONS[id].needs);
        return await run(...args);
      } catch (error) {
        if (error?.message === 'MIGRATION_DAEMON_STATE' && daemonPauses.has(error.pause)) throw error;
        if (actionCodes.has(error?.code) && typeof error.errno !== 'number' && typeof error.syscall !== 'string') {
          return {ok: false, code: error.code};
        }
        return {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail: typeof error?.code === 'string' ? error.code : null};
      }
    };
  }
  return {
    id,
    plan: invoke(async () => {
      const summary = await step.plan();
      return {ok: true, summary, digest: migrationReviewHash(summary)};
    }),
    apply: invoke(step.apply),
    verify: invoke(async plan => {
      await step.verify(plan);
      return {ok: true, code: null};
    })
  };
}
