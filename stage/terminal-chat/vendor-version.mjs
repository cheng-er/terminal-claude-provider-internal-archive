// Rejecting check: the external SDK must come from the committed lock-built
// artifact and the real daemon handshake must report the same full version.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const upgradeNotice = '终端 Claude 的锁定 SDK 工件与当前 Paseo 不一致，请安装匹配版本的插件工件后重试。';
export const artifactRoot = path.join(import.meta.dirname, 'sdk');
export const manifestFile = path.join(artifactRoot, 'manifest.json');
const lockFile = path.join(import.meta.dirname, 'package-lock.json');
let cached;

function fail(message) {
  throw Object.assign(Error(message), {code: 'SDK_ARTIFACT_INVALID'});
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function relativeFile(root, relative) {
  if (typeof relative !== 'string' || !relative || relative.includes('\\') || path.isAbsolute(relative)) fail(`Invalid artifact path: ${relative}`);
  const file = path.resolve(root, relative);
  const inside = path.relative(path.resolve(root), file);
  if (inside.startsWith('..') || path.isAbsolute(inside)) fail(`Artifact path leaves its root: ${relative}`);
  return file;
}
export function readSdkArtifact({root = artifactRoot, fresh = false} = {}) {
  if (!fresh && cached?.root === root) return cached.value;
  const manifestPath = path.join(root, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    fail(`Missing or unreadable SDK artifact manifest: ${manifestPath}`);
  }
  if (manifest.schema !== 1 || manifest.kind !== 'terminal-claude-sdk-artifact') fail('Unexpected SDK artifact manifest');
  if (typeof manifest.clientVersion !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.clientVersion)) fail('SDK artifact has no locked client version');
  if (!manifest.files || typeof manifest.files !== 'object') fail('SDK artifact has no file manifest');
  if (!Array.isArray(manifest.packages) || manifest.packages.length === 0) fail('SDK artifact has no package evidence');
  for (const entry of manifest.entries ?? []) relativeFile(root, entry);
  let lock;
  try {
    lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  } catch (error) {
    fail('package-lock.json is missing');
  }
  const lockBytes = fs.readFileSync(lockFile);
  if (manifest.lockfile?.sha256 !== sha256(lockBytes)) fail('SDK artifact was built from a different package-lock.json');
  const locked = lock.packages?.[`node_modules/@getpaseo/client`];
  if (locked?.version !== manifest.clientVersion) fail('SDK artifact client version differs from package-lock.json');
  for (const pkg of manifest.packages) {
    const item = lock.packages?.[`node_modules/${pkg.name}`];
    if (!item || item.version !== pkg.version || item.integrity !== pkg.integrity) fail(`SDK artifact package evidence differs from the lock: ${pkg.name}`);
  }
  for (const [relative, digest] of Object.entries(manifest.files)) {
    const file = relativeFile(root, relative);
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch (error) {
      fail(`SDK artifact file missing: ${relative}`);
    }
    if (sha256(bytes) !== digest) fail(`SDK artifact file modified: ${relative}`);
  }
  const value = {clientVersion: manifest.clientVersion, packages: manifest.packages.length, files: Object.keys(manifest.files).length, source: manifest.source?.registry ?? null};
  cached = {root, value};
  return value;
}
export function resetSdkArtifactCache() {
  cached = undefined;
}
export function verifySdkArtifact(options) {
  return readSdkArtifact(options);
}
export function compareVersions(client, log, notify, options = {}) {
  const daemon = client.getLastServerInfoMessage()?.version ?? null;
  let artifact;
  try {
    artifact = readSdkArtifact(options);
  } catch (error) {
    log('sdk-artifact-rejected', {daemon, artifact: null, error: String(error.message ?? error)});
    notify?.(upgradeNotice);
    return false;
  }
  const details = {artifact: artifact.clientVersion, daemon, packages: artifact.packages, source: artifact.source};
  if (!daemon) {
    log('sdk-version-unavailable', details);
    notify?.(upgradeNotice);
    return false;
  }
  if (artifact.clientVersion !== daemon) {
    log('sdk-version-mismatch', details);
    notify?.(upgradeNotice);
    return false;
  }
  log('sdk-version-match', details);
  return true;
}
