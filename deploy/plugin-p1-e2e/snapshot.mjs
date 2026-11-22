import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {pathToFileURL} from 'node:url';
import {blocked, checkOrdinaryPath, inRoot, validateRunRoot} from './isolated-env-ext.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const escapePattern = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const checkout = new RegExp(`(<ROOT>/home/plugins/terminal-claude-provider/)${uuid}(?=/checkout(?:/|$))`, 'gi');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keyOrder = entries => entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);

export function normalizeSnapshot(value, {root, ports, revisions}) {
  const absolute = root.replaceAll('\\', '/');
  const rootURL = pathToFileURL(root, {windows: true}).href;
  const rootPath = new RegExp(escapePattern(absolute) + '(?=/|$|["\\s])', 'gi');
  const rootUri = new RegExp(escapePattern(rootURL) + '(?=/|$|["\\s])', 'gi');
  const numbers = Object.entries(ports);
  function normalize(entry) {
    if (Array.isArray(entry)) return entry.map(normalize);
    if (object(entry)) return Object.fromEntries(keyOrder(Object.entries(entry)).map(([key, val]) => [normalize(key), normalize(val)]));
    if (typeof entry === 'number') {
      const port = numbers.find(([, number]) => entry === number);
      return port ? `<PORT:${port[0]}>` : entry;
    }
    if (typeof entry !== 'string') return entry;
    const slashForm = entry.replaceAll('\\', '/');
    let result = rootPath.test(slashForm) || rootUri.test(slashForm) ? slashForm : entry;
    rootPath.lastIndex = 0;
    rootUri.lastIndex = 0;
    result = result.replace(rootUri, '<ROOT>').replace(rootPath, '<ROOT>').replace(checkout, '$1<UUID>');
    for (const [index, revision] of revisions.entries()) {
      result = result.replace(new RegExp(`(?<![0-9a-f])${escapePattern(revision)}(?![0-9a-f])`, 'gi'), `<SHA${index + 1}>`);
    }
    for (const [name, number] of numbers) {
      result = result.replace(new RegExp(`(?<=:)${number}(?=$|[/"\\s])`, 'g'), `<PORT:${name}>`);
      if (result === String(number)) result = `<PORT:${name}>`;
    }
    return result;
  }
  return normalize(value);
}

export function compareSnapshots(a, b, {allow = []} = {}) {
  const diffs = [];
  const allowed = new Set(allow);
  function compare(left, right, key) {
    if (isDeepStrictEqual(left, right)) return;
    if (object(left) && object(right)) {
      const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
      for (const name of keys) {
        const next = key + '/' + name.replaceAll('~', '~0').replaceAll('/', '~1');
        compare(Object.hasOwn(left, name) ? left[name] : undefined,
          Object.hasOwn(right, name) ? right[name] : undefined, next);
      }
    } else {
      diffs.push({key, a: left, b: right, allowed: allowed.has(key)});
    }
  }
  compare(a, b, '');
  return {equal: diffs.every(row => row.allowed), diffs};
}

const terminalBytes = value => Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8');

export function normalizeTerminalMaintenance(original, tx, persistOriginal) {
  const beforeSha256 = digest(terminalBytes(original));
  const steps = tx?.steps?.filter(row => row.name === 'snapshot-and-mark-maintenance') ?? [];
  const startedAt = original?.maintenance?.startedAt ?? null;
  const planStartedAt = steps[0]?.plan?.summary?.startedAt ?? null;
  const verified = tx?.status === 'applied' && steps.length === 1 && steps[0].state === 'verified' &&
    Number.isSafeInteger(startedAt) && startedAt === planStartedAt;
  const originalPath = persistOriginal(original, {startedAt, planStartedAt, verified, beforeSha256});
  const snapshot = verified ? {...original, maintenance: {...original.maintenance, startedAt: '<MAINTENANCE_STARTED_AT>'}} : original;
  return {snapshot, evidence: {originalPath, startedAt, planStartedAt, verified, beforeSha256, afterSha256: digest(terminalBytes(snapshot))}};
}

export function compareTerminalSnapshots(a, b) {
  const comparison = compareSnapshots(a?.snapshot, b?.snapshot);
  const byteEqual = a?.snapshot && b?.snapshot ? terminalBytes(a.snapshot).equals(terminalBytes(b.snapshot)) : false;
  return {...comparison, byteEqual, equal: Boolean(a?.evidence?.verified && b?.evidence?.verified && byteEqual),
    maintenanceEvidence: {W0: a?.evidence, W1: b?.evidence}};
}

