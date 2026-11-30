import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {readClaudeFileVersion, readClaudePackageVersion} from './claude-version.mjs';
import {registerReadModel} from './diagnostic-outlet.ts';
import {matchesActivationRegistry, readCurrentCommit} from './plugin-version-record.mjs';
import {candidateVersionRpc, candidateVersionSchema, overviewRpc, overviewSchema, overviewStatus, TESTED_PASEO_VERSIONS} from '../shared/admin-contract.ts';

const RACY_CLEAN_NS = 100_000_000n;
const claudeVersions = new Map();
const nowNs = () => BigInt(Date.now()) * 1_000_000n;
const sameBigStat = (cached, stat) => Boolean(cached && stat) && stat.ino !== 0n &&
  cached.dev === stat.dev && cached.ino === stat.ino && cached.size === stat.size &&
  cached.mtimeNs === stat.mtimeNs && cached.ctimeNs === stat.ctimeNs && cached.nlink === stat.nlink &&
  cached.cachedAtNs - (stat.mtimeNs > stat.ctimeNs ? stat.mtimeNs : stat.ctimeNs) >= RACY_CLEAN_NS;

function ordinary(file, {allowHardlink = false, bigint = false} = {}) {
  const resolved = path.resolve(file);
  const stat = fs.lstatSync(resolved, bigint ? {bigint: true} : undefined);
  const one = bigint ? 1n : 1;
  if (stat.isSymbolicLink() || !stat.isFile() || (!allowHardlink && stat.nlink !== one)) throw new TypeError();
  if (fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) throw new TypeError();
  return stat;
}

function record(file) {
  const before = ordinary(file);
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (before.ino !== stat.ino || before.dev !== stat.dev || stat.nlink !== 1) throw new TypeError();
    return {value: JSON.parse(fs.readFileSync(fd, 'utf8')), stat};
  } finally {
    fs.closeSync(fd);
  }
}

