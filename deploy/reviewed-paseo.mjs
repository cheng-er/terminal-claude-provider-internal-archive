import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual as equal} from 'node:util';
import {pathToFileURL} from 'node:url';
import {canonicalPath, fail, ps} from './platform.mjs';
import {readAsarFile} from '../stage/terminal-chat/managed-contract.mjs';

export const DEFAULT_REGISTRY_DIR = path.join(import.meta.dirname, 'reviewed-paseo');
export const REVIEWED_BY = 'deploy/review-paseo-version.mjs';

const HEX64 = /^[0-9a-f]{64}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CHUNK_BYTES = 4 * 1024 * 1024;
const REQUIRED_METHODS = ['sendAgentMessage', 'sendRequest', 'sendSessionPayload', 'waitForFinish', 'close'];

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isHex64 = value => typeof value === 'string' && HEX64.test(value);
const isNonEmptyString = value => typeof value === 'string' && value.trim().length > 0;
const isStrictSubpath = (root, target) => {
  const base = canonicalPath(root);
  const child = canonicalPath(target);
  return child !== base && child.startsWith(base + '\\');
};

function noLinks(file) {
  let at = path.resolve(file);
  while (true) {
    try {
      const stat = fs.lstatSync(at);
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) fail('LINK_FORBIDDEN');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(at);
    if (parent === at) break;
    at = parent;
  }
}

function compareVersions(a, b) {
  const [aMain, aPre = ''] = a.split('-', 2);
  const [bMain, bPre = ''] = b.split('-', 2);
  const aParts = aMain.split('.').map(Number);
  const bParts = bMain.split('.').map(Number);
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
    const diff = (aParts[i] ?? 0) - (bParts[i] ?? 0);
    if (diff !== 0) return diff;
  }
  if (!aPre && !bPre) return 0;
  if (!aPre) return 1;
  if (!bPre) return -1;
  return aPre.localeCompare(bPre, 'en', {numeric: true});
}

const RACY_WINDOW_NS = 100_000_000n;
const hashCache = new Map();
const registryEntryCache = new Map();
const registryDirCache = new Map();
const relocatedHostCache = new Map();
const nowNs = () => BigInt(Date.now()) * 1_000_000n;
const sameStat = (cached, stat) =>
  Boolean(cached) &&
  stat.ino !== 0n &&
  cached.dev === stat.dev &&
  cached.ino === stat.ino &&
  cached.size === stat.size &&
  cached.mtimeNs === stat.mtimeNs &&
  cached.ctimeNs === stat.ctimeNs &&
  cached.nlink === stat.nlink &&
  cached.cachedAtNs - (stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs) >= RACY_WINDOW_NS;