function excluded(name, names) {
  return names.some(value => name === value || (value.endsWith('/') && (name.startsWith(value) || name === value.slice(0, -1))));
}

export function hashWorldEntries(entries, {exclude = []} = {}) {
  const included = Object.entries(entries).filter(([name]) => !excluded(name, exclude));
  return digest(JSON.stringify(keyOrder(included)));
}

function rawEntries(root, exclude = [], includeModifiedTime = false) {
  validateRunRoot(root);
  checkOrdinaryPath(root);
  const entries = Object.create(null);
  function visit(file, relative) {
    const stat = fs.lstatSync(file);
    const name = stat.isDirectory() && relative ? relative + '/' : relative;
    if (excluded(name, exclude)) return;
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) {
      throw blocked('E2E_SNAPSHOT_LINK_OR_NONFILE', relative);
    }
    if (stat.isDirectory()) {
      if (relative) entries[name] = 'directory';
      for (const child of fs.readdirSync(file)) {
        const item = path.join(file, child);
        if (!inRoot(root, item)) throw blocked('E2E_SNAPSHOT_PATH', relative);
        visit(item, name + child);
      }
    } else {
      const hash = digest(fs.readFileSync(file));
      entries[name] = includeModifiedTime ? hash + '@' + stat.mtimeMs : hash;
    }
  }
  visit(root, '');
  return entries;
}

const samplerJournal = 'egress-samples.jsonl';

function worldWriteExclusions(volatileFiles) {
  return [samplerJournal, 'home/daemon.log', 'profile/', ...(volatileFiles ?? [])];
}

export function worldHash(world, {exclude = []} = {}) {
  return hashWorldEntries(rawEntries(world.env.root, [...worldWriteExclusions(world.volatile ?? world.env.volatileFiles), ...exclude]));
}

function changedEntries(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().filter(name => before[name] !== after[name]);
}

export function compareRunWrites(env, spec, before, after, observed = []) {
  function outputDirectory(file) {
    if (!inRoot(env.root, file)) throw blocked('E2E_SPEC_PATH', 'output directory');
    return path.win32.relative(env.root, file).replaceAll('\\', '/') + '/';
  }
  const outputPaths = [outputDirectory(spec.evidence), outputDirectory(spec.backup)];
  const exclude = [...outputPaths, ...worldWriteExclusions(env.volatileFiles)];
  const changed = [...new Set([...changedEntries(before, after), ...observed])].sort();
  const outputs = changed.filter(name => excluded(name, outputPaths));
  const outside = changed.filter(name => !excluded(name, exclude));
  return {equal: outside.length === 0 && hashWorldEntries(before, {exclude}) === hashWorldEntries(after, {exclude}), outputs, outside};
}

export function captureWorldEntries(world) {
  return rawEntries(world.env.root, [samplerJournal]);
}

export async function resolveSnapshotPaths(tool, spec) {
  const fromTool = file => import(pathToFileURL(path.join(tool, file)).href);
  const [activation, data, settings, quiesce, coordinator, cli] = await Promise.all([
    fromTool('deploy/plugin-migration-activation-contract.mjs'), fromTool('deploy/plugin-migration-data.mjs'),
    fromTool('deploy/plugin-migration-settings-steps.mjs'), fromTool('deploy/plugin-migration-quiesce-steps.mjs'),
    fromTool('stage/terminal-chat/coordinator.mjs'), fromTool('deploy/paseo-plugin-cli.mjs'),
  ]);
  return {
    maintenance: data.maintenanceMarkerFile(spec), permit: activation.activationPermitFile(spec),
    projections: activation.projectionsRecordFile(spec), runtime: coordinator.resolveCoordinatorRuntimeFile(undefined, spec.registry),
    settings: spec.settings,
    hostSettings: typeof settings.hostPath === 'function' ? settings.hostPath(spec) : path.join(spec.home, 'plugin-settings', cli.PLUGIN_ID, 'runtime.json'),
    stopRequest: typeof quiesce.stopRequestPath === 'function' ? quiesce.stopRequestPath(spec) : path.join(spec.registry, 'stop-request.json'),
  };
}

