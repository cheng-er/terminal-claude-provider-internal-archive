import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {align4, locatePeResourceSection, readAt, readResDirEntries, readVersionNode} from './pe-version.mjs';

const fail = (code, cause) => Object.assign(Error(code), {code, ...(cause !== undefined ? {cause} : {})});
const versionPattern = /^\d+(?:\.\d+){1,3}$/;
const PE_MAX_NODES = 256;

function powershell(script, timeoutMs) {
  const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return spawnSync(exe, ['-NoProfile', '-NonInteractive', '-Command', script], {
    timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function powershellFailure(result, timeoutMs) {
  if (result?.error?.code === 'ETIMEDOUT' || result?.signal) throw fail('MCP_LAUNCH_SIGNATURE_TIMEOUT', {timeoutMs});
  if (result?.error) throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED', {code: result.error.code});
  if (result?.status !== 0) throw fail('MCP_LAUNCH_SIGNATURE_CHECK_FAILED', {status: result?.status ?? null});
  return String(result.stdout ?? '').trim();
}

function parseVersion(value, {maxComponent = 65535} = {}) {
  if (typeof value !== 'string' || !versionPattern.test(value)) return null;
  const parts = value.split('.').map(Number);
  if (parts.some(part => !Number.isSafeInteger(part) || part < 0 || part > maxComponent)) return null;
  return {text: parts.join('.'), parts};
}

function readUtf16StringStrict(data, node) {
  if (node.type !== 1 || node.valueLength === 0) return null;
  const byteLimit = node.valueStart + node.valueLength * 2;
  if (byteLimit > node.end || node.valueLength > 256) return null;
  for (let finish = node.valueStart; finish + 2 <= byteLimit; finish += 2) {
    if (data.readUInt16LE(finish) === 0) return data.toString('utf16le', node.valueStart, finish);
  }
  return null;
}

function walkVersionChildren(data, start, limit, budget, visit) {
  let pos = align4(start);
  while (pos + 6 <= limit) {
    const node = readVersionNode(data, pos, limit, budget);
    if (!node || node.end <= pos || visit(node) === false) return false;
    const next = align4(node.end);
    if (next <= pos) return false;
    pos = next;
  }
  return true;
}

function parsePeVersionInfo(data) {
  const budget = {nodes: 0, max: PE_MAX_NODES};
  const root = readVersionNode(data, 0, data.length, budget);
  if (!root || root.type !== 0 || root.key !== 'VS_VERSION_INFO' || root.valueLength !== 52 ||
      root.valueStart + 52 > root.end || data.readUInt32LE(root.valueStart) !== 0xFEEF04BD) return {done: false};
  const ms = data.readUInt32LE(root.valueStart + 8), ls = data.readUInt32LE(root.valueStart + 12);
  const parts = [(ms >>> 16) & 0xffff, ms & 0xffff, (ls >>> 16) & 0xffff, ls & 0xffff];
  if (parts.every(part => part === 0)) return {done: true, value: null};
  let tableCount = 0, fvCount = 0, fvText = null;
  const ok = walkVersionChildren(data, root.valueStart + root.valueLength, root.end, budget, block => {
    if (block.key !== 'StringFileInfo') return true;
    return walkVersionChildren(data, block.valueStart + block.valueLength, block.end, budget, table => {
      if (!/^[0-9a-fA-F]{8}$/.test(table.key) || ++tableCount > 1) return false;
      return walkVersionChildren(data, table.valueStart + table.valueLength, table.end, budget, entry => {
        if (entry.key !== 'FileVersion') return true;
        if (++fvCount > 1 || entry.type !== 1) return false;
        if (entry.valueLength === 0) { fvText = ''; return true; }
        const text = readUtf16StringStrict(data, entry);
        if (text === null) return false;
        fvText = text;
        return true;
      });
    });
  });
  if (!ok || tableCount !== 1 || fvCount !== 1) return {done: false};
  if (!fvText || !fvText.trim()) return {done: true, value: null};
  return {done: true, value: parseVersion(parts.join('.'))?.text ?? null};
}

function readPeFileVersionNative(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return {done: true, value: null};
    const loc = locatePeResourceSection(fd, st.size, {minOptional: 96});
    if (loc.status === 'none') return {done: true, value: null};
    if (loc.status !== 'ok') return {done: false};
    const {rsrcRva, rsrcSize, rsrcBase, rsrcEnd} = loc;
    const budget = {nodes: 0, max: PE_MAX_NODES};
    const readDir = off => readResDirEntries((p, len) => readAt(fd, p, len), off, rsrcBase, rsrcEnd, {maxCount: 64, budget});
    const types = readDir(rsrcBase);
    if (!types) return {done: false};
    const verTypes = types.filter(entry => entry.id === 16 && entry.dir);
    if (!verTypes.length) return {done: true, value: null};
    if (verTypes.length !== 1) return {done: false};
    const names = readDir(rsrcBase + verTypes[0].offset);
    if (!names || names.length !== 1 || !names[0].dir) return {done: false};
    const langs = readDir(rsrcBase + names[0].offset);
    if (!langs || langs.length !== 1 || langs[0].dir) return {done: false};
    const entryOff = rsrcBase + langs[0].offset;
    if (entryOff < rsrcBase || entryOff + 16 > rsrcEnd) return {done: false};
    const dataEntry = readAt(fd, entryOff, 16);
    if (!dataEntry) return {done: false};
    const dataRva = dataEntry.readUInt32LE(0), dataSize = dataEntry.readUInt32LE(4);
    if (!dataSize || dataSize > 1024 * 1024 || dataSize > rsrcSize || dataRva < rsrcRva) return {done: false};
    const rel = dataRva - rsrcRva, dataOff = rsrcBase + rel;
    if (rel + dataSize > rsrcSize || dataOff < rsrcBase || dataOff + dataSize > rsrcEnd) return {done: false};
    const info = readAt(fd, dataOff, dataSize);
    return info ? parsePeVersionInfo(info) : {done: false};
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'EISDIR' ? {done: true, value: null} : {done: false};
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
}

export function readClaudeFileVersion(file, {fileVersionReader, timeoutMs = 5000} = {}) {
  if (fileVersionReader) return parseVersion(fileVersionReader(file))?.text ?? null;
  const native = readPeFileVersionNative(file);
  if (native.done) return native.value;
  const escaped = String(file).replace(/'/g, "''");
  const script = `$ErrorActionPreference='Stop';$v=(Get-Item -LiteralPath '${escaped}').VersionInfo;` +
    `[pscustomobject]@{fileVersion=[string]$v.FileVersion;major=[int]$v.FileMajorPart;` +
    `minor=[int]$v.FileMinorPart;build=[int]$v.FileBuildPart;revision=[int]$v.FilePrivatePart} | ConvertTo-Json -Compress`;
  try {
    const value = JSON.parse(powershellFailure(powershell(script, timeoutMs), timeoutMs));
    if (typeof value.fileVersion !== 'string' || !value.fileVersion.trim()) return null;
    const parts = [value.major, value.minor, value.build, value.revision];
    if (parts.some(part => !Number.isSafeInteger(part) || part < 0 || part > 65535) || parts.every(part => part === 0)) return null;
    return parseVersion(parts.join('.'))?.text ?? null;
  } catch { return null; }
}

export function readClaudePackageVersion(file, {packageVersionReader} = {}) {
  if (packageVersionReader) return parseVersion(packageVersionReader(file))?.text ?? null;
  let dir = path.dirname(file);
  for (let depth = 0; depth < 5; depth++) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      if (data?.name === '@anthropic-ai/claude-code') return parseVersion(data.version)?.text ?? null;
    } catch (error) { if (error?.code !== 'ENOENT') return null; }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}
