import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify, parseArgs} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {commandFor} from '../stage/terminal-chat/native-identity.mjs';
import {confirmOwnerProcessAlive, foregroundWorkAlive, ownerProcessAlive, processCreated} from '../stage/terminal-chat/process-created.mjs';

const exec = promisify(execFile);
const defaultId = 'terminal-claude-provider';
const hash = /^[a-f0-9]{40}$/;

function read(file, missing) {
  try {return JSON.parse(fs.readFileSync(file, 'utf8'));} catch (error) {
    if (error.code === 'ENOENT' && arguments.length === 2) return missing;
    throw error;
  }
}

function list(directory) {
  try {return fs.readdirSync(directory, {withFileTypes: true});} catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

export async function activeUpgradeWork(registry) {
  const foreground = path.join(registry, 'foreground');
  const interactions = path.join(registry, 'interactions');
  const busy = [];
  for (const entry of list(foreground)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const file = path.join(foreground, entry.name);
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat?.isFile() || stat.nlink !== 1) continue;
    let row;
    try {row = read(file, null);} catch (error) {if (!(error instanceof SyntaxError)) throw error;}
    if (await foregroundWorkAlive(row, stat.mtimeMs)) {
      busy.push({kind: 'foreground', id: entry.name});
    }
  }
  for (const run of list(interactions)) {
    if (!run.isDirectory()) continue;
    const directory = path.join(interactions, run.name);
    for (const entry of list(directory)) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const card = read(path.join(directory, entry.name), null);
      if (card?.state === 'pending' && !(Number.isFinite(card.deadline) && Date.now() >= card.deadline) &&
          (!card.owner?.pid || ownerProcessAlive(card.owner))) {
        busy.push({kind: 'approval', id: entry.name});
      }
    }
  }
  return busy;
}

function failure(code, message, details = {}) {
  return Object.assign(Error(message), {code, ...details});
}

function sameLock(a, b) {
  return a?.isFile() && b?.isFile() && a.dev === b.dev && a.ino === b.ino;
}

function isLockOwnerRecord(row) {
  return row?.v === 1 && Number.isSafeInteger(row.pid) && row.pid > 0 && /^\d+$/.test(row.processCreated ?? '') &&
    Number.isFinite(Date.parse(row.at));
}

async function acquireLock(file, signal) {
  const created = await processCreated(process.pid);
  if (!created) throw failure('HOT_UPDATE_IDENTITY_UNAVAILABLE', 'Could not resolve this updater process creation time');
  for (let attempt = 0; attempt < 5; attempt++) {
    signal?.throwIfAborted();
    let fd;
    try {fd = fs.openSync(file, 'wx');} catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const first = fs.lstatSync(file, {bigint:true, throwIfNoEntry:false});
      if (!first) continue;
      let row;
      if (first.isFile() && first.nlink === 1n) {
        try {row = read(file, null);} catch (error) {if (!(error instanceof SyntaxError)) throw error;}
      }
      const identified = isLockOwnerRecord(row);
      const reclaimable = first.isFile() && first.nlink === 1n &&
        (identified ? !await confirmOwnerProcessAlive(row) : Date.now() - Number(first.mtimeMs) >= 2000);
      const latest = fs.lstatSync(file, {bigint:true, throwIfNoEntry:false});
      if (!latest) continue;
      if (sameLock(first, latest) && first.mtimeNs === latest.mtimeNs && first.size === latest.size) {
        if (!reclaimable) {
          const owner = identified ? 'PID ' + row.pid : 'an updater publishing its identity or an unrecognized owner';
          throw failure('HOT_UPDATE_LOCKED', `Hot update held by ${owner} at ${file}. Wait for it to finish, then retry.`);
        }
        signal?.throwIfAborted();
        try {fs.unlinkSync(file);} catch (error) {if (error.code !== 'ENOENT') throw error;}
      }
      continue;
    }
    try {
      fs.writeFileSync(fd, JSON.stringify({v:1,pid:process.pid,processCreated:created,at:new Date().toISOString()})+'\n');
      return fd;
    } catch (error) {
      releaseLock(file, fd);
      throw error;
    }
  }
  throw failure('HOT_UPDATE_LOCKED', `Hot update lock at ${file} changed repeatedly. Wait for the active updater, then retry.`);
}