function snapshotFile(root, file) {
  if (!inRoot(root, file)) throw blocked('E2E_SNAPSHOT_PATH', 'semantic file');
  checkOrdinaryPath(file);
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return null;
  if (!stat.isFile()) throw blocked('E2E_SNAPSHOT_LINK_OR_NONFILE', file);
  const bytes = fs.readFileSync(file);
  if (file.endsWith('.json')) return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  return digest(bytes);
}

export function normalizeReceiptFields(value, {rawDigest, migrationHash, tx, privateRoot, legacyManifest,
  legacyManifestBefore, startedAt, capturedAt}) {
  const view = structuredClone(value);
  const isDigest = text => typeof text === 'string' && /^[0-9a-f]{64}$/.test(text);
  const ref = view.runtime?.nativeMcpTlsRef;
  if (ref?.version === 1 && ref.kind === 'registry-tls' && new RegExp(`^${uuid}$`, 'i').test(ref.id) &&
    isDigest(ref.sha256)) {
    const file = name => path.join(privateRoot, ref.id, name);
    if (rawDigest(file('record.json')) === ref.sha256 && ['key.pem', 'cert.pem', 'ca.pem'].every(name => rawDigest(file(name)))) {
      view.runtime.nativeMcpTlsRef = {...ref, id: '<TLS_ID>', sha256: '<TLS_RECORD_SHA256>'};
    }
  }

  const manifest = view.state?.[legacyManifest];
  if (manifest?.v === 2 && isDigest(legacyManifestBefore) && manifest.predecessorSha256 === legacyManifestBefore) {
    manifest.predecessorSha256 = '<R7B_PREDECESSOR_SHA256>';
  }
  if (tx?.status !== 'applied' || !isDigest(tx.reviewHash)) return view;

  const steps = Object.fromEntries(tx.steps.map(row => [row.name, row.plan?.summary]));
  const projections = view.projections;
  const permit = view.permit;
  const reviewed = tx.reviewHash;
  if (projections?.kind === 'terminal-chat-projections' && projections.reviewHash === reviewed) {
    projections.reviewHash = '<REVIEW_HASH>';
    for (const key of ['runtime', 'protectedRoots', 'locator']) {
      const row = projections.files?.[key];
      if (row && isDigest(row.sha256) && row.sha256 === rawDigest(row.path)) row.sha256 = '<PROJECTED_FILE_SHA256>';
    }
  }
  const permitHash = steps['commit-activation']?.permit?.afterSha256;
  if (permit?.kind === 'terminal-chat-activation' && permit.reviewHash === reviewed && isDigest(permitHash) &&
      rawDigest(value.permitPath) === permitHash) {
    permit.reviewHash = '<REVIEW_HASH>';
    if (isDigest(permit.projectionsSha256) && permit.projectionsSha256 === rawDigest(value.projectionsPath)) permit.projectionsSha256 = '<PROJECTIONS_SHA256>';
    if (isDigest(permit.markerSha256) && permit.markerSha256 === steps['snapshot-and-mark-maintenance']?.markerSha256) permit.markerSha256 = '<MARKER_SHA256>';
    const provider = view.config?.agents?.providers?.['terminal-claude'];
    if (provider && permit.providerSha256 === migrationHash(provider)) permit.providerSha256 = '<PROVIDER_SHA256>';
    if (Number.isSafeInteger(permit.committedAt) && permit.committedAt >= startedAt && permit.committedAt <= capturedAt) {
      permit.committedAt = '<COMMITTED_AT>';
    }
  }
  return view;
}