function packageManifestChain(file) {
  const chain = [];
  let dir = path.dirname(file);
  for (let depth = 0; depth < 5; depth++) {
    const manifest = path.join(dir, 'package.json');
    const st = fs.lstatSync(manifest, {bigint: true, throwIfNoEntry: false}) ?? null;
    chain.push({
      file: manifest,
      stat: st ? {dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, ctimeNs: st.ctimeNs, nlink: st.nlink} : null,
    });
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return chain;
}

function packageChainMatches(chain, cachedAtNs) {
  for (const item of chain) {
    const st = fs.lstatSync(item.file, {bigint: true, throwIfNoEntry: false}) ?? null;
    if (!item.stat && !st) continue;
    if (!item.stat || !st) return false;
    if (!sameBigStat({...item.stat, cachedAtNs}, st)) return false;
  }
  return true;
}

function versionOf(file) {
  if (!file || !path.isAbsolute(file)) return null;
  try {
    const stat = ordinary(file, {allowHardlink: true, bigint: true});
    const key = path.resolve(file).toLowerCase();
    const cached = claudeVersions.get(key);
    if (cached && sameBigStat(cached, stat) && (cached.fromFile || packageChainMatches(cached.pkgChain, cached.cachedAtNs))) {
      return cached.version;
    }
    const fileVersion = readClaudeFileVersion(file);
    const fromFile = fileVersion !== null;
    const version = fromFile ? fileVersion : readClaudePackageVersion(file);
    if (version !== null) {
      const pkgChain = fromFile ? null : packageManifestChain(file);
      if (claudeVersions.size > 256) claudeVersions.clear();
      claudeVersions.set(key, {
        dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, nlink: stat.nlink,
        cachedAtNs: nowNs(), fromFile, pkgChain, version,
      });
    } else {
      claudeVersions.delete(key);
    }
    return version;
  } catch {
    return null;
  }
}

const CONTROL_CHARACTERS = /\p{Cc}/u;

function stripExtendedPrefix(value) {
  const slashNormalized = value.replace(/\//g, '\\');
  if (/^\\\\\?\\UNC\\/i.test(slashNormalized)) {
    return '\\\\' + slashNormalized.slice(8);
  }
  if (/^\\\\\?\\[A-Za-z]:\\/.test(slashNormalized)) {
    return slashNormalized.slice(4);
  }
  return value;
}

function isQualifiedWindowsPath(value) {
  if (typeof value !== 'string' || !value || CONTROL_CHARACTERS.test(value)) return false;
  const stripped = stripExtendedPrefix(value).replace(/\//g, '\\');
  if (stripped.startsWith('\\\\?\\') || stripped.startsWith('\\\\.\\')) return false;
  return /^[A-Za-z]:\\/.test(stripped) || /^\\\\[^\\]+\\[^\\]+/.test(stripped);
}

function canonicalPath(value) {
  const strippedInput = stripExtendedPrefix(value);
  let resolved = path.resolve(value);
  try {
    resolved = fs.realpathSync.native(resolved);
  } catch {
    try {
      resolved = fs.realpathSync.native(path.resolve(strippedInput));
    } catch {
      resolved = path.resolve(strippedInput);
    }
  }
  return path.normalize(stripExtendedPrefix(resolved));
}

function forComparison(value) {
  return path.normalize(value).replace(/[\\/]+$/, '').toLowerCase();
}

function isInsideRoot(root, candidate) {
  const parent = forComparison(root);
  const child = forComparison(candidate);
  return child === parent || child.startsWith(parent + path.sep);
}

export function candidateVersion(selected, entries, protectedRoots) {
  const missing = {version:null, reason:'VERSION_UNAVAILABLE'};
  if (!protectedRoots || !isQualifiedWindowsPath(selected)) return missing;
  const resolved = path.resolve(selected);
  const name = path.basename(resolved);
  if (!/^claude(?:\.exe|\.cmd|\.bat)?$/i.test(name)) return missing;
  let selectedStat;
  try {
    selectedStat = fs.lstatSync(resolved);
  } catch {
    return missing;
  }
  if (selectedStat.isSymbolicLink() || !selectedStat.isFile()) return missing;
  let canonicalSelected;
  try {
    canonicalSelected = path.normalize(stripExtendedPrefix(fs.realpathSync.native(resolved)));
  } catch {
    return missing;
  }
  if (!/^claude(?:\.exe|\.cmd|\.bat)?$/i.test(path.basename(canonicalSelected))) return missing;
  const selectedDir = forComparison(path.dirname(canonicalSelected));
  if (!Array.isArray(entries) || !entries.some(rawDir => {
    if (typeof rawDir !== 'string') return false;
    const dir = rawDir.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !isQualifiedWindowsPath(dir)) return false;
    try {
      const canonicalDir = path.normalize(stripExtendedPrefix(fs.realpathSync.native(path.resolve(dir))));
      return forComparison(canonicalDir) === selectedDir;
    } catch {
      return false;
    }
  })) return missing;
  if (protectedRoots.some(root => isQualifiedWindowsPath(root) && isInsideRoot(canonicalPath(root), canonicalSelected))) return missing;
  const version = versionOf(canonicalSelected);
  return version ? {version, reason:null} : missing;
}

function meetsMinimum(actual, minimum) {
  if (!actual || typeof minimum !== 'string' || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(minimum)) return false;
  const a=actual.split('.').map(Number), b=minimum.split('.').map(Number);
  for (let i=0;i<Math.max(a.length,b.length);i++) {
    const diff=(a[i] ?? 0)-(b[i] ?? 0);
    if (diff) return diff>0;
  }
  return true;
}

function readClaude(trusted) {
  try {
    const {value} = record(trusted.runtimeFile);
    const version = versionOf(value.claudePath);
    return {version,usable:meetsMinimum(version,value.claudeMinVersion)};
  } catch {
    return {version:null,usable:false};
  }
}

function readService(trusted, now) {
  const unknown = {running:null,since:null};
  if (!trusted) return unknown;
  const lock = path.join(trusted.registry,'coordinator.lock');
  try {
    const {stat,value} = record(lock);
    const since = Date.parse(value.startedAt);
    if (!Number.isSafeInteger(value.pid) || value.pid <= 0 || !value.token || typeof value.token !== 'string' ||
        !Number.isFinite(since) || since < 0 || since > now || stat.mtimeMs <= now - 15000) return unknown;
    process.kill(value.pid,0);
    if (value.tool === "plugin-cleanup") return {running:false,since:null};
    return {running:true,since};
  } catch (error) {
    if (error?.code === 'ENOENT') {
      try {
        if (fs.realpathSync.native(trusted.registry).toLowerCase() === path.resolve(trusted.registry).toLowerCase() &&
            fs.lstatSync(trusted.registry).isDirectory() && !fs.lstatSync(lock,{throwIfNoEntry:false})) {
          return {running:false,since:null};
        }
      } catch {
        return unknown;
      }
    }
    return unknown;
  }
}

function readPlugin(trusted) {
  const commit = readCurrentCommit(trusted, file => record(file).value);
  try {
    const {value} = record(path.join(trusted.protectedRoots[2],'terminal-chat-activation.json'));
    if (matchesActivationRegistry(trusted, value)) {
      return {commit:commit ?? (/^[a-f0-9]{40}$/.test(value.commit) ? value.commit : null),
        installedAt:Number.isSafeInteger(value.committedAt) && value.committedAt>=0 ? value.committedAt : null};
    }
  } catch {}
  return {commit,installedAt:null};
}

function readSessions(trusted) {
  try {
    const dir = path.join(trusted.registry,'managed');
    let names;
    try {
      if (fs.realpathSync.native(dir).toLowerCase() !== path.resolve(dir).toLowerCase()) return null;
      names=fs.readdirSync(dir).filter(name=>/^terminal-[a-zA-Z0-9-]+\.json$/.test(name));
    } catch (error) {
      if (error.code==='ENOENT' && fs.statSync(trusted.registry).isDirectory()) return 0;
      throw error;
    }
    if (!names.length) return 0;
    const {bindings} = record(path.join(trusted.registry,'bindings.json')).value;
    if (!bindings || typeof bindings!=='object' || Array.isArray(bindings)) return null;
    let count = 0;
    for (const name of names) {
      try {
        const row=record(path.join(dir,name)).value;
        if (name!==row.acpSessionId+'.json' || !['starting','running'].includes(row.state) ||
            ![row.agentId,row.runId,row.terminalId].every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))) continue;
        const binding=bindings[row.terminalId];
        if (binding && (binding.managed!==true || binding.archived)) continue;
        const reg=record(path.join(trusted.registry,row.terminalId+'.json')).value;
        if (reg.v===1 && reg.ended===false && reg.terminalId===row.terminalId && reg.runId===row.runId &&
            reg.managedAgentId===row.agentId && reg.managedSessionId===row.acpSessionId &&
            reg.workspaceId===(row.terminalWorkspaceId ?? row.workspaceId)) count++;
      } catch (error) {
        if (error.code!=='ENOENT') throw error;
      }
    }
    return count;
  } catch {
    return null;
  }
}