function releaseLock(file, fd) {
  try {
    if (sameLock(fs.fstatSync(fd,{bigint:true}),fs.lstatSync(file,{bigint:true,throwIfNoEntry:false}))) fs.unlinkSync(file);
  } finally {
    fs.closeSync(fd);
  }
}

function runPaseo(program, home, args, options) {
  const command = commandFor(program, args);
  const env = {...process.env, PASEO_HOME: home};
  delete env.PASEO_HOST;
  return exec(command.program, command.args, {env, windowsHide: true,
    windowsVerbatimArguments: command.windowsVerbatimArguments, maxBuffer: 1024 * 1024, ...options});
}

function defaultProgram() {
  if (process.platform !== 'win32') return 'paseo';
  const bin = ['Paseo', 'resources', 'bin', 'paseo.cmd'];
  const system = path.join('C:\\Program Files', ...bin);
  const configured = process.env.ProgramFiles && path.join(process.env.ProgramFiles, ...bin);
  const local = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', ...bin);
  return [configured, local, system].find(candidate => candidate && fs.existsSync(candidate)) ?? (configured || system);
}

async function installedRevision(program, home, pluginId, signal) {
  try {
    const {stdout} = await runPaseo(program, home, ['plugin', 'ls', '--json'], {signal, timeout: 60000});
    const parsed = JSON.parse(stdout);
    const rows = Array.isArray(parsed) ? parsed : parsed?.items;
    const revision = Array.isArray(rows) && rows.find(row => row?.id === pluginId)?.installation?.currentRevision;
    return typeof revision === 'string' && hash.test(revision) ? revision : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

function fallbackRevision(pointer, lastUpdate, rollbackRef) {
  let published;
  try {published = read(pointer, null)?.commit;} catch (error) {if (!(error instanceof SyntaxError)) throw error;}
  const recorded = lastUpdate?.toCommit;
  const publishedValid = typeof published === 'string' && hash.test(published);
  if (publishedValid && published !== rollbackRef) return published;
  return typeof recorded === 'string' && hash.test(recorded) ? recorded : published;
}

async function paseoUpdate(program, home, pluginId, ref, check) {
  const args = ['plugin', 'update', pluginId, ...(ref ? ['--ref', ref] : []), check ? '--check' : '--yes', '--json'];
  let stdout;
  try {
    ({stdout} = await runPaseo(program, home, args));
  } catch (error) {
    throw failure('PASEO_UPDATE_FAILED', String(error.stderr || error.stdout || error.message).trim());
  }
  const parsed = JSON.parse(stdout);
  const result = (Array.isArray(parsed) ? parsed : parsed.items)?.find(item => item.id === pluginId);
  if (!result || result.outcome === 'error') throw failure('PASEO_UPDATE_FAILED', result?.error ?? 'Paseo returned no update result');
  return result;
}

export async function hotUpdate(options, {signal} = {}) {
  const home = path.resolve(options.home ?? (process.env.PASEO_HOME || path.join(os.homedir(), '.paseo')));
  const pluginId = options['plugin-id'] ?? defaultId;
  const program = options['paseo-cmd'] ? path.resolve(options['paseo-cmd']) : defaultProgram();
  const description = read(path.join(home, 'plugin-data', pluginId, 'trusted-roots.json'), null);
  const stateRoot = options['state-root'] ?? description?.stateRoot;
  if (!stateRoot || !path.isAbsolute(stateRoot)) throw Error('Provide an absolute --state-root or install trusted-roots.json');
  const pointer = path.join(stateRoot, 'current-plugin.json');
  const historyFile = path.join(stateRoot, 'hot-update-history.json');
  const timeoutMs = Number(options['wait-timeout'] ?? 120000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 0) throw Error('Invalid --wait-timeout');
  const configuredRuntime = description?.runtimeFile ??
    read(path.join(stateRoot, 'terminal-chat-activation.json'), null)?.registry;
  const registry = description?.runtimeFile && path.isAbsolute(configuredRuntime)
    ? path.dirname(configuredRuntime) : configuredRuntime;
  if (!registry || !path.isAbsolute(registry)) throw Error('Trusted registry location is unavailable');
  const resolveRef = history => {
    if (!Array.isArray(history)) throw Error('Invalid hot update history');
    if (!options.rollback || options.ref) return options.ref;
    const previous = history.findLast(row => row.action === 'update' && hash.test(row.fromCommit ?? ''));
    if (!previous) throw failure('ROLLBACK_UNAVAILABLE', 'No previous successful update to roll back');
    return previous.fromCommit;
  };
  if (options.check) {
    const ref = resolveRef(read(historyFile, []));
    return {action: 'check', busy: await activeUpgradeWork(registry), result: await paseoUpdate(program, home, pluginId, ref, true)};
  }
  const lock = path.join(stateRoot, 'hot-update.lock');
  const fd = await acquireLock(lock, signal);
  try {
    const history = read(historyFile, []);
    const ref = resolveRef(history);
    const deadline = Date.now() + timeoutMs;
    while (!options.force) {
      signal?.throwIfAborted();
      const busy = await activeUpgradeWork(registry);
      if (!busy.length) break;
      if (Date.now() >= deadline) throw failure('PLUGIN_BUSY', 'Active turn or pending approval. Retry when idle or use --force.', {busy});
      await wait(Math.min(1000, deadline - Date.now()), undefined, {signal});
    }
    signal?.throwIfAborted();
    const before = await installedRevision(program, home, pluginId, signal) ??
      fallbackRevision(pointer, history.at(-1), options.rollback ? ref : undefined);
    if (typeof before !== 'string' || !hash.test(before)) throw Error('Current plugin commit is unavailable');
    signal?.throwIfAborted();
    const result = await paseoUpdate(program, home, pluginId, ref, false);
    if (result.outcome === 'current' || result.outcome === 'installed-newer') return {action: 'unchanged', result};
    const after = result.plugin?.installation?.currentRevision;
    if (result.outcome !== 'updated' || typeof after !== 'string' || !hash.test(after) || before === after ||
        (options.rollback && hash.test(ref ?? '') && after !== ref)) {
      throw failure('PASEO_UPDATE_UNCONFIRMED', 'Paseo did not confirm the requested version change');
    }
    const row = {at: new Date().toISOString(), action: options.rollback ? 'rollback' : 'update',
      fromCommit: before, toCommit: after, ref: ref ?? null};
    await atomicJson(historyFile, [...history, row]);
    return {...row, ...(result.warning ? {warning: result.warning} : {})};
  } finally {
    releaseLock(lock, fd);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const interrupt = new AbortController();
  const onInterrupt = () => interrupt.abort(failure('HOT_UPDATE_INTERRUPTED', 'Hot update interrupted'));
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onInterrupt);
  try {
    const {values} = parseArgs({options: {
      home: {type: 'string'}, 'paseo-cmd': {type: 'string'}, 'state-root': {type: 'string'},
      'plugin-id': {type: 'string'}, ref: {type: 'string'}, 'wait-timeout': {type: 'string'},
      check: {type: 'boolean'}, rollback: {type: 'boolean'}, force: {type: 'boolean'}, json: {type: 'boolean'},
    }});
    const result = await hotUpdate(values, {signal:interrupt.signal});
    console.log(JSON.stringify(result, null, values.json ? 0 : 2));
  } catch (error) {
    if (interrupt.signal.aborted && (error === interrupt.signal.reason || error.name === 'AbortError')) error = interrupt.signal.reason;
    const result = {code: error.code ?? 'HOT_UPDATE_FAILED', message: error.message, ...(error.busy ? {busy: error.busy} : {})};
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onInterrupt);
  }
}
