import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {isWindowsAbsolutePath} from '../shared/settings-contract';
import {description as file} from './trusted-roots-location';
import {assertNoReparsePoint} from './trusted-path.mjs';
import {INSTANCE_COMMIT, INSTANCE_NONCE} from './build-instance.ts';

function absolute(value: unknown): value is string {
  return typeof value === 'string' && isWindowsAbsolutePath(value) && path.isAbsolute(value);
}

function readOrdinary(file: unknown) {
  if (!absolute(file)) return null;
  const full = path.resolve(file);
  for (let current = full;; current = path.dirname(current)) {
    const stat = fs.lstatSync(current, {throwIfNoEntry: false});
    if (!stat && current === full) return null;
    if (!stat) throw Error('TRUSTED_ROOTS_PATH');
    if (stat.isSymbolicLink() || (current === full && (!stat.isFile() || stat.nlink !== 1))) return null;
    if (current === path.dirname(current)) break;
  }
  if (fs.realpathSync.native(full).toLowerCase() !== full.toLowerCase()) return null;
  assertNoReparsePoint(full);
  const stream = fs.openSync(full, 'r');
  try {
    const opened = fs.fstatSync(stream);
    const visible = fs.lstatSync(full);
    if (!opened.isFile() || opened.nlink !== 1 || !visible.isFile() ||
        opened.ino !== visible.ino || opened.dev !== visible.dev ||
        fs.realpathSync.native(full).toLowerCase() !== full.toLowerCase()) return null;
    return fs.readFileSync(stream, 'utf8');
  } finally {
    fs.closeSync(stream);
  }
}

const tlsId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const pluginId = 'terminal-claude-provider';

function ordinaryDirectory(directory: unknown) {
  if (!absolute(directory)) return null;
  const resolved = path.resolve(directory);
  const stat = fs.lstatSync(resolved);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) return null;
  assertNoReparsePoint(resolved);
  return resolved;
}

export function resolveCurrentPluginRoot(paseoHome: string, legacyRoot?: unknown) {
  if (INSTANCE_NONCE === null) {
    if (legacyRoot !== undefined) return ordinaryDirectory(legacyRoot);
    const config = readOrdinary(path.join(paseoHome, 'config.json'));
    return config ? ordinaryDirectory(JSON.parse(config)?.plugins?.[pluginId]?.path) : null;
  }
  const installRoot = path.join(paseoHome, 'plugins', pluginId);
  if (!ordinaryDirectory(installRoot)) return null;
  const matches = [];
  for (const entry of fs.readdirSync(installRoot, {withFileTypes: true})) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const base = path.join(installRoot, entry.name);
    for (const candidate of [base, path.join(base, 'checkout', 'stage', 'terminal-chat')]) {
      try {
        const marker = readOrdinary(path.join(candidate, '.instance-nonce.json'));
        const record = marker ? JSON.parse(marker) : null;
        if (record?.v === 1 && record.nonce === INSTANCE_NONCE && ordinaryDirectory(candidate)) matches.push(candidate);
      } catch {}
    }
  }
  return matches.length === 1 ? matches[0] : null;
}

export function resolveTrustedRuntime() {
  try {
    const paseoHome = process.env.PASEO_HOME || path.join(os.homedir(), '.paseo');
    const shared = path.join(paseoHome, 'plugin-data', pluginId, 'trusted-roots.json');
    const selected = fs.lstatSync(shared, {throwIfNoEntry: false}) ? shared : file;
    const content = readOrdinary(selected);
    if (!content) return null;
    const description = JSON.parse(content);
    if (!description || typeof description !== 'object') return null;
    const companion = description.kind === 'terminal-chat-protected-roots';
    if (companion && description.v !== undefined && description.v !== 1 && description.v !== 2) return null;
    const portable = companion && description.v === 2;
    if (!portable) {
      const legacyRoot = companion ? description.pluginRoot : description.trustedPluginRoot;
      if (!absolute(legacyRoot)) return null;
      const location = path.join(legacyRoot, 'server', 'trusted-roots-location.ts');
      if (readOrdinary(location) !== `export const description = ${JSON.stringify(selected)};\n`) return null;
    }
    const pluginRoot = resolveCurrentPluginRoot(paseoHome,
      portable ? undefined : companion ? description.pluginRoot : description.trustedPluginRoot);
    if (!pluginRoot) return null;
    const runtimeContent = companion ? readOrdinary(description.runtimeFile) : content;
    if (!runtimeContent) return null;
    const writer = companion ? JSON.parse(runtimeContent) : description;
    if (!writer || typeof writer !== 'object') return null;
    const {nativeMcpPrivateRoot, registry, nativeMcpTlsRef} = writer;
    const state = companion ? description.stateRoot : writer.stateRoot;
    if (!absolute(nativeMcpPrivateRoot) || !absolute(registry) || !absolute(state)) return null;
    const rtPath = companion ? description.runtimeFile : selected;
    if (path.dirname(path.resolve(rtPath)).toLowerCase() !== path.resolve(registry).toLowerCase()) return null;
    if (nativeMcpTlsRef != null && (typeof nativeMcpTlsRef.id !== 'string' || !tlsId.test(nativeMcpTlsRef.id))) return null;
    const certificates = typeof nativeMcpTlsRef?.id === 'string' && tlsId.test(nativeMcpTlsRef.id)
      ? path.join(nativeMcpPrivateRoot, nativeMcpTlsRef.id)
      : writer.certificateRoot ?? (companion ? description.certificateRoot : null);
    if (certificates != null && !absolute(certificates)) return null;
    return {pluginRoot, pluginCommit: INSTANCE_COMMIT, runtimeFile:rtPath as string, registry, stateRoot:state, protectedRoots:Object.freeze([nativeMcpPrivateRoot, registry, state, ...(certificates == null ? [] : [certificates])])};
  } catch {
    return null;
  }
}

export const runtime = Object.freeze({
  get protectedRoots() { return resolveTrustedRuntime()?.protectedRoots ?? null; },
});