export function collectOverview(trusted, version, available) {
  const checkedAt=Date.now();
  const paseo={version,tested:TESTED_PASEO_VERSIONS.includes(version)};
  const claude=readClaude(trusted);
  const service=readService(trusted,checkedAt);
  const reasons=[];
  if (!paseo.tested) reasons.push('PASEO_UNTESTED');
  if (!claude.usable) reasons.push('CLAUDE_UNUSABLE');
  if (service.running === false) reasons.push('SERVICE_DOWN');
  if (service.running === null) reasons.push('SERVICE_STATUS_UNAVAILABLE');
  if (!available) reasons.push('PROVIDER_UNAVAILABLE');
  return {status:overviewStatus(reasons),reasons,paseo,claude,service,plugin:readPlugin(trusted),
    sessions:{running:readSessions(trusted)},checkedAt};
}

const RESOURCE_LIMIT = 32 * 1024 * 1024;
const installVersions = new Map();
const versionPattern = /^\d+\.\d+\.\d+(?:\.\d+)?(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?$/;

function readExactly(fd, length, position) {
  const buffer = Buffer.alloc(length);
  let offset = 0;
  while (offset < length) {
    const count = fs.readSync(fd, buffer, offset, length - offset, position + offset);
    if (count <= 0) throw new TypeError();
    offset += count;
  }
  return buffer;
}

export function normalizeProductVersion(value) {
  if (typeof value !== 'string' || value.length > 128) return null;
  const text = value.trim();
  if (!versionPattern.test(text)) return null;
  const parts = text.split('.');
  return parts.length === 4 && parts[3] === '0' ? parts.slice(0, 3).join('.') : text;
}

const align4 = value => (value + 3) & ~3;

function versionNode(data, position, limit) {
  if (position + 6 > limit) return null;
  const length = data.readUInt16LE(position);
  const end = position + length;
  if (length < 6 || end > limit) return null;
  let cursor = position + 6, key = '';
  while (true) {
    if (cursor + 2 > end || key.length > 64) return null;
    const unit = data.readUInt16LE(cursor);
    cursor += 2;
    if (!unit) break;
    key += String.fromCharCode(unit);
  }
  const valueStart = align4(cursor);
  if (valueStart > end) return null;
  return {key, end, type: data.readUInt16LE(position + 4), valueLength: data.readUInt16LE(position + 2), valueStart};
}

function allZero(data, from, to) {
  for (let index = from; index < to; index++) {
    if (data[index] !== 0) return false;
  }
  return true;
}

function versionChildren(data, start, limit) {
  if (start > limit) return null;
  const children = [];
  let tailStart = start;
  let position = align4(start);
  while (position < limit) {
    if (limit - tailStart <= 3) {
      return allZero(data, tailStart, limit) ? children : null;
    }
    if (children.length >= 256 || position > limit) return null;
    if (!allZero(data, tailStart, position)) return null;
    const child = versionNode(data, position, limit);
    if (!child) return null;
    children.push(child);
    tailStart = child.end;
    position = align4(child.end);
  }
  if (limit - tailStart > 3 || !allZero(data, tailStart, limit)) return null;
  return children;
}

function textValue(data, node) {
  let finish = node.valueStart;
  const limit = Math.min(node.end, node.valueStart + node.valueLength * 2, node.valueStart + 256);
  while (finish + 2 <= limit && data.readUInt16LE(finish) !== 0) finish += 2;
  return data.toString('utf16le', node.valueStart, finish);
}

export function productVersionFromVersionInfo(data) {
  const root = versionNode(data, 0, data.length);
  if (!root || root.key !== 'VS_VERSION_INFO' || root.type !== 0) return null;
  if (root.valueLength) {
    if (root.valueLength < 52 || root.valueStart + root.valueLength > root.end) return null;
    if (data.readUInt32LE(root.valueStart) !== 0xFEEF04BD) return null;
  }
  const blocks = versionChildren(data, root.valueStart + root.valueLength, root.end);
  if (!blocks) return null;
  for (const block of blocks) {
    if (block.key !== 'StringFileInfo') continue;
    const tables = versionChildren(data, block.valueStart + block.valueLength, block.end);
    if (!tables) return null;
    for (const table of tables) {
      if (!/^[\da-fA-F]{8}$/.test(table.key)) continue;
      const strings = versionChildren(data, table.valueStart + table.valueLength, table.end);
      if (!strings) return null;
      for (const product of strings) {
        if (product.key !== 'ProductVersion' || product.type !== 1) continue;
        if (product.valueStart + product.valueLength * 2 > product.end) return null;
        if (!product.valueLength) continue;
        const version = normalizeProductVersion(textValue(data, product));
        if (version) return version;
      }
    }
  }
  return null;
}

function resourceEntries(section, offset, base, limit) {
  if (offset < base || offset + 16 > limit) return null;
  const count = section.readUInt16LE(offset + 12) + section.readUInt16LE(offset + 14);
  if (count > 4096 || offset + 16 + count * 8 > limit) return null;
  return Array.from({length: count}, (_, index) => {
    const at = offset + 16 + index * 8;
    const name = section.readUInt32LE(at), target = section.readUInt32LE(at + 4);
    return {id: name & 0x80000000 ? null : name, directory: Boolean(target & 0x80000000), offset: target & 0x7fffffff};
  });
}

function versionResource(section, base, limit, rva) {
  if (base < 0 || limit > section.length || base >= limit) return null;
  const types = resourceEntries(section, base, base, limit);
  const versions = types?.find(entry => entry.id === 16 && entry.directory);
  if (!versions) return null;
  for (const name of resourceEntries(section, base + versions.offset, base, limit) ?? []) {
    if (!name.directory) continue;
    for (const language of resourceEntries(section, base + name.offset, base, limit) ?? []) {
      const at = base + language.offset;
      if (language.directory || at + 16 > limit) continue;
      const start = section.readUInt32LE(at) - rva, size = section.readUInt32LE(at + 4);
      if (start < base || !size || start + size > limit) continue;
      const version = productVersionFromVersionInfo(section.subarray(start, start + size));
      if (version) return version;
    }
  }
  return null;
}

function executableVersion(file, stat) {
  const fd = fs.openSync(file, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size !== stat.size || opened.nlink !== 1 || stat.size < 4096) return null;
    const head = readExactly(fd, 4096, 0);
    if (head.toString('latin1', 0, 2) !== 'MZ') return null;
    const pe = head.readUInt32LE(0x3c);
    if (pe + 24 > head.length || head.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
    const sections = head.readUInt16LE(pe + 6), optionalSize = head.readUInt16LE(pe + 20), optional = pe + 24;
    if (!sections || sections > 96 || optionalSize < 2 || optional + optionalSize > head.length) return null;
    const magic = head.readUInt16LE(optional);
    const counts = magic === 0x10b ? 92 : magic === 0x20b ? 108 : -1;
    if (counts < 0 || counts + 4 > optionalSize) return null;
    const directories = head.readUInt32LE(optional + counts);
    const resourceEntry = optional + counts + 4 + 2 * 8;
    if (directories <= 2 || directories > 16 || resourceEntry + 8 > optional + optionalSize) return null;
    const rva = head.readUInt32LE(resourceEntry), size = head.readUInt32LE(resourceEntry + 4);
    if (!rva || !size || size > RESOURCE_LIMIT) return null;
    const table = optional + optionalSize;
    if (table + sections * 40 > head.length) return null;
    for (let index = 0; index < sections; index++) {
      const offset = table + index * 40;
      const virtualSize = head.readUInt32LE(offset + 8), address = head.readUInt32LE(offset + 12);
      const rawSize = head.readUInt32LE(offset + 16), pointer = head.readUInt32LE(offset + 20);
      if (rva < address || rva >= address + Math.max(virtualSize, rawSize)) continue;
      if (!rawSize || rawSize > RESOURCE_LIMIT || pointer + rawSize > stat.size || rva - address + size > rawSize) return null;
      return versionResource(readExactly(fd, rawSize, pointer), rva - address, rva - address + size, address);
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function readPaseoInstallVersion(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return null;
  const file = path.join(path.resolve(root), 'Paseo.exe');
  try {
    const stat = ordinary(file, {bigint: true});
    const key = file.toLowerCase();
    const cached = installVersions.get(key);
    if (cached && sameBigStat(cached, stat)) return cached.version;
    const version = executableVersion(file, {ino: Number(stat.ino), dev: Number(stat.dev), size: Number(stat.size), nlink: Number(stat.nlink)});
    if (version !== null) {
      installVersions.set(key, {
        size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs, ino: stat.ino, dev: stat.dev, nlink: stat.nlink,
        cachedAtNs: nowNs(), version,
      });
    } else {
      installVersions.delete(key);
    }
    return version;
  } catch {
    return null;
  }
}

export function installRootCandidates(trusted, execPath = process.execPath) {
  const roots = [];
  if (typeof execPath === 'string' && /^paseo(?:\.exe)?$/i.test(path.basename(execPath))) roots.push(path.dirname(execPath));
  try {
    const configured = trusted?.runtimeFile ? record(trusted.runtimeFile).value?.paseoInstallRoot : null;
    if (typeof configured === 'string' && path.isAbsolute(configured)) roots.push(configured);
  } catch {}
  return [...new Map(roots.map(root => [path.resolve(root).toLowerCase(), path.resolve(root)])).values()];
}

export function fallbackPaseoVersion(trusted, execPath = process.execPath) {
  for (const root of installRootCandidates(trusted, execPath)) {
    const version = readPaseoInstallVersion(root);
    if (version) return version;
  }
  return null;
}

const CATALOG_SOURCES = new Set(['installed', 'vendor']);
const CATALOG_REASONS = new Set([
  'not-initialized',
  'READ_FAILED',
  'VENDOR_FALLBACK_FAILED',
  'NO_MODEL_ENTRY',
  'MODEL_CATALOG_ROOT_INVALID',
  'MODEL_CATALOG_ASAR_INVALID',
  'MODEL_CATALOG_ROOT_MISMATCH',
  'MODEL_CATALOG_ENTRY_MISSING',
  'MODEL_CATALOG_UNPACKED_NOT_ALLOWED',
  'MODEL_CATALOG_READ_FAILED',
  'MODEL_CATALOG_INVALID',
  'MODEL_CATALOG_NO_USABLE_MODELS',
  'MODEL_CATALOG_CHILD_TIMEOUT',
  'MODEL_CATALOG_CHILD_FAILED',
]);

export function readModelCatalogStatus(status) {
  const source = CATALOG_SOURCES.has(status?.source) ? status.source : 'vendor';
  const reason = source === 'installed'
    ? null
    : CATALOG_REASONS.has(status?.reason)
      ? status.reason
      : status?.reason == null
        ? 'not-initialized'
        : 'READ_FAILED';
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  return Object.freeze({
    source,
    reason,
    paseoVersion: normalizeProductVersion(status?.paseoVersion),
    claudeVersion: normalizeProductVersion(status?.claudeVersion),
    manifestCount: count(status?.manifestCount),
    catalogCount: count(status?.catalogCount),
  });
}

export function registerAdminReadings(host, resolveRuntime, provider, qualifications = new Map()) {
  registerReadModel(host, overviewRpc, overviewSchema, async () => {
    const {available}=await provider.status();
    let latest;
    for (const sample of qualifications.values()) {
      if (!latest || sample.qualifiedAt >= latest.qualifiedAt) latest = sample;
    }
    const trusted = resolveRuntime();
    return collectOverview(trusted,latest?.version ?? fallbackPaseoVersion(trusted),available);
  });
  registerReadModel(host, candidateVersionRpc, candidateVersionSchema, ({selected}) => {
    const roots=resolveRuntime()?.protectedRoots;
    const protectedRoots=roots ? [...roots,path.join(os.homedir(),'.paseo'),process.env.PASEO_HOME,
      process.env.TERMINAL_CHAT_INSTALL_ROOT,process.env.TERMINAL_CHAT_PRIVATE_ROOT,process.env.TERMINAL_CHAT_REGISTRY,
      process.env.TERMINAL_CHAT_STATE_DIR,process.env.TERMINAL_CHAT_CERT_DIR,
      ...(process.env.TERMINAL_CHAT_PROTECTED_ROOTS ?? '').split(path.delimiter)].filter(Boolean) : null;
    return candidateVersion(selected,(process.env.PATH ?? '').split(path.delimiter),protectedRoots);
  });
  return provider;
}
