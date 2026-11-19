// Build the pinned Node SDK artifact from package-lock.json without running
// lifecycle scripts. The committed sdk/ directory is the only SDK source used
// by the external bridge/coordinator processes; production never runs npm.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {builtinModules} from 'node:module';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {ARTIFACT_MANIFEST_ANCHOR, manifestDigest} from '../sdk-artifact.mjs';

const root = path.resolve(import.meta.dirname, '..');
const lockFile = path.join(root, 'package-lock.json');
const packageFile = path.join(root, 'package.json');
const defaultOut = path.join(root, 'sdk');
const allowedHosts = new Set(['registry.npmjs.org', 'registry.npmmirror.com']);
const clientName = '@getpaseo/client';
const entries = [
  'node_modules/@getpaseo/client/dist/daemon-client.js',
  'node_modules/@getpaseo/client/dist/index.js',
  'node_modules/@getpaseo/protocol/dist/agent-title-limits.js',
];
const builtins = new Set([...builtinModules, ...builtinModules.map(name => `node:${name}`)]);
const moduleFile = /\.[cm]?js$/;
const requireMode = (file, data) => file.endsWith('.cjs') || (data.type !== 'module' && !file.endsWith('.mjs'));

function fail(message) {
  throw new Error(`SDK_ARTIFACT: ${message}`);
}
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
function toPosix(value) {
  return value.split(path.sep).join('/');
}
function isInside(directory, file) {
  const relative = path.relative(directory, file);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}
