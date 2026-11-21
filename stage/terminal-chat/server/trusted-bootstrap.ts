import fs from 'node:fs';
import path from 'node:path';
import {isWindowsAbsolutePath} from '../shared/settings-contract';
import {description as file} from './trusted-roots-location';
import {assertNoReparsePoint} from './trusted-path.mjs';

function absolute(value: unknown): value is string {
  return typeof value === 'string' && isWindowsAbsolutePath(value) && path.isAbsolute(value);
}

function readOrdinary(file: unknown) {
  if (!absolute(file)) return null;
  const full = path.resolve(file);
  for (let current = full;; current = path.dirname(current)) {
    const stat = fs.lstatSync(current);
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

export function resolveTrustedRuntime() {
  try {
    const content = readOrdinary(file);
    if (!content) return null;
    const description = JSON.parse(content);
    if (!description || typeof description !== 'object') return null;
    const companion = description.kind === 'terminal-chat-protected-roots';
    const pluginRoot = companion ? description.pluginRoot : description.trustedPluginRoot;
    if (!absolute(pluginRoot)) return null;
    const location = path.join(pluginRoot,'server','trusted-roots-location.ts');
    if (readOrdinary(location) !== `export const description = ${JSON.stringify(file)};\n`) return null;
    const runtimeContent = companion ? readOrdinary(description.runtimeFile) : content;
    if (!runtimeContent) return null;
    const writer = companion ? JSON.parse(runtimeContent) : description;
    if (!writer || typeof writer !== 'object') return null;
    const {nativeMcpPrivateRoot, registry, nativeMcpTlsRef} = writer;
    const state = companion ? description.stateRoot : writer.stateRoot;
    if (!absolute(nativeMcpPrivateRoot) || !absolute(registry) || !absolute(state)) return null;
    const rtPath = companion ? description.runtimeFile : file;
    if (path.dirname(path.resolve(rtPath)).toLowerCase() !== path.resolve(registry).toLowerCase()) return null;
    if (nativeMcpTlsRef != null && (typeof nativeMcpTlsRef.id !== 'string' || !tlsId.test(nativeMcpTlsRef.id))) return null;
    const certificates = typeof nativeMcpTlsRef?.id === 'string' && tlsId.test(nativeMcpTlsRef.id)
      ? path.join(nativeMcpPrivateRoot, nativeMcpTlsRef.id)
      : writer.certificateRoot ?? (companion ? description.certificateRoot : null);
    if (certificates != null && !absolute(certificates)) return null;
    return {pluginRoot: path.resolve(pluginRoot), runtimeFile:rtPath as string, registry, protectedRoots:Object.freeze([nativeMcpPrivateRoot, registry, state, ...(certificates == null ? [] : [certificates])])};
  } catch {
    return null;
  }
}

export const runtime = Object.freeze({
  get protectedRoots() { return resolveTrustedRuntime()?.protectedRoots ?? null; },
});
