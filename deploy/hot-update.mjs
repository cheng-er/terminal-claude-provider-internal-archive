import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify, parseArgs} from 'node:util';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {commandFor} from '../stage/terminal-chat/native-identity.mjs';
import {ownerProcessAlive} from '../stage/terminal-chat/process-created.mjs';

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

export function activeUpgradeWork(registry) {
  const managed = path.join(registry, 'managed');
  const interactions = path.join(registry, 'interactions');
  const busy = [];
  for (const entry of list(managed)) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const row = read(path.join(managed, entry.name), null);
    if (row?.state === 'foreground' && Number.isSafeInteger(row.pid) && row.pid > 0 && ownerProcessAlive(row)) {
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

async function paseoUpdate(program, home, pluginId, ref, check) {
  const args = ['plugin', 'update', pluginId, ...(ref ? ['--ref', ref] : []), check ? '--check' : '--yes', '--json'];
  const command = commandFor(program, args);
  const env = {...process.env, PASEO_HOME: home};
  delete env.PASEO_HOST;
  let stdout;
  try {
    ({stdout} = await exec(command.program, command.args, {env, windowsHide: true,
      windowsVerbatimArguments: command.windowsVerbatimArguments, maxBuffer: 1024 * 1024}));
  } catch (error) {
    throw failure('PASEO_UPDATE_FAILED', String(error.stderr || error.stdout || error.message).trim());
  }
  const parsed = JSON.parse(stdout);
  const result = (Array.isArray(parsed) ? parsed : parsed.items)?.find(item => item.id === pluginId);
  if (!result || result.outcome === 'error') throw failure('PASEO_UPDATE_FAILED', result?.error ?? 'Paseo returned no update result');
  return result;
}

export async function hotUpdate(options) {
  const home = path.resolve(options.home ?? (process.env.PASEO_HOME || path.join(os.homedir(), '.paseo')));
  const pluginId = options['plugin-id'] ?? defaultId;
  const program = options['paseo-cmd'] ? path.resolve(options['paseo-cmd']) :
    process.platform === 'win32' ? path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Paseo', 'resources', 'bin', 'paseo.cmd') : 'paseo';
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
    return {action: 'check', busy: activeUpgradeWork(registry), result: await paseoUpdate(program, home, pluginId, ref, true)};
  }
  const lock = path.join(stateRoot, 'hot-update.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    const history = read(historyFile, []);
    const ref = resolveRef(history);
    const deadline = Date.now() + timeoutMs;
    while (!options.force) {
      const busy = activeUpgradeWork(registry);
      if (!busy.length) break;
      if (Date.now() >= deadline) throw failure('PLUGIN_BUSY', 'Active turn or pending approval. Retry when idle or use --force.', {busy});
      await wait(Math.min(1000, deadline - Date.now()));
    }
    const before = read(pointer, null)?.commit;
    if (!hash.test(before ?? '')) throw Error('Current plugin commit is unavailable');
    const result = await paseoUpdate(program, home, pluginId, ref, false);
    if (result.outcome === 'current' || result.outcome === 'installed-newer') return {action: 'unchanged', result};
    const after = result.plugin?.installation?.currentRevision;
    if (result.outcome !== 'updated' || !hash.test(after ?? '') || before === after) {
      throw failure('PASEO_UPDATE_UNCONFIRMED', 'Paseo did not confirm the requested version change');
    }
    const row = {at: new Date().toISOString(), action: options.rollback ? 'rollback' : 'update',
      fromCommit: before, toCommit: after, ref: ref ?? null};
    await atomicJson(historyFile, [...history, row]);
    return {...row, ...(result.warning ? {warning: result.warning} : {})};
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const {values} = parseArgs({options: {
      home: {type: 'string'}, 'paseo-cmd': {type: 'string'}, 'state-root': {type: 'string'},
      'plugin-id': {type: 'string'}, ref: {type: 'string'}, 'wait-timeout': {type: 'string'},
      check: {type: 'boolean'}, rollback: {type: 'boolean'}, force: {type: 'boolean'}, json: {type: 'boolean'},
    }});
    const result = await hotUpdate(values);
    console.log(JSON.stringify(result, null, values.json ? 0 : 2));
  } catch (error) {
    const result = {code: error.code ?? 'HOT_UPDATE_FAILED', message: error.message, ...(error.busy ? {busy: error.busy} : {})};
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  }
}
