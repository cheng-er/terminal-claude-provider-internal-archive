import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const checkAttributes = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$at = [Console]::In.ReadToEnd()
while ($at) {
  if ([IO.File]::GetAttributes($at) -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
  $at = [IO.Path]::GetDirectoryName($at)
}
`;

const cache = new Map();

function keyOf(file) {
  return process.platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
}

function ancestors(file) {
  const chain = [];
  let current = path.resolve(file);
  while (true) {
    chain.push(current);
    const parent = path.dirname(current);
    if (parent === current) return chain;
    current = parent;
  }
}

function defaultStat(file) {
  try {
    const info = fs.statSync(file, {bigint: true});
    return {dev: info.dev, ino: info.ino, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs};
  } catch {
    return null;
  }
}

function sameSnapshot(a, b) {
  return a !== null && b !== null &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs;
}

function runPowerShell(file) {
  const system = process.env.SystemRoot;
  if (!system || !path.isAbsolute(system)) throw Error('TRUSTED_ROOTS_OS_PATH');
  const powershell = path.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const {status} = childProcess.spawnSync(powershell, ['-NoLogo', '-NonInteractive', '-NoProfile', '-Command', checkAttributes], {
    input: file, stdio: ['pipe', 'ignore', 'ignore'], timeout: 5000, windowsHide: true,
  });
  if (status !== 0) throw Error('TRUSTED_ROOTS_LINK');
}

export function resetTrustedPathCache() {
  cache.clear();
}

export function assertNoReparsePoint(file, {check = runPowerShell, stat = defaultStat, store = cache} = {}) {
  if (process.platform !== 'win32') return;
  const chain = ancestors(file);
  let hit = true;
  for (const entry of chain) {
    const cached = store.get(keyOf(entry));
    const current = cached ? stat(entry) : null;
    if (!cached || !sameSnapshot(cached, current)) {
      hit = false;
      break;
    }
  }
  if (hit) return;
  try {
    check(file);
  } catch (error) {
    for (const entry of chain) store.delete(keyOf(entry));
    throw error;
  }
  const snapshots = [];
  for (const entry of chain) {
    const current = stat(entry);
    if (!current) {
      for (const item of chain) store.delete(keyOf(item));
      return;
    }
    snapshots.push([keyOf(entry), current]);
  }
  for (const [key, current] of snapshots) store.set(key, current);
}