export async function snapshotWorld(world, {label, rollback = false}) {
  const {env, tools, ports, paths} = world;
  const spec = world.active?.spec ?? {...world.base, ...paths, evidence: paths.r7bEvidence};
  const tool = world.active?.tool ?? tools.tool1;
  const locations = await resolveSnapshotPaths(tool, spec);
  const entries = captureWorldEntries(world);
  const relative = file => path.relative(env.root, file).replaceAll('\\', '/');
  const rawDigest = file => inRoot(env.root, file) ? entries[relative(file)] : undefined;
  const volatile = new Set(world.volatile ?? []);
  function tree(dir, {json = false, skip = []} = {}) {
    const prefix = relative(dir) + '/';
    const omitted = new Set(skip.map(relative));
    return Object.fromEntries(Object.entries(entries).flatMap(([file, value]) => {
      if (!file.startsWith(prefix) || file === prefix || volatile.has(file) || omitted.has(file)) return [];
      let content = json && file.endsWith('.json') ? snapshotFile(env.root, path.join(env.root, file)) : value;
      if (json && file.endsWith('/server/trusted-roots-location.ts')) {
        const candidate = path.join(env.root, file);
        checkOrdinaryPath(candidate);
        const match = /^export const description = ("[^\n]+");\r?\n$/.exec(fs.readFileSync(candidate, 'utf8'));
        if (match) content = {description: JSON.parse(match[1])};
      }
      return [[file.slice(prefix.length), content]];
    }));
  }
  const observed = await world.runtime.inspectDaemon(env);
  const plugin = observed.plugin;
  const installation = plugin?.installation;
  if (installation?.identity?.kind === 'git' && (!inRoot(env.root, plugin.path) || plugin.path.length > 200)) {
    throw blocked('BLOCKED', 'invalid git installation path');
  }
  const comparable = {
    label, daemon: observed.state, config: snapshotFile(env.root, spec.config),
    plugin: plugin ? {path: plugin.path, enabled: plugin.enabled, status: plugin.status,
      identity: installation?.identity, currentRevision: installation?.currentRevision ?? null} : null,
    ...Object.fromEntries(Object.entries(locations).map(([key, file]) => [key, snapshotFile(env.root, file)])),
    registry: tree(spec.registry, {json: true, skip: [locations.runtime, locations.stopRequest]}),
    state: tree(spec.stateRoot, {json: true, skip: [locations.maintenance, locations.permit]}),
    agents: tree(path.join(spec.home, 'agents')),
    legacyInstall: tree(spec.install),
    gitInstall: installation?.identity?.kind === 'git' ? tree(plugin.path, {json: true}) : null,
    ...(rollback && {
      registryBytes: tree(spec.registry),
      stateBytes: tree(spec.stateRoot),
      settingsBytes: rawDigest(spec.settings) ?? null,
      directoryInstall: tree(world.paths.liveDirectoryPlugin),
      pluginSettings: tree(path.dirname(locations.hostSettings)),
      pluginSettingsPresent: entries[relative(path.dirname(locations.hostSettings)) + '/'] === 'directory',
      gitInstallPresent: entries['home/plugins/terminal-claude-provider/'] === 'directory',
    }),
  };
  const migrationHash = (await import(pathToFileURL(path.join(tool, 'deploy/plugin-migration.mjs')).href)).migrationReviewHash;
  const tx = world.active && snapshotFile(env.root, path.join(spec.evidence, 'migration-transaction.json'));
  const normalizedReceipts = normalizeReceiptFields({...comparable, permitPath: locations.permit, projectionsPath: locations.projections}, {
    rawDigest, migrationHash, tx, privateRoot: spec.privateRoot, legacyManifest: path.relative(spec.stateRoot, spec.legacyManifest).replaceAll('\\', '/'),
    legacyManifestBefore: world.fixtureLegacyDigest, startedAt: world.startedAt, capturedAt: Date.now(),
  });
  delete normalizedReceipts.permitPath;
  delete normalizedReceipts.projectionsPath;
  return normalizeSnapshot(normalizedReceipts, {root: env.root, ports, revisions: tools.source.revisions});
}

async function observeHeartbeat(lock) {
  checkOrdinaryPath(lock);
  const initial = fs.lstatSync(lock, {throwIfNoEntry: false});
  if (!initial?.isFile()) return;
  const initialHash = digest(fs.readFileSync(lock));
  const limit = Date.now() + 36_000;
  while (Date.now() < limit) {
    await delay(250);
    const current = fs.lstatSync(lock, {throwIfNoEntry: false});
    if (!current?.isFile() || current.ino !== initial.ino || current.nlink !== 1) return;
    if (current.mtimeMs !== initial.mtimeMs && digest(fs.readFileSync(lock)) === initialHash) return current.mtimeMs;
  }
}

export async function volatileFiles(world) {
  const root = validateRunRoot(world.env.root);
  const heartbeat = await observeHeartbeat(path.join(root, 'home', 'paseo.pid'));
  if (heartbeat !== undefined) {
    const untilWindow = heartbeat + 25_000 - Date.now();
    if (untilWindow > 0) await delay(untilWindow);
  }
  const before = rawEntries(root, [], true);
  await delay(10_000);
  const after = rawEntries(root, [], true);
  return changedEntries(before, after).filter(name => !name.endsWith('/'));
}