function checkSingleLink(file) {
  try {
    const stat = fs.lstatSync(file, {bigint: true});
    if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1n) fail('LINK_FORBIDDEN');
    return stat;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const sameOpenedStat = (a, b) =>
  Boolean(a && b) &&
  a.dev === b.dev &&
  a.ino === b.ino &&
  a.size === b.size &&
  a.mtimeNs === b.mtimeNs &&
  a.ctimeNs === b.ctimeNs &&
  a.nlink === b.nlink;

export function hashFileSync(file) {
  const previous = process.noAsar;
  try {
    if (/\.asar$/i.test(file)) process.noAsar = true;
    const key = canonicalPath(file);
    for (let attempt = 0; attempt < 3; attempt++) {
      const stat = fs.lstatSync(file, {bigint: true});
      if (stat.isSymbolicLink() || stat.nlink !== 1n) {
        hashCache.delete(key);
        fail('LINK_FORBIDDEN');
      }
      if (!stat.isFile()) {
        hashCache.delete(key);
        fail('NON_REGULAR_FILE');
      }
      if (attempt === 0) {
        const cached = hashCache.get(key);
        if (sameStat(cached, stat)) return cached.sha256;
      }
      noLinks(file);
      let fd;
      let opened;
      let digest;
      let afterFd;
      let afterVisible;
      try {
        fd = fs.openSync(file, 'r');
        opened = fs.fstatSync(fd, {bigint: true});
        if (!opened.isFile()) {
          hashCache.delete(key);
          fail('NON_REGULAR_FILE');
        }
        if (opened.nlink !== 1n) {
          hashCache.delete(key);
          fail('LINK_FORBIDDEN');
        }
        if (!sameOpenedStat(stat, opened)) {
          hashCache.delete(key);
          if (opened.dev !== stat.dev || opened.ino !== stat.ino) {
            const visible = fs.lstatSync(file, {bigint: true, throwIfNoEntry: false});
            if (visible && (visible.isSymbolicLink() || visible.isFile() && visible.nlink !== 1n)) fail('LINK_FORBIDDEN');
          }
          continue;
        }
        const hasher = createHash('sha256');
        const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
        let offset = 0;
        while (true) {
          const read = fs.readSync(fd, buffer, 0, buffer.length, offset);
          if (read <= 0) break;
          hasher.update(buffer.subarray(0, read));
          offset += read;
        }
        digest = hasher.digest('hex');
        afterFd = fs.fstatSync(fd, {bigint: true});
        afterVisible = fs.lstatSync(file, {bigint: true});
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      if (afterVisible.isSymbolicLink() || afterFd.nlink !== 1n || afterVisible.nlink !== 1n) {
        hashCache.delete(key);
        fail('LINK_FORBIDDEN');
      }
      if (!afterFd.isFile() || !afterVisible.isFile()) {
        hashCache.delete(key);
        fail('NON_REGULAR_FILE');
      }
      if (sameOpenedStat(opened, afterFd) && sameOpenedStat(opened, afterVisible)) {
        noLinks(file);
        if (hashCache.size > 4096) hashCache.clear();
        hashCache.set(key, {
          dev: afterFd.dev,
          ino: afterFd.ino,
          size: afterFd.size,
          mtimeNs: afterFd.mtimeNs,
          ctimeNs: afterFd.ctimeNs,
          nlink: afterFd.nlink,
          cachedAtNs: nowNs(),
          sha256: digest
        });
        return digest;
      }
      hashCache.delete(key);
    }
    hashCache.delete(key);
    fail('FILE_CHANGED_DURING_READ');
  } finally {
    if (previous === undefined) delete process.noAsar;
    else process.noAsar = previous;
  }
}

export function readInstallIdentity(paseoInstallRoot, {includeFileVersion = false, trustedRoot = false} = {}) {
  if (typeof paseoInstallRoot !== 'string' || !path.isAbsolute(paseoInstallRoot)) {
    fail('REVIEWED_HOST_UNKNOWN');
  }
  const root = path.resolve(paseoInstallRoot);
  if (!trustedRoot) noLinks(root);
  const rootStat = fs.lstatSync(root, {throwIfNoEntry: false});
  if (!rootStat) fail('REVIEWED_HOST_UNKNOWN');
  if (rootStat.isSymbolicLink()) fail('LINK_FORBIDDEN');
  if (!rootStat.isDirectory()) fail('REVIEWED_HOST_UNKNOWN');

  const exePath = path.join(root, 'Paseo.exe');
  const resourcesDir = path.join(root, 'resources');
  const asarPath = path.join(resourcesDir, 'app.asar');
  const exeStat = checkSingleLink(exePath);
  checkSingleLink(resourcesDir);
  const asarStat = checkSingleLink(asarPath);

  if (!exeStat || !exeStat.isFile() || !asarStat || !asarStat.isFile()) {
    fail('REVIEWED_HOST_UNKNOWN');
  }

  let fileVersion = null;
  if (includeFileVersion) {
    const info = ps(
      "$v=(Get-Item -LiteralPath $v.path).VersionInfo;@{fileVersion=[string]$v.FileVersion}|ConvertTo-Json -Compress",
      {path: exePath}
    );
    fileVersion = typeof info?.fileVersion === 'string' && info.fileVersion.trim() ? info.fileVersion.trim() : null;
  }

  return {
    paseoExe: {
      fileVersion,
      sha256: hashFileSync(exePath)
    },
    appAsar: {
      sha256: hashFileSync(asarPath)
    }
  };
}

export function validateRegistryEntry(entry, expectedVersion) {
  const invalid = () => fail('REVIEWED_HOST_REGISTRY_INVALID');
  if (!isObject(entry)) invalid();
  if (!isNonEmptyString(entry.version) || !VERSION_PATTERN.test(entry.version)) invalid();
  if (expectedVersion !== undefined && entry.version !== expectedVersion) invalid();
  if (entry.reviewedBy !== REVIEWED_BY) invalid();

  const identity = entry.installIdentity;
  if (!isObject(identity) || !isObject(identity.paseoExe) || !isObject(identity.appAsar)) invalid();
  if (identity.paseoExe.fileVersion !== null && !isNonEmptyString(identity.paseoExe.fileVersion)) invalid();
  if (!isHex64(identity.paseoExe.sha256) || !isHex64(identity.appAsar.sha256)) invalid();

  const vendorSource = entry.vendorSource;
  if (!isObject(vendorSource) || !isHex64(vendorSource.sourceAgentSha256) || !isHex64(vendorSource.modelManifestSha256)) {
    invalid();
  }

  const cli = entry.cli;
  if (!isObject(cli) || !isNonEmptyString(cli.program) || !path.win32.isAbsolute(cli.program)) invalid();
  if (!Array.isArray(cli.args) || !cli.args.length || !cli.args.every(isNonEmptyString)) invalid();

  const pin = cli.admissionPin;
  if (!isObject(pin) || pin.version !== 1 || pin.program !== cli.program || !equal(pin.prefixArgs, cli.args)) invalid();
  if (pin.cliVersion !== entry.version || pin.clientVersion !== entry.version) invalid();
  if (!isHex64(pin.observerSha256)) invalid();
  if (!isObject(pin.adapterSha256) || !isHex64(pin.adapterSha256.runGuard) || !isHex64(pin.adapterSha256.lease)) invalid();
  for (const field of ['clientModule', 'hostModule', 'cliEntry', 'cliClientModule', 'factorySpecifier', 'moduleURL', 'factoryURL', 'clientImporterURL', 'nodeVersion', 'electronVersion']) {
    if (!isNonEmptyString(pin[field])) invalid();
  }
  if (!Array.isArray(pin.files) || pin.files.length !== 3) invalid();
  for (const file of pin.files) {
    if (!isObject(file) || !isNonEmptyString(file.path) || !path.win32.isAbsolute(file.path) || !isHex64(file.sha256)) {
      invalid();
    }
  }
  const baseRoot = path.dirname(cli.program);
  const exePin = pin.files.find(file => canonicalPath(file.path) === canonicalPath(path.join(baseRoot, 'Paseo.exe')));
  const asarPin = pin.files.find(file => canonicalPath(file.path) === canonicalPath(path.join(baseRoot, 'resources', 'app.asar')));
  const runnerPin = pin.files.find(file => canonicalPath(file.path) === canonicalPath(path.join(baseRoot, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js')));
  if (!exePin || exePin.sha256 !== identity.paseoExe.sha256 || !asarPin || asarPin.sha256 !== identity.appAsar.sha256 || !runnerPin) {
    invalid();
  }
  if (!isObject(pin.methods) || !REQUIRED_METHODS.every(name => isHex64(pin.methods[name]))) invalid();
  return entry;
}

function loadReviewedRegistryInternal({registryDir = DEFAULT_REGISTRY_DIR} = {}) {
  const dir = path.resolve(registryDir);
  const dirKey = canonicalPath(dir);
  let names;
  for (let attempt = 0; attempt < 3; attempt++) {
    noLinks(dir);
    const stat = fs.lstatSync(dir, {bigint: true, throwIfNoEntry: false});
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) fail('REVIEWED_HOST_REGISTRY_INVALID');
    if (attempt === 0) {
      const cachedDir = registryDirCache.get(dirKey);
      if (sameStat(cachedDir, stat)) {
        names = cachedDir.names;
        break;
      }
    }
    const readNames = fs.readdirSync(dir).sort();
    const afterDir = fs.lstatSync(dir, {bigint: true, throwIfNoEntry: false});
    if (afterDir && !afterDir.isSymbolicLink() && afterDir.isDirectory() && sameOpenedStat(stat, afterDir)) {
      if (registryDirCache.size > 64) registryDirCache.clear();
      registryDirCache.set(dirKey, {
        dev: afterDir.dev,
        ino: afterDir.ino,
        size: afterDir.size,
        mtimeNs: afterDir.mtimeNs,
        ctimeNs: afterDir.ctimeNs,
        nlink: afterDir.nlink,
        cachedAtNs: nowNs(),
        names: readNames
      });
      names = readNames;
      break;
    }
    registryDirCache.delete(dirKey);
  }
  if (!names) fail('FILE_CHANGED_DURING_READ');
  if (!names.length) fail('REVIEWED_HOST_REGISTRY_INVALID');

  const entries = [];
  const seenIdentities = new Set();
  for (const name of names) {
    if (!name.endsWith('.json')) fail('REVIEWED_HOST_REGISTRY_INVALID');
    const file = path.join(dir, name);
    const expectedVersion = name.slice(0, -5);
    const cacheKey = canonicalPath(file);
    let parsed;
    for (let attempt = 0; attempt < 3; attempt++) {
      const fileStat = checkSingleLink(file);
      if (!fileStat || !fileStat.isFile()) {
        registryEntryCache.delete(cacheKey);
        fail('REVIEWED_HOST_REGISTRY_INVALID');
      }
      if (attempt === 0) {
        const cached = registryEntryCache.get(cacheKey);
        if (sameStat(cached, fileStat) && cached.expectedVersion === expectedVersion) {
          parsed = cached.entry;
          break;
        }
      }
      let fd;
      let opened;
      let raw;
      let afterFd;
      let afterVisible;
      try {
        fd = fs.openSync(file, 'r');
        opened = fs.fstatSync(fd, {bigint: true});
        if (!opened.isFile()) {
          registryEntryCache.delete(cacheKey);
          fail('REVIEWED_HOST_REGISTRY_INVALID');
        }
        if (opened.nlink !== 1n) {
          registryEntryCache.delete(cacheKey);
          fail('LINK_FORBIDDEN');
        }
        if (!sameOpenedStat(fileStat, opened)) {
          registryEntryCache.delete(cacheKey);
          if (opened.dev !== fileStat.dev || opened.ino !== fileStat.ino) checkSingleLink(file);
          continue;
        }
        raw = fs.readFileSync(fd, 'utf8').replace(/^\uFEFF/, '');
        afterFd = fs.fstatSync(fd, {bigint: true});
        afterVisible = fs.lstatSync(file, {bigint: true});
      } catch (error) {
        if (error?.code === 'LINK_FORBIDDEN') throw error;
        registryEntryCache.delete(cacheKey);
        fail('REVIEWED_HOST_REGISTRY_INVALID');
      } finally {
        if (fd !== undefined) fs.closeSync(fd);
      }
      if (afterVisible.isSymbolicLink() || afterFd.nlink !== 1n || afterVisible.nlink !== 1n) {
        registryEntryCache.delete(cacheKey);
        fail('LINK_FORBIDDEN');
      }
      if (!afterFd.isFile() || !afterVisible.isFile()) {
        registryEntryCache.delete(cacheKey);
        fail('REVIEWED_HOST_REGISTRY_INVALID');
      }
      if (!sameOpenedStat(opened, afterFd) || !sameOpenedStat(opened, afterVisible)) {
        registryEntryCache.delete(cacheKey);
        continue;
      }
      try {
        parsed = JSON.parse(raw);
      } catch {
        registryEntryCache.delete(cacheKey);
        fail('REVIEWED_HOST_REGISTRY_INVALID');
      }
      validateRegistryEntry(parsed, expectedVersion);
      if (registryEntryCache.size > 256) registryEntryCache.clear();
      registryEntryCache.set(cacheKey, {
        dev: afterFd.dev,
        ino: afterFd.ino,
        size: afterFd.size,
        mtimeNs: afterFd.mtimeNs,
        ctimeNs: afterFd.ctimeNs,
        nlink: afterFd.nlink,
        cachedAtNs: nowNs(),
        expectedVersion,
        entry: deepFreeze(structuredClone(parsed))
      });
      break;
    }
    if (!parsed) {
      registryEntryCache.delete(cacheKey);
      fail('FILE_CHANGED_DURING_READ');
    }
    const pairKey = parsed.installIdentity.paseoExe.sha256 + ':' + parsed.installIdentity.appAsar.sha256;
    if (seenIdentities.has(pairKey)) fail('REVIEWED_HOST_REGISTRY_INVALID');
    seenIdentities.add(pairKey);
    entries.push(parsed);
  }
  entries.sort((a, b) => compareVersions(a.version, b.version));
  return entries;
}

export function loadReviewedRegistry(options = {}) {
  return loadReviewedRegistryInternal(options).map(entry => structuredClone(entry));
}

export function listReviewedVersions(options = {}) {
  return loadReviewedRegistryInternal(options).map(entry => entry.version);
}

export function getReviewedVersion(version, options = {}) {
  if (typeof version !== 'string' || !version) return null;
  const found = loadReviewedRegistryInternal(options).find(entry => entry.version === version);
  return found ? structuredClone(found) : null;
}

function relocateReviewedCliInternal(cli, paseoInstallRoot, rehearsalRoot, {trustedRoots = false} = {}) {
  const original = path.dirname(cli.program);
  const target = path.resolve(paseoInstallRoot);
  if (canonicalPath(original) === canonicalPath(target)) return structuredClone(cli);
  if (typeof rehearsalRoot !== 'string' || !path.isAbsolute(rehearsalRoot)) {
    fail('CLI_PIN_RELOCATION_REQUIRES_REHEARSAL');
  }
  if (!isStrictSubpath(rehearsalRoot, target)) {
    fail('CLI_PIN_RELOCATION_REQUIRES_REHEARSAL');
  }
  if (!trustedRoots) {
    noLinks(rehearsalRoot);
    noLinks(target);
  }
  const fromUrl = pathToFileURL(original).href;
  const toUrl = pathToFileURL(target).href;
  const mapValue = value => {
    if (typeof value === 'string') {
      if (value.startsWith(original + '\\')) return target + value.slice(original.length);
      if (value.startsWith(fromUrl + '/')) return toUrl + value.slice(fromUrl.length);
      return value;
    }
    if (Array.isArray(value)) return value.map(mapValue);
    if (isObject(value)) {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapValue(item)]));
    }
    return value;
  };
  return mapValue(cli);
}

export function relocateReviewedCli(cli, paseoInstallRoot, rehearsalRoot) {
  return relocateReviewedCliInternal(cli, paseoInstallRoot, rehearsalRoot);
}

export function resolveReviewedHost({paseoInstallRoot, rehearsalRoot} = {}, options = {}) {
  const entries = loadReviewedRegistryInternal(options);
  if (typeof paseoInstallRoot !== 'string' || !path.isAbsolute(paseoInstallRoot)) {
    fail('REVIEWED_HOST_UNKNOWN');
  }
  const target = path.resolve(paseoInstallRoot);
  const targetCanon = canonicalPath(target);
  const registeredRoots = new Set(entries.map(entry => canonicalPath(path.dirname(entry.cli.program))));
  let checkedRehearsal = false;
  if (rehearsalRoot !== undefined && !registeredRoots.has(targetCanon)) {
    if (typeof rehearsalRoot !== 'string' || !path.isAbsolute(rehearsalRoot)) {
      fail('CLI_PIN_RELOCATION_REQUIRES_REHEARSAL');
    }
    if (!isStrictSubpath(rehearsalRoot, target)) {
      fail('CLI_PIN_RELOCATION_REQUIRES_REHEARSAL');
    }
    noLinks(rehearsalRoot);
    checkedRehearsal = true;
  }
  noLinks(target);

  const identity = options.readIdentity
    ? options.readIdentity(target)
    : readInstallIdentity(target, {trustedRoot: true});
  const match = entries.find(
    entry =>
      entry.installIdentity.paseoExe.sha256 === identity.paseoExe.sha256 &&
      entry.installIdentity.appAsar.sha256 === identity.appAsar.sha256
  );
  if (!match) {
    let productVersion = identity.productVersion;
    if (!options.readIdentity) {
      try {
        const pkg = JSON.parse(readAsarFile(path.join(target, 'resources', 'app.asar'), 'package.json', {maxEntryBytes: 256 * 1024}).toString('utf8'));
        productVersion = pkg?.version;
      } catch (error) {
        if (!(error instanceof SyntaxError) && !['MODEL_CATALOG_ASAR_INVALID', 'MODEL_CATALOG_ENTRY_MISSING', 'MODEL_CATALOG_UNPACKED_NOT_ALLOWED'].includes(error?.code)) throw error;
      }
    }
    const code = entries.some(entry => entry.version === productVersion) ? 'REVIEWED_HOST_BUILD_MISMATCH' : 'REVIEWED_HOST_UNKNOWN';
    const hostFingerprint = {
      productVersion: typeof productVersion === 'string' && VERSION_PATTERN.test(productVersion) ? productVersion : null,
      paseoExeSha256: identity.paseoExe.sha256,
      appAsarSha256: identity.appAsar.sha256
    };
    throw Object.assign(Error(code), {code, hostFingerprint});
  }

  const relocKey = `${match.version}|${match.installIdentity.paseoExe.sha256}|${match.installIdentity.appAsar.sha256}|${canonicalPath(match.cli.program)}|${targetCanon}|${rehearsalRoot ? canonicalPath(rehearsalRoot) : ''}`;
  const cachedEntry = relocatedHostCache.get(relocKey);
  if (cachedEntry && cachedEntry.source === match) {
    return {version: match.version, entry: options.readOnly ? cachedEntry.entry : structuredClone(cachedEntry.entry)};
  }
  const relocatedCli = relocateReviewedCliInternal(match.cli, target, rehearsalRoot, {trustedRoots: checkedRehearsal});
  const {cli: _ignored, ...rest} = match;
  const entry = structuredClone(rest);
  entry.cli = relocatedCli;
  const frozen = deepFreeze(structuredClone(entry));
  if (relocatedHostCache.size > 128) relocatedHostCache.clear();
  relocatedHostCache.set(relocKey, {source: match, entry: frozen});
  return {version: match.version, entry: options.readOnly ? frozen : entry};
}

export function reviewedHostPreviewDiagnostic(error) {
  if (!['REVIEWED_HOST_UNKNOWN', 'REVIEWED_HOST_BUILD_MISMATCH'].includes(error?.code)) return {};
  return {
    hostFingerprint: error.hostFingerprint,
    next: '先将宿主复制到快照目录，再对快照采集：node deploy/review-paseo-version.mjs --install "<快照目录>" --out "<scratch目录>\\reviewed-paseo-draft.json"'
  };
}