function lockPackages(lock) {
  if (lock.lockfileVersion !== 3) fail(`unsupported lockfileVersion ${lock.lockfileVersion}`);
  const packages = new Map();
  for (const [key, value] of Object.entries(lock.packages)) {
    if (key === '') continue;
    const match = /^node_modules\/((?:@[^/]+\/)?[^/]+)$/.exec(key);
    if (!match) fail(`unsupported lock path ${key}`);
    if (!value.version) fail(`missing version for ${key}`);
    if (!/^sha512-/.test(value.integrity ?? '')) fail(`missing sha512 integrity for ${key}`);
    if (typeof value.resolved !== 'string') fail(`missing resolved URL for ${key}`);
    const url = new URL(value.resolved);
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname)) fail(`untrusted source for ${key}: ${value.resolved}`);
    packages.set(match[1], {version: value.version, resolved: value.resolved, integrity: value.integrity, license: value.license});
  }
  return packages;
}
function assertRootDependencies(manifest, lock) {
  const declared = Object.entries(manifest.dependencies ?? {});
  if (declared.length !== 1 || declared[0][0] !== clientName) fail(`package.json must declare only ${clientName}`);
  const version = declared[0][1];
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) fail(`dependency must be an exact version, got ${version}`);
  const rootLock = lock.packages[''];
  const locked = Object.entries(rootLock?.dependencies ?? {});
  if (locked.length !== 1 || locked[0][0] !== clientName || locked[0][1] !== version) fail('package-lock root dependencies differ from package.json');
  for (const forbidden of ['@getpaseo/plugin', 'zod', 'react']) {
    if (Object.hasOwn(manifest.dependencies ?? {}, forbidden)) fail(`host-provided module must not be packaged: ${forbidden}`);
  }
  const lockedClient = lock.packages[`node_modules/${clientName}`];
  if (lockedClient?.version !== version) fail(`lock does not pin ${clientName}@${version}`);
}
function npmCli() {
  const candidates = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    'C:/Program Files/nodejs/node_modules/npm/bin/npm-cli.js',
  ].filter(Boolean);
  return candidates.find(file => fs.existsSync(file)) ?? null;
}
function runNpm(directory) {
  const cli = npmCli();
  if (!cli) fail('npm CLI not found; run the publish build with a Node installation that bundles npm');
  const env = {...process.env, NODE_OPTIONS: '', npm_config_ignore_scripts: 'true'};
  for (const key of Object.keys(env)) if (/^NODE_TEST_|^NODE_CHANNEL_/.test(key)) delete env[key];
  const result = spawnSync(process.execPath, [cli, 'ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--registry=https://registry.npmjs.org'], {cwd: directory, env, encoding: 'utf8', windowsHide: true, timeout: 600000});
  if (result.error) fail(`npm ci failed to start: ${result.error.message}`);
  if (result.status !== 0) fail(`npm ci exited ${result.status}: ${(result.stderr ?? '').slice(-2000)}`);
}
function installClosure(install, locked) {
  function packageDir(name, baseDir = install) {
    return path.join(baseDir, 'node_modules', ...name.split('/'));
  }
  function packageFor(name) {
    const directory = packageDir(name);
    const manifest = path.join(directory, 'package.json');
    if (!fs.existsSync(manifest)) fail(`runtime dependency not installed: ${name}`);
    return {dir: directory, data: readJson(manifest)};
  }
  function owner(file) {
    let directory = path.dirname(file);
    for (;;) {
      if (fs.existsSync(path.join(directory, 'package.json'))) {
        const data = readJson(path.join(directory, 'package.json'));
        if (data.name) return {dir: directory, data};
        return owner(path.join(path.dirname(directory), '_owner.js'));
      }
      const parent = path.dirname(directory);
      if (parent === directory) fail(`missing package owner for ${file}`);
      directory = parent;
    }
  }
  function conditionValue(value, mode) {
    if (typeof value === 'string') return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const picked = conditionValue(item, mode);
        if (picked) return picked;
      }
      return undefined;
    }
    if (value && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        if (['node', 'default', mode ? 'require' : 'import'].includes(key)) {
          const picked = conditionValue(item, mode);
          if (picked) return picked;
        }
      }
    }
    return undefined;
  }
  function resolveExport(pkg, subpath, mode) {
    const exports = pkg.data.exports;
    if (!exports) return subpath || pkg.data.main || 'index.js';
    const key = subpath ? `./${subpath}` : '.';
    let entry;
    if (typeof exports === 'string' || !Object.keys(exports).some(name => name.startsWith('.'))) {
      entry = subpath ? undefined : exports;
    } else {
      entry = exports[key];
    }
    if (entry === undefined && typeof exports === 'object') {
      for (const [pattern, value] of Object.entries(exports)) {
        if (!pattern.includes('*')) continue;
        const [prefix, suffix] = pattern.split('*');
        if (!key.startsWith(prefix) || (suffix && !key.endsWith(suffix))) continue;
        entry = conditionValue(value, mode)?.replaceAll('*', key.slice(prefix.length, suffix ? -suffix.length : undefined));
        break;
      }
    }
    const target = conditionValue(entry, mode);
    if (!target) fail(`unsupported export ${key} in ${pkg.data.name}`);
    return target;
  }
  function resolveSpecifier(specifier, baseFile, mode) {
    if (specifier.startsWith('.')) {
      const candidate = path.resolve(path.dirname(baseFile), specifier);
      for (const file of [candidate, `${candidate}.js`, `${candidate}.cjs`, `${candidate}.mjs`, `${candidate}.json`, path.join(candidate, 'index.js')]) {
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return file;
      }
      fail(`missing relative dependency ${specifier} from ${baseFile}`);
    }
    if (specifier.startsWith('#')) fail(`package imports are not supported: ${specifier}`);
    const parts = specifier.split('/');
    const name = parts.splice(0, specifier.startsWith('@') ? 2 : 1).join('/');
    const pkg = packageFor(name);
    const target = resolveExport(pkg, parts.join('/'), mode);
    const candidate = path.resolve(pkg.dir, target);
    if (!isInside(pkg.dir, candidate)) fail(`package export escapes ${name}: ${specifier}`);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    return resolveSpecifier(`./${target}`, path.join(pkg.dir, 'package.json'), mode);
  }

  const files = new Map();
  const packages = new Map();
  const excluded = new Set();
  function visit(file) {
    const absolute = path.resolve(file);
    if (files.has(absolute)) return;
    const pkg = owner(absolute);
    if (!isInside(pkg.dir, absolute)) fail(`file escapes package ${pkg.data.name}`);
    if (!packages.has(pkg.data.name)) packages.set(pkg.data.name, pkg);
    else if (packages.get(pkg.data.name).dir !== pkg.dir) fail(`conflicting locations for ${pkg.data.name}`);
    if (fs.lstatSync(absolute).isSymbolicLink()) fail(`symlink in dependency closure: ${absolute}`);
    const relative = toPosix(path.relative(pkg.dir, absolute));
    files.set(absolute, `node_modules/${pkg.data.name}/${relative}`);
    if (!moduleFile.test(absolute)) return;
    const source = fs.readFileSync(absolute, 'utf8');
    const specs = new Set([...source.matchAll(/\b(?:from\s*|import\s*\(\s*|import\s*|require\s*\(\s*)["']([^"'\n]+)["']/g)].map(match => match[1]));
    for (const specifier of specs) {
      if (builtins.has(specifier)) continue;
      const name = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0];
      if (pkg.data.peerDependenciesMeta?.[name]?.optional || pkg.data.optionalDependencies?.[name]) {
        excluded.add(name);
        continue;
      }
      visit(resolveSpecifier(specifier, absolute, requireMode(absolute, pkg.data)));
    }
  }
  for (const entry of entries) visit(path.join(install, ...entry.split('/')));
  // Every locked package keeps at least its default entry so lazy require('ws')
  // and similar feature-detected fallbacks resolve inside the artifact.
  for (const name of locked.keys()) {
    if (packages.has(name)) continue;
    const pkg = packageFor(name);
    visit(resolveSpecifier(name, path.join(install, 'package.json'), false));
  }
  for (const pkg of packages.values()) {
    files.set(path.join(pkg.dir, 'package.json'), `node_modules/${pkg.data.name}/package.json`);
    for (const name of fs.readdirSync(pkg.dir)) {
      if (/^(license|copying|notice)(\.|$)/i.test(name) && fs.statSync(path.join(pkg.dir, name)).isFile()) {
        files.set(path.join(pkg.dir, name), `node_modules/${pkg.data.name}/${name}`);
      }
    }
  }
  for (const file of [...files.keys()]) {
    const pkg = owner(file);
    for (let directory = path.dirname(file); directory !== pkg.dir; directory = path.dirname(directory)) {
      const manifest = path.join(directory, 'package.json');
      if (fs.existsSync(manifest)) files.set(manifest, `node_modules/${pkg.data.name}/${toPosix(path.relative(pkg.dir, manifest))}`);
    }
  }
  return {files, packages, excluded};
}
function manifestFor(lock, lockBytes, closure) {
  const files = {};
  let bytes = 0;
  const ordered = [...closure.files.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  for (const [source, relative] of ordered) {
    const content = fs.readFileSync(source);
    files[relative] = sha256(content);
    bytes += content.length;
  }
  const packages = [...closure.packages.values()].map(pkg => {
    const locked = lock.packages[`node_modules/${pkg.data.name}`];
    if (!locked) fail(`installed package missing from lock: ${pkg.data.name}`);
    if (locked.version !== pkg.data.version) fail(`installed version differs for ${pkg.data.name}: ${pkg.data.version} != ${locked.version}`);
    return {name: pkg.data.name, version: pkg.data.version, resolved: locked.resolved, integrity: locked.integrity};
  }).sort((a, b) => a.name.localeCompare(b.name));
  return {
    schema: 1,
    kind: 'terminal-claude-sdk-artifact',
    artifact: 'sdk/',
    generatedAt: new Date().toISOString(),
    clientVersion: lock.packages[`node_modules/${clientName}`].version,
    lockfile: {file: 'package-lock.json', lockfileVersion: lock.lockfileVersion, sha256: sha256(lockBytes)},
    source: {packageManager: 'npm', registry: 'https://registry.npmjs.org', install: 'npm ci --ignore-scripts --omit=dev'},
    entries,
    excludedOptionalPeers: [...closure.excluded].sort(),
    packages,
    fileCount: Object.keys(files).length,
    byteCount: bytes,
    files,
  };
}
function verifyInstalled(locked, install) {
  const hidden = path.join(install, 'node_modules', '.package-lock.json');
  if (!fs.existsSync(hidden)) fail('npm did not write node_modules/.package-lock.json');
  const installed = readJson(hidden);
  for (const [name, entry] of Object.entries(installed.packages ?? {})) {
    const key = name.replace(/^node_modules\//, '');
    if (!key) continue;
    const lock = locked.get(key);
    if (!lock) fail(`installed package is not in lock: ${key}`);
    if (lock.version !== entry.version) fail(`installed version differs for ${key}`);
    if (entry.integrity && entry.integrity !== lock.integrity) fail(`installed integrity differs for ${key}`);
  }
}
function loadProbe(directory) {
  const probe = path.join(directory, '.load-probe.mjs');
  const url = name => pathToFileURL(path.join(directory, 'node_modules', ...name.split('/'), 'index.js')).href;
  fs.writeFileSync(probe, `import {DaemonClient} from ${JSON.stringify(pathToFileURL(path.join(directory, entries[0])).href)};\nimport ${JSON.stringify(pathToFileURL(path.join(directory, entries[1])).href)};\nimport ${JSON.stringify(pathToFileURL(path.join(directory, entries[2])).href)};\nif (typeof DaemonClient !== 'function') throw new Error('DaemonClient export missing');\n`);
  const result = spawnSync(process.execPath, [probe], {env: {...process.env, NODE_OPTIONS: ''}, encoding: 'utf8', windowsHide: true, timeout: 60000});
  fs.rmSync(probe, {force: true});
  if (result.status !== 0) fail(`artifact does not load: ${(result.stderr ?? '').slice(-2000)}`);
}
function writeArtifact(out, manifest, closure) {
  if (fs.existsSync(out) && (!fs.lstatSync(out).isDirectory() || fs.lstatSync(out).isSymbolicLink())) fail(`artifact target must be an ordinary directory: ${out}`);
  const stage = `${out}.stage-${randomUUID()}`;
  const backup = `${out}.backup-${randomUUID()}`;
  fs.mkdirSync(stage, {recursive: false});
  let moved = false;
  try {
    for (const [source, relative] of closure.files) {
      const target = path.join(stage, relative);
      fs.mkdirSync(path.dirname(target), {recursive: true});
      fs.copyFileSync(source, target);
    }
    fs.writeFileSync(path.join(stage, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    loadProbe(stage);
    if (fs.existsSync(out)) {
      fs.renameSync(out, backup);
      moved = true;
    }
    fs.renameSync(stage, out);
    if (moved) fs.rmSync(backup, {recursive: true});
  } catch (error) {
    if (fs.existsSync(stage)) fs.rmSync(stage, {recursive: true, force: true});
    if (moved && !fs.existsSync(out)) fs.renameSync(backup, out);
    throw error;
  }
}
function walkArtifact(directory, base = directory) {
  const out = {};
  for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) Object.assign(out, walkArtifact(file, base));
    else if (entry.isFile()) out[toPosix(path.relative(base, file))] = file;
    else fail(`unexpected entry in artifact: ${file}`);
  }
  return out;
}
function checkArtifact(out) {
  const manifestPath = path.join(out, 'manifest.json');
  if (!fs.existsSync(manifestPath)) fail(`manifest missing: ${manifestPath}`);
  const manifest = readJson(manifestPath);
  if (manifestDigest(manifest) !== ARTIFACT_MANIFEST_ANCHOR) fail('manifest digest differs from the reviewed anchor in sdk-artifact.mjs; update it only in a reviewed SDK upgrade');
  const lockBytes = fs.readFileSync(lockFile);
  if (manifest.lockfile?.sha256 !== sha256(lockBytes)) fail('manifest was built from a different package-lock.json');
  const lock = readJson(lockFile);
  const packages = lockPackages(lock);
  const listed = new Map(manifest.packages.map(pkg => [pkg.name, pkg]));
  if (listed.size !== packages.size) fail('manifest package list differs from lock');
  for (const [name, locked] of packages) {
    const item = listed.get(name);
    if (!item || item.version !== locked.version || item.integrity !== locked.integrity || item.resolved !== locked.resolved) fail(`manifest package evidence differs for ${name}`);
  }
  const actual = walkArtifact(out);
  delete actual['manifest.json'];
  const expected = manifest.files;
  for (const relative of Object.keys(expected)) {
    if (!actual[relative]) fail(`artifact file missing: ${relative}`);
    if (sha256(fs.readFileSync(actual[relative])) !== expected[relative]) fail(`artifact file modified: ${relative}`);
  }
  for (const relative of Object.keys(actual)) if (!Object.hasOwn(expected, relative)) fail(`unexpected artifact file: ${relative}`);
  for (const entry of entries) if (!actual[entry]) fail(`artifact entry missing: ${entry}`);
  return {files: Object.keys(actual).length, packages: listed.size, clientVersion: manifest.clientVersion};
}

const args = process.argv.slice(2);
let out = defaultOut;
let check = false;
for (let index = 0; index < args.length; index++) {
  if (args[index] === '--check') check = true;
  else if (args[index] === '--out' && args[index + 1]) out = path.resolve(args[++index]);
  else fail(`usage: node tools/build-sdk.mjs [--check] [--out <directory>]`);
}
const manifest = readJson(packageFile);
const lock = readJson(lockFile);
const lockBytes = fs.readFileSync(lockFile);
assertRootDependencies(manifest, lock);
const locked = lockPackages(lock);
if (check) {
  console.log(JSON.stringify({check: 'ok', out, ...checkArtifact(out)}));
  process.exit(0);
}
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'terminal-claude-sdk-'));
const install = path.join(work, 'install');
fs.mkdirSync(install);
fs.copyFileSync(packageFile, path.join(install, 'package.json'));
fs.copyFileSync(lockFile, path.join(install, 'package-lock.json'));
try {
  runNpm(install);
  verifyInstalled(locked, install);
  const closure = installClosure(install, locked);
  const artifact = manifestFor(lock, lockBytes, closure);
  const digest = manifestDigest(artifact);
  if (digest !== ARTIFACT_MANIFEST_ANCHOR) fail(`rebuilt manifest digest ${digest} differs from the reviewed anchor in sdk-artifact.mjs; update the anchor only in a reviewed SDK upgrade`);
  writeArtifact(out, artifact, closure);
  console.log(JSON.stringify({built: out, clientVersion: artifact.clientVersion, packages: artifact.packages.length, files: artifact.fileCount, bytes: artifact.byteCount, excludedOptionalPeers: artifact.excludedOptionalPeers}));
} finally {
  fs.rmSync(work, {recursive: true, force: true});
}
