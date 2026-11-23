import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isolationTree, processParents} from './process-tree.mjs';

const win = path.win32;
const tmp = 'D:\\CCSwitch\\tmp';
const official = 'C:\\Program Files\\Paseo';
export const protectedPorts = Object.freeze([6767, 16868, 18468, 18470, 19468, 19660, 19662]);
const runRoot = /^e2e[123]-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const confinedFields = [
  'home', 'config', 'state', 'stateRoot', 'registry', 'install', 'backup', 'evidence', 'privateRoot',
  'oldRuntime', 'settings', 'legacyManifest', 'source', 'reviewedCli', 'claudePath',
];

export function blocked(code, detail) {
  return Object.assign(new Error(detail ? `${code} ${detail}` : code), {code, detail});
}

export function absoluteWindowsPath(value) {
  if (typeof value !== 'string' || !/^[a-z]:[\\/]/i.test(value) || /[\u0000-\u001f:*?"<>|]/.test(value.slice(2))) return null;
  const parts = value.slice(3).split(/[\\/]+/);
  if (parts.some(part => part === '..' || (part && part !== '.' && /[. ]$/.test(part)) || device.test(part))) return null;
  return win.normalize(value).replace(/[\\/]+$/, '').toLowerCase();
}

export function inRoot(root, file) {
  const base = absoluteWindowsPath(root);
  const target = absoluteWindowsPath(file);
  return Boolean(base && target?.startsWith(base + '\\'));
}

export function localSourcePath(remote) {
  if (typeof remote !== 'string' || !remote.startsWith('file:///') || /[?#\\]/.test(remote)) return null;
  try {
    return absoluteWindowsPath(fileURLToPath(remote, {windows: true}));
  } catch {
    return null;
  }
}

export function checkOrdinaryPath(file, {allowHardlinks = false} = {}) {
  const normalized = absoluteWindowsPath(file);
  if (!normalized) throw blocked('E2E_SPEC_PATH', 'invalid path');
  const drive = win.parse(file).root;
  const parts = win.relative(drive, file).split('\\').filter(Boolean);
  let current = drive;
  for (const part of parts) {
    current = win.join(current, part);
    const stat = fs.lstatSync(current, {throwIfNoEntry: false});
    if (!stat) return;
    if (stat.isSymbolicLink() || (stat.isFile() && stat.nlink !== 1 && !allowHardlinks) ||
      absoluteWindowsPath(fs.realpathSync.native(current)) !== absoluteWindowsPath(current)) {
      throw blocked('E2E_SPEC_PATH', 'linked or aliased path ' + win.basename(current));
    }
  }
}

export function saveIsolationState(file, pending, state) {
  checkOrdinaryPath(pending);
  fs.writeFileSync(pending, JSON.stringify(state, null, 2), {flag: 'wx'});
  const until = Date.now() + 500;
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  try {
    for (;;) {
      try {
        fs.renameSync(pending, file);
        return;
      } catch (error) {
        if (!['EPERM', 'EBUSY'].includes(error.code) || Date.now() >= until) throw error;
        Atomics.wait(sleep, 0, 0, 20);
      }
    }
  } catch (error) {
    try {
      fs.unlinkSync(pending);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Failed to publish and remove pending isolation state');
    }
    throw error;
  }
}

export function validateSpecPaths(env, spec, {rehearsal = false, checkPath = () => {}} = {}) {
  const require = (ok, field) => {
    if (!ok) throw blocked('E2E_SPEC_PATH', field);
  };
  const root = validateRunRoot(env.root);
  const home = absoluteWindowsPath(env.home);
  require(home === win.join(root, 'home'), 'env.home');
  require(absoluteWindowsPath(spec.home) === home, 'home');
  require(absoluteWindowsPath(spec.config) === win.join(home, 'config.json'), 'config');
  require(absoluteWindowsPath(spec.paseoInstallRoot) === official.toLowerCase(), 'paseoInstallRoot');
  require(absoluteWindowsPath(spec.claudePath) === win.join(root, 'no-claude', 'claude.exe'), 'claudePath');

  function confined(value, field) {
    require(inRoot(root, value), field);
    checkPath(value);
  }
  for (const field of confinedFields) {
    if (rehearsal && field === 'stateRoot' && spec[field] === undefined) continue;
    confined(spec[field], field);
  }
  const node = absoluteWindowsPath(spec.nodePath);
  require(node && win.basename(node) === 'node.exe' && !node.split('\\').some(part => ['.claude', '.paseo'].includes(part)) &&
    !/^d:\\ccswitch\\remoteagent\\terminal-chat/i.test(node), 'nodePath');
  checkPath(spec.nodePath);
  if (rehearsal) {
    require(absoluteWindowsPath(spec.rehearsalRoot) === root, 'rehearsalRoot');
  } else {
    confined(spec.rollbackArtifact?.path, 'rollbackArtifact.path');
    confined(localSourcePath(spec.remote), 'remote');
    require(Array.isArray(spec.protectedPaths), 'protectedPaths');
    for (const file of spec.protectedPaths) confined(file, 'protectedPaths');
    require(spec.operation !== 'migrate-plugin' || spec.legacyHistory, 'legacyHistory');
  }
  if (Object.hasOwn(spec, 'liveDirectoryPlugin')) confined(spec.liveDirectoryPlugin, 'liveDirectoryPlugin');
  if (Object.hasOwn(spec, 'legacyHistory')) {
    confined(spec.legacyHistory?.sourceRoot, 'legacyHistory.sourceRoot');
    confined(spec.legacyHistory?.archiveParent, 'legacyHistory.archiveParent');
  }
  return spec;
}

export function validateRunRoot(value) {
  const root = absoluteWindowsPath(value);
  if (!root || win.dirname(root) !== tmp.toLowerCase() || !runRoot.test(win.basename(root))) {
    throw blocked('E2E_SPEC_PATH', 'root');
  }
  return root;
}

export function availablePorts(listeners, excludePorts = []) {
  const occupied = new Set([...listeners.map(row => row.port), ...excludePorts]);
  return Array.from({length: 10_000}, (_, index) => 20_000 + index).filter(port => !occupied.has(port));
}

export function validateDaemonPidLock(env, lock, processes, identities) {
  if (lock === null) return;
  if (!Number.isSafeInteger(lock?.pid) || lock.pid <= 0 || lock.listen !== `127.0.0.1:${env.port}`) {
    throw blocked('E2E_DAEMON_PID_LOCK', 'invalid lock or endpoint');
  }
  const owner = processes.find(row => row.pid === lock.pid);
  if (owner && (!owner.createdAt || !identities.some(row => row.pid === owner.pid && row.createdAt === owner.createdAt))) {
    throw blocked('E2E_DAEMON_PID_LOCK', 'live process is not registered');
  }
}

export function classifyDaemonListeners(listeners, tree, {port, reserved = []}, {expectedReserved = [], candidatePids = []} = {}) {
  const owners = new Map(tree.filter(item => item.createdAt).map(item => [item.pid, item]));
  const candidates = new Set(candidatePids);
  const plan = new Map(expectedReserved.map(item => [item.port, item]));
  const seenExpected = new Set();
  const additional = [];
  const violations = [];
  for (const listener of listeners) {
    const owner = owners.get(listener.pid);
    const local = listener.address === '127.0.0.1' || listener.address === '::1';
    const record = {...listener, createdAt: owner?.createdAt, exe: owner?.executable};
    const isReserved = reserved.includes(listener.port);
    if (listener.port === port) {
      if (!owner || listener.address !== '127.0.0.1') violations.push({...record, reason: 'daemon-listener-identity'});
    } else if (isReserved || owner || candidates.has(listener.pid)) {
      if (isReserved) seenExpected.add(listener.port);
      const expected = plan.get(listener.port);
      if (!local || !owner?.executable || protectedPorts.includes(listener.port)) {
        violations.push({...record, reason: 'extra-listener-boundary'});
      } else if (isReserved) {
        if (expected?.pid !== owner.pid || expected.createdAt !== owner.createdAt) {
          violations.push({...record, reason: 'reserved-listener-identity'});
        }
      } else additional.push(record);
    }
  }
  for (const item of expectedReserved) {
    if (!reserved.includes(item.port) || !seenExpected.has(item.port)) violations.push({...item, reason: 'expected-reserved-listener-missing'});
  }
  return {additional, violations};
}

export function readScopedJson(env, file) {
  validateRunRoot(env.root);
  if (!inRoot(env.root, file)) throw blocked('E2E_SPEC_PATH', 'JSON file');
  checkOrdinaryPath(file);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function requireIsolatedProfile(env) {
  validateRunRoot(env.root);
  const profile = win.join(env.root, 'profile');
  for (const field of ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) {
    const value = process.env[field];
    if (absoluteWindowsPath(value) !== absoluteWindowsPath(profile) && !inRoot(profile, value)) {
      throw blocked('E2E_ISOLATION_NOT_READY', field);
    }
  }
  for (const field of ['PASEO_HOME', 'PASEO_HOST', 'PASEO_TERMINAL_ID', 'TERMINAL_CHAT_MANAGED_SESSION']) {
    if (Object.hasOwn(process.env, field)) throw blocked('E2E_ISOLATION_NOT_READY', field);
  }
}

export function proveDaemonAdoption(env, {lock, status, start, since, snapshot, protectedProcessIds, owners, previous}) {
  function require(ok, reason) {
    if (!ok) throw blocked('BLOCKED', reason);
  }
  const endpoint = `127.0.0.1:${env.port}`;
  const found = snapshot.processes.find(row => row.pid === lock?.pid);
  const at = Date.parse(found?.createdAt);
  const already = previous && previous.pid === found?.pid && previous.createdAt === found?.createdAt;
  require(Number.isFinite(at) && Number.isSafeInteger(lock?.pid) && lock.pid > 0 && lock.listen === endpoint &&
    status?.localDaemon === 'running' && status?.connectedDaemon === 'reachable' && status.desktopManaged === false &&
    status.pid === lock.pid && status.listen === endpoint && absoluteWindowsPath(status.home) === absoluteWindowsPath(env.home), 'daemon PID, home or listener drift');
  require(already || (start?.pid === lock.pid && start.listen === endpoint && start.action === 'started' &&
    absoluteWindowsPath(start.home) === absoluteWindowsPath(env.home) && at >= since), 'daemon start identity');
  const tree = isolationTree(snapshot.processes, [found]);
  const listeners = snapshot.listeners.filter(row => row.port === env.port);
  require(listeners.length && listeners.every(row => row.address === '127.0.0.1' && tree.some(proc => proc.pid === row.pid)), 'daemon listener ownership');
  require(!tree.some(row => protectedProcessIds.has(`${row.pid}@${row.createdAt}`)) &&
    !snapshot.listeners.some(row => row.port !== env.port && tree.some(proc => proc.pid === row.pid)), 'daemon tree intersects protected listeners');
  const ownerIds = new Set(owners.map(row => `${row.pid}@${row.createdAt}`));
  const parents = [];
  let ancestry = 'unavailable';
  const [, ...chain] = processParents(found, new Map(snapshot.processes.map(row => [row.pid, row])));
  for (const parent of chain) {
    parents.push(parent.pid);
    if (ownerIds.has(`${parent.pid}@${parent.createdAt}`)) {
      ancestry = 'matched';
      break;
    }
    require(parent.parent > 0, 'available daemon parent chain is outside the run');
  }
  return {pid: found.pid, createdAt: found.createdAt, listen: status.listen,
    tree: tree.map(({pid, createdAt}) => ({pid, createdAt})), ancestry, parents};
}
