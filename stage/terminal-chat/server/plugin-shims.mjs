import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {writeUpgradeRecord} from './upgrade-record.mjs';
import {assertNoReparsePoint} from './trusted-path.mjs';

const targets = {
  'hook-register-shim.mjs': 'hook/register.mjs',
  'hook-notify-shim.mjs': 'hook/notify.mjs',
  'native-cli-shim.mjs': 'native-identity.mjs',
};

function managedLayout(pathApi, root, pluginRoot) {
  if (typeof pluginRoot !== 'string' || !pathApi.isAbsolute(pluginRoot)) return false;
  const rel = pathApi.relative(root, pluginRoot);
  if (!rel || pathApi.isAbsolute(rel)) return false;
  const [version, ...layout] = rel.split(pathApi.sep);
  if (!version || version === '.' || version === '..' || version.includes(':')) return false;
  if (pathApi.dirname(pathApi.resolve(root, version)).toLowerCase() !== pathApi.resolve(root).toLowerCase()) return false;
  return layout.length === 0 || layout.join('/') === 'checkout/stage/terminal-chat';
}

export function checkShimEntry(fsApi, pathApi, file) {
  const resolved = pathApi.resolve(file);
  for (let entry = resolved; ; entry = pathApi.dirname(entry)) {
    const stat = fsApi.lstatSync(entry);
    const wrongType = entry === resolved ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory();
    if (stat.isSymbolicLink() || wrongType ||
        fsApi.realpathSync.native(entry).toLowerCase() !== entry.toLowerCase()) {
      throw Error('PLUGIN_SHIM_INVALID_PATH');
    }
    if (entry === pathApi.dirname(entry)) return resolved;
  }
}

function ordinary(file, directory = false) {
  const resolved = path.resolve(file);
  const stat = fs.lstatSync(resolved);
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
      stat.isSymbolicLink() || fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) {
    throw Error('PLUGIN_SHIM_INVALID_PATH');
  }
  assertNoReparsePoint(resolved);
}

function shimSource(installRoot, target) {
  const forward = target === targets['native-cli-shim.mjs']
    ? 'export async function runNativeCli(...args) { return (await load()).runNativeCli(...args); }'
    : 'await load();';
  return `import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
const root = ${JSON.stringify(installRoot)};
const target = ${JSON.stringify(target)};
${managedLayout.toString()}
${checkShimEntry.toString()}
async function load() {
  const pointer = checkShimEntry(fs, path, path.join(import.meta.dirname, '..', 'current-plugin.json'));
  const {v, pluginRoot} = JSON.parse(fs.readFileSync(pointer, 'utf8'));
  if (v !== 1 || !managedLayout(path, root, pluginRoot)) throw Error('PLUGIN_SHIM_INVALID_ROOT');
  const entry = checkShimEntry(fs, path, path.join(pluginRoot, target));
  if (target !== 'native-identity.mjs') process.argv[1] = entry;
  return import(pathToFileURL(entry).href);
}
${forward}
`;
}

function installationRoot(paseoHome = process.env.PASEO_HOME || path.join(os.homedir(), '.paseo')) {
  return path.resolve(paseoHome, 'plugins', 'terminal-claude-provider');
}

export function usesManagedShims(pluginRoot) {
  return managedLayout(path, installationRoot(), pluginRoot);
}

export async function preparePluginShims(stateRoot, pluginRoot, commit) {
  const installRoot = installationRoot();
  if (!managedLayout(path, installRoot, pluginRoot)) throw Error('PLUGIN_SHIM_INVALID_ROOT');
  const hostHome = path.resolve(installRoot, '..', '..');
  const relativeState = path.relative(hostHome, stateRoot);
  if (!path.isAbsolute(relativeState) && relativeState.split(path.sep)[0] !== '..') throw Error('PLUGIN_SHIM_INVALID_STATE');
  ordinary(pluginRoot, true);
  for (const entry of ['sdk/manifest.json', 'bridge.mjs']) ordinary(path.join(pluginRoot, entry));
  ordinary(stateRoot, true);
  const shims = path.join(stateRoot, 'shims');
  try {fs.mkdirSync(shims);} catch (error) {if (error.code !== 'EEXIST') throw error;}
  ordinary(shims, true);
  for (const [name, target] of Object.entries(targets)) {
    const file = path.join(shims, name);
    const source = shimSource(installRoot, target);
    if (fs.lstatSync(file, {throwIfNoEntry: false})) {
      ordinary(file);
      if (fs.readFileSync(file, 'utf8') === source) continue;
    }
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      fs.writeFileSync(temp, source, {flag: 'wx'});
      fs.renameSync(temp, file);
    } finally {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    }
  }
}

export async function commitCurrentPlugin(stateRoot, pluginRoot, commit, {signal} = {}) {
  signal?.throwIfAborted();
  await writeUpgradeRecord(path.join(stateRoot, 'current-plugin.json'), {v: 1, pluginRoot, commit, updatedAt: new Date().toISOString()});
}

export async function syncCurrentPlugin(stateRoot, pluginRoot, commit) {
  await preparePluginShims(stateRoot, pluginRoot, commit);
  await commitCurrentPlugin(stateRoot, pluginRoot, commit);
}
