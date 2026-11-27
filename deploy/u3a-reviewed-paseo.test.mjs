import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import {options, ownRoot, repo} from './test-support.mjs';
import * as engine from './engine.mjs';
import {canonicalPath} from './platform.mjs';
import {hashFileSync, listReviewedVersions, resolveReviewedHost} from './reviewed-paseo.mjs';

const realInstall = 'C:\\Program Files\\Paseo';
const sha = b => createHash('sha256').update(b).digest('hex');
const blob = b => createHash('sha1').update(Buffer.from('blob ' + b.length + '\0')).update(b).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};
const inside = (root, file) => {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};

function makeScratchEngine(t, versionJson, registryEntries) {
  const root = ownRoot(t);
  const sourceDir = path.join(root, 'stage', 'terminal-chat');
  const deployDir = path.join(root, 'deploy');
  const regDir = path.join(deployDir, 'reviewed-paseo');
  fs.cpSync(path.join(repo, 'stage', 'terminal-chat'), sourceDir, {recursive: true});
  writeJson(path.join(sourceDir, 'vendor', 'VERSION.json'), versionJson);
  fs.mkdirSync(regDir, {recursive: true});
  for (const name of ['engine.mjs', 'platform.mjs', 'rollback-projection.mjs', 'reviewed-paseo.mjs']) {
    fs.copyFileSync(path.join(repo, 'deploy', name), path.join(deployDir, name));
  }
  for (const [name, entry] of Object.entries(registryEntries)) {
    writeJson(path.join(regDir, name), entry);
  }
  const files = {};
  const walk = dir => {
    for (const ent of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else files[path.relative(sourceDir, full).split(path.sep).join('/')] = blob(fs.readFileSync(full));
    }
  };
  walk(sourceDir);
  writeJson(path.join(deployDir, 'candidate-manifest.json'), {base: engine.BASE, files});
  return {root, sourceDir, deployDir, regDir};
}

function makeFakeHost(dir, exeByte = 'fake-paseo-exe-v1', asarByte = 'fake-app-asar-v1') {
  const exePath = path.join(dir, 'Paseo.exe');
  const asarPath = path.join(dir, 'resources', 'app.asar');
  const runnerPath = path.join(dir, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  fs.mkdirSync(path.dirname(asarPath), {recursive: true});
  fs.mkdirSync(path.dirname(runnerPath), {recursive: true});
  fs.writeFileSync(exePath, exeByte);
  fs.writeFileSync(asarPath, asarByte);
  fs.writeFileSync(runnerPath, 'runner');
  return {
    exePath,
    asarPath,
    runnerPath,
    exeSha: sha(Buffer.from(exeByte)),
    asarSha: sha(Buffer.from(asarByte))
  };
}

function buildEntryForHost(version, hostDir, host, baseEntry) {
  const entry = structuredClone(baseEntry);
  entry.version = version;
  entry.installIdentity = {
    paseoExe: {fileVersion: version, sha256: host.exeSha},
    appAsar: {sha256: host.asarSha}
  };
  const fromRoot = path.dirname(entry.cli.program);
  const fromUrl = pathToFileURL(fromRoot).href;
  const toUrl = pathToFileURL(path.resolve(hostDir)).href;
  const remap = v => typeof v === 'string'
    ? (v.startsWith(fromRoot + '\\') ? path.resolve(hostDir) + v.slice(fromRoot.length)
      : v.startsWith(fromUrl + '/') ? toUrl + v.slice(fromUrl.length) : v)
    : Array.isArray(v) ? v.map(remap)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, remap(x)]))
    : v;
  entry.cli = remap(entry.cli);
  entry.cli.admissionPin.cliVersion = version;
  entry.cli.admissionPin.clientVersion = version;
  entry.cli.admissionPin.files[0].sha256 = host.exeSha;
  entry.cli.admissionPin.files[1].sha256 = host.asarSha;
  entry.cli.admissionPin.files[2].sha256 = sha(Buffer.from('runner'));
  return entry;
}

test('S1 migrates 0.16.2 baseline cleanly, preserves reviewed-cli.json and passes old 0.16.2 combination', async t => {
  const originalPath = path.join(repo, 'artifacts', 'm6', 'integrated-ebb9', 'reviewed-cli.json');
  const originalCli = readJson(originalPath);
  const entry0162 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.16.2.json'));
  assert.equal(entry0162.version, '0.16.2');
  assert.equal(entry0162.reviewedBy, 'deploy/review-paseo-version.mjs');
  assert.equal(Object.hasOwn(entry0162, 'reviewedAt'), false);
  assert.deepEqual(entry0162.installIdentity, {
    paseoExe: {
      fileVersion: null,
      sha256: '2c7d46cff24ecaef5dcfd2bea4350b41e3eeb316867c568be5069a309ba5671b'
    },
    appAsar: {
      sha256: '960e38aebd9224ada1d8fc6dd46c9a75b8584166754c7abcda05c4f36107202f'
    }
  });
  assert.deepEqual(entry0162.vendorSource, {
    sourceAgentSha256: 'db8fae662a6d61a4641e6def1a69917c5d017557874979aaa5b56909dfd1228b',
    modelManifestSha256: '4208c431ffb3711649a31ab6837d7cf720f01dcc051e2c482125af0b17a386b5'
  });
  assert.deepEqual(entry0162.cli, originalCli);

  const versions = listReviewedVersions();
  assert.ok(versions.includes('0.16.2'));
  assert.ok(versions.includes('0.17.4'));
  assert.deepEqual(versions, [...versions].sort((a, b) => a.localeCompare(b, undefined, {numeric: true})));

  const root = ownRoot(t);
  const spec = {rehearsalRoot: root, reviewedCli: path.join(root, 'reviewed-cli.json')};
  const fake0162HostDir = path.join(spec.rehearsalRoot, 'Paseo-0162');
  makeFakeHost(fake0162HostDir, 'old-exe', 'old-asar');
  const injectedIdentity = {
    paseoExe: {fileVersion: null, sha256: entry0162.installIdentity.paseoExe.sha256},
    appAsar: {sha256: entry0162.installIdentity.appAsar.sha256}
  };
  const oldEntry = structuredClone(entry0162);
  oldEntry.cli.admissionPin.files[2].sha256 = sha(Buffer.from('runner'));
  const oldRegistry = path.join(root, 'registry');
  writeJson(path.join(oldRegistry, '0.16.2.json'), oldEntry);
  const resolved = resolveReviewedHost({paseoInstallRoot: fake0162HostDir, rehearsalRoot: spec.rehearsalRoot}, {
    registryDir: oldRegistry, readIdentity: () => injectedIdentity
  });
  assert.equal(resolved.version, '0.16.2');
  assert.equal(resolved.entry.cli.program, path.join(fake0162HostDir, 'Paseo.exe'));

  const vendor0162 = {
    schema: 1,
    paseoVersion: '0.16.2',
    pureRules: {
      source: 'Paseo 0.16.2 read-only source',
      ...entry0162.vendorSource,
      entries: ['claude-model-manifest.mjs']
    }
  };
  const {sourceDir, deployDir} = makeScratchEngine(t, vendor0162, {'0.16.2.json': oldEntry});
  const scratchEngine = await import(pathToFileURL(path.join(deployDir, 'engine.mjs')).href + '?s1=' + Date.now());
  spec.source = sourceDir;
  spec.paseoInstallRoot = fake0162HostDir;
  writeJson(spec.reviewedCli, resolved.entry.cli);
  const s1Options = {
    ...options,
    readIdentity: () => injectedIdentity
  };
  assert.deepEqual(scratchEngine.cliCheck(spec, s1Options), resolved.entry.cli);
  assert.doesNotThrow(() => scratchEngine.assertReviewedCli(resolved.entry.cli, spec, s1Options));
  assert.deepEqual(scratchEngine.sourceCheck(spec, s1Options), scratchEngine.tree(sourceDir));
});

test('S2 matches installed 0.17.4 by two SHA-256 digests and ignores fileVersion differences', async t => {
  const root = ownRoot(t);
  const hostDir = path.join(root, 'Paseo-copy');
  const host = makeFakeHost(hostDir, 'exe-bytes-match', 'asar-bytes-match');
  const base0174 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const entry = buildEntryForHost('0.17.4', hostDir, host, base0174);
  entry.installIdentity.paseoExe.fileVersion = '9.9.9-ignored';
  const regDir = path.join(root, 'registry');
  writeJson(path.join(regDir, '0.17.4.json'), entry);

  const byHashOnly = resolveReviewedHost(
    {paseoInstallRoot: hostDir, rehearsalRoot: root},
    {registryDir: regDir, readIdentity: () => ({paseoExe: {fileVersion: '0.17.4', sha256: host.exeSha}, appAsar: {sha256: host.asarSha}})}
  );
  assert.equal(byHashOnly.version, '0.17.4');

  const byNullFileVersion = resolveReviewedHost(
    {paseoInstallRoot: hostDir, rehearsalRoot: root},
    {registryDir: regDir, readIdentity: () => ({paseoExe: {fileVersion: null, sha256: host.exeSha}, appAsar: {sha256: host.asarSha}})}
  );
  assert.equal(byNullFileVersion.version, '0.17.4');

  const replicaDir = path.join(root, 'replica-paseo');
  makeFakeHost(replicaDir, 'exe-bytes-match', 'asar-bytes-match');
  const relocated = resolveReviewedHost({paseoInstallRoot: replicaDir, rehearsalRoot: root}, {registryDir: regDir});
  assert.equal(relocated.entry.cli.program, path.join(replicaDir, 'Paseo.exe'));
  assert.ok(relocated.entry.cli.admissionPin.moduleURL.startsWith(pathToFileURL(replicaDir).href + '/'));

  const spec = {source: path.join(repo, 'stage', 'terminal-chat'), reviewedCli: path.join(root, 'reviewed-cli.json'), paseoInstallRoot: replicaDir, rehearsalRoot: root};
  writeJson(spec.reviewedCli, relocated.entry.cli);
  assert.deepEqual(engine.cliCheck(spec, {...options, registryDir: regDir}), relocated.entry.cli);
  fs.writeFileSync(path.join(replicaDir, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js'), 'tampered');
  assert.throws(() => engine.cliCheck(spec, {...options, registryDir: regDir}), {code:'CLI_PIN_FILE_CHANGED'});
});

test('S3 and S5 validate source provenance independently of reviewed host', async t => {
  const spec = {};
  const entry0162 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.16.2.json'));
  const entry0174 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const hostRoot = ownRoot(t);
  const hostDir = path.join(hostRoot, 'Paseo-0174');
  const host = makeFakeHost(hostDir, 'host-174', 'asar-174');
  const synth0174 = buildEntryForHost('0.17.4', hostDir, host, entry0174);

  const v0173 = {schema: 1, paseoVersion: '0.17.3', pureRules: {sourceAgentSha256: 'a'.repeat(64), modelManifestSha256: 'b'.repeat(64), entries: []}};
  const m0173 = makeScratchEngine(t, v0173, {'0.16.2.json': entry0162, '0.17.4.json': synth0174});
  const eng0173 = await import(pathToFileURL(path.join(m0173.deployDir, 'engine.mjs')).href + '?s30=' + Date.now());
  assert.throws(
    () => eng0173.sourceCheck({...spec, source: m0173.sourceDir, paseoInstallRoot: hostDir, rehearsalRoot: hostRoot}, options),
    {code: 'VENDOR_VERSION'}
  );

  const v0162 = {schema: 1, paseoVersion: '0.16.2', pureRules: {...entry0162.vendorSource, entries: []}};
  const m0162 = makeScratchEngine(t, v0162, {'0.16.2.json': entry0162, '0.17.4.json': synth0174});
  const eng0162 = await import(pathToFileURL(path.join(m0162.deployDir, 'engine.mjs')).href + '?s3a=' + Date.now());
  assert.deepEqual(
    eng0162.sourceCheck({...spec, source: m0162.sourceDir, paseoInstallRoot: hostDir, rehearsalRoot: hostRoot}, options),
    eng0162.tree(m0162.sourceDir)
  );

  const badDigest = {
    schema: 1,
    paseoVersion: '0.17.4',
    pureRules: {
      sourceAgentSha256: '0'.repeat(64),
      modelManifestSha256: entry0174.vendorSource.modelManifestSha256,
      entries: []
    }
  };
  const mBad = makeScratchEngine(t, badDigest, {'0.17.4.json': synth0174});
  const engBad = await import(pathToFileURL(path.join(mBad.deployDir, 'engine.mjs')).href + '?s3b=' + Date.now());
  assert.throws(
    () => engBad.sourceCheck({...spec, source: mBad.sourceDir, paseoInstallRoot: hostDir, rehearsalRoot: hostRoot}, options),
    {code: 'VENDOR_SOURCE_MISMATCH'}
  );

  const v0174 = {
    schema: 1,
    paseoVersion: '0.17.4',
    pureRules: {...entry0174.vendorSource, entries: []}
  };
  const mGood = makeScratchEngine(t, v0174, {'0.17.4.json': synth0174});
  const engGood = await import(pathToFileURL(path.join(mGood.deployDir, 'engine.mjs')).href + '?s3c=' + Date.now());
  assert.deepEqual(
    engGood.sourceCheck({...spec, source: mGood.sourceDir, paseoInstallRoot: hostDir, rehearsalRoot: hostRoot}, options),
    engGood.tree(mGood.sourceDir)
  );
});

test('P3 distinguishes unknown versions from a different build of a reviewed version', t => {
  const root = ownRoot(t);
  const hostDir = path.join(root, 'host');
  const host = makeFakeHost(hostDir, 'reviewed-exe', 'reviewed-asar');
  const base = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const registryDir = path.join(root, 'registry');
  writeJson(path.join(registryDir, '0.17.4.json'), buildEntryForHost('0.17.4', hostDir, host, base));
  const resolve = identity => resolveReviewedHost({paseoInstallRoot: hostDir, rehearsalRoot: root}, {registryDir, readIdentity: () => identity});
  assert.throws(() => resolve({productVersion:'0.17.4', paseoExe: {fileVersion: '0.99.0', sha256: 'a'.repeat(64)}, appAsar: {sha256: host.asarSha}}), {code: 'REVIEWED_HOST_BUILD_MISMATCH'});
  assert.throws(() => resolve({productVersion:'0.18.0', paseoExe: {fileVersion: '0.17.4', sha256: 'a'.repeat(64)}, appAsar: {sha256: host.asarSha}}), {code: 'REVIEWED_HOST_UNKNOWN'});
  assert.throws(() => resolve({productVersion:'0.17.4', paseoExe: {fileVersion: '0.17.4', sha256: host.exeSha}, appAsar: {sha256: 'b'.repeat(64)}}), {code: 'REVIEWED_HOST_BUILD_MISMATCH'});
  assert.throws(() => resolve({paseoExe: {fileVersion: '0.18.0', sha256: 'a'.repeat(64)}, appAsar: {sha256: host.asarSha}}), {code: 'REVIEWED_HOST_UNKNOWN'});
  assert.equal(resolve({paseoExe: {fileVersion: '0.17.4', sha256: host.exeSha}, appAsar: {sha256: host.asarSha}}).version, '0.17.4');
});

test('P3 reads the product version from the candidate asar when classifying a new build', t => {
  const root = ownRoot(t);
  const hostDir = path.join(root, 'host');
  const host = makeFakeHost(hostDir, 'first-exe', 'placeholder');
  const packageAsar = (version, marker) => {
    const body = Buffer.from(JSON.stringify({version, marker}));
    const header = Buffer.from(JSON.stringify({files:{'package.json':{size:body.length, offset:'0'}}}));
    const prefix = Buffer.alloc(16);
    prefix.writeUInt32LE(4, 0); prefix.writeUInt32LE(header.length + 8, 4);
    prefix.writeUInt32LE(header.length + 4, 8); prefix.writeUInt32LE(header.length, 12);
    return Buffer.concat([prefix, header, body]);
  };
  const firstAsar = packageAsar('0.17.4', 'a');
  fs.writeFileSync(host.asarPath, firstAsar);
  host.asarSha = sha(firstAsar);
  const base = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const registryDir = path.join(root, 'registry');
  writeJson(path.join(registryDir, '0.17.4.json'), buildEntryForHost('0.17.4', hostDir, host, base));
  const resolve = () => resolveReviewedHost({paseoInstallRoot:hostDir, rehearsalRoot:root}, {registryDir});
  fs.writeFileSync(host.exePath, 'new-exe');
  assert.throws(resolve, {code:'REVIEWED_HOST_BUILD_MISMATCH'});
  fs.writeFileSync(host.exePath, 'first-exe');
  fs.writeFileSync(host.asarPath, packageAsar('0.17.4', 'b'));
  assert.throws(resolve, {code:'REVIEWED_HOST_BUILD_MISMATCH'});
  fs.writeFileSync(host.asarPath, packageAsar('0.18.0', 'c'));
  assert.throws(resolve, {code:'REVIEWED_HOST_UNKNOWN'});
});

test('S4 captures a deterministic draft from an isolated installation snapshot', t => {
  const cmd = path.join(repo, 'deploy', 'review-paseo-version.mjs');
  const help = spawnSync(process.execPath, [cmd, '--help'], {encoding:'utf8', windowsHide:true});
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--install/);
  assert.match(help.stdout, /--out/);

  const root = ownRoot(t), snapshot = path.join(root, 'paseo-snapshot');
  const profile = path.join(root, 'profile'), roaming = path.join(profile, 'Roaming');
  const local = path.join(profile, 'Local'), temp = path.join(profile, 'Temp');
  for (const dir of [profile, roaming, local, temp]) fs.mkdirSync(dir, {recursive:true});
  const systemRoot = process.env.SystemRoot;
  const env = {SystemRoot:systemRoot, WINDIR:systemRoot, ComSpec:path.join(systemRoot, 'System32', 'cmd.exe'),
    PATH:[path.join(systemRoot, 'System32'), path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0')].join(path.delimiter),
    PATHEXT:'.COM;.EXE;.BAT;.CMD', USERPROFILE:profile, HOME:profile, APPDATA:roaming, LOCALAPPDATA:local, TEMP:temp, TMP:temp};
  const relativeFiles = ['Paseo.exe', path.join('resources', 'app.asar'), path.join('resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js')];
  const hashes = dir => relativeFiles.map(file => hashFileSync(path.join(dir, file)));
  const original = hashes(realInstall);
  fs.cpSync(realInstall, snapshot, {recursive:true, errorOnExist:true, force:false});
  assert.deepEqual(hashes(snapshot), original);
  assert.deepEqual(hashes(realInstall), original);
  const out1 = path.join(root, 'draft-1.json'), out2 = path.join(root, 'draft-2.json');
  const regDir = path.join(repo, 'deploy', 'reviewed-paseo');
  const beforeReg = fs.readdirSync(regDir).sort().map(n => [n, sha(fs.readFileSync(path.join(regDir, n)))]);
  const run = args => spawnSync(process.execPath, [cmd, ...args], {encoding:'utf8', windowsHide:true, env});
  const r1 = run(['--install', snapshot, '--out', out1]);
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = run(['--install', snapshot, '--out', out2]);
  assert.equal(r2.status, 0, r2.stderr);
  const b1 = fs.readFileSync(out1), b2 = fs.readFileSync(out2);
  assert.equal(b1.equals(b2), true);
  const draft = JSON.parse(b1.toString('utf8'));
  assert.equal(draft.installIdentity.paseoExe.sha256, original[0]);
  assert.equal(draft.installIdentity.appAsar.sha256, original[1]);
  assert.equal(draft.cli.admissionPin.files[2].sha256, original[2]);
  assert.equal(inside(snapshot, draft.cli.program), true);
  assert.deepEqual(hashes(snapshot), original);
  assert.deepEqual(hashes(realInstall), original);
  assert.deepEqual(fs.readdirSync(regDir).sort().map(n => [n, sha(fs.readFileSync(path.join(regDir, n)))]), beforeReg);
  const forbidden = run(['--install', snapshot, '--out', path.join(regDir, '0.17.4.json')]);
  assert.notEqual(forbidden.status, 0);
  assert.match(forbidden.stderr, /REVIEW_OUTPUT_IN_REGISTRY_FORBIDDEN/);
  const defRun = run(['--install', snapshot]);
  assert.equal(defRun.status, 0, defRun.stderr);
  const summary = JSON.parse(defRun.stdout.trim());
  try {
    assert.equal(inside(regDir, summary.out), false);
    assert.equal(inside(temp, summary.out), true);
    assert.equal(fs.readFileSync(summary.out).equals(b1), true);
  } finally {
    if (fs.existsSync(summary.out)) fs.unlinkSync(summary.out);
  }
  const missingInstall = run(['--install', path.join(root, 'absent-paseo'), '--out', path.join(root, 'bad.json')]);
  assert.notEqual(missingInstall.status, 0);
});

test('S8 rejects unknown version, same-version tampered digest, corrupt/incomplete registry and rehearsal escape', t => {
  const root = ownRoot(t);
  const entry0174 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));

  const unknownHost = path.join(root, 'paseo-01799');
  makeFakeHost(unknownHost, 'unreviewed-exe', 'unreviewed-asar');
  assert.throws(() => resolveReviewedHost({paseoInstallRoot: unknownHost, rehearsalRoot: root}), {code: 'REVIEWED_HOST_UNKNOWN'});

  const validHost = path.join(root, 'paseo-valid');
  const host = makeFakeHost(validHost, 'same-ver-exe-a', 'same-ver-asar-a');
  const regDir = path.join(root, 'reg-same-ver');
  const validEntry = buildEntryForHost('0.17.4', validHost, host, entry0174);
  writeJson(path.join(regDir, '0.17.4.json'), validEntry);

  const tamperedExeHost = path.join(root, 'paseo-tampered-exe');
  makeFakeHost(tamperedExeHost, 'same-ver-exe-b', 'same-ver-asar-a');
  assert.throws(
    () => resolveReviewedHost({paseoInstallRoot: tamperedExeHost, rehearsalRoot: root}, {registryDir: regDir}),
    {code: 'REVIEWED_HOST_UNKNOWN'}
  );

  const tamperedAsarHost = path.join(root, 'paseo-tampered-asar');
  makeFakeHost(tamperedAsarHost, 'same-ver-exe-a', 'same-ver-asar-b');
  assert.throws(
    () => resolveReviewedHost({paseoInstallRoot: tamperedAsarHost, rehearsalRoot: root}, {registryDir: regDir}),
    {code: 'REVIEWED_HOST_UNKNOWN'}
  );

  const corruptReg = path.join(root, 'reg-corrupt');
  fs.mkdirSync(corruptReg, {recursive: true});
  fs.writeFileSync(path.join(corruptReg, '0.17.4.json'), '{not-json');
  assert.throws(() => listReviewedVersions({registryDir: corruptReg}), {code: 'REVIEWED_HOST_REGISTRY_INVALID'});
  assert.throws(() => resolveReviewedHost({paseoInstallRoot: validHost, rehearsalRoot: root}, {registryDir: corruptReg}), {
    code: 'REVIEWED_HOST_REGISTRY_INVALID'
  });

  const mutations = [
    e => { delete e.version; },
    e => { delete e.installIdentity.appAsar.sha256; },
    e => { delete e.vendorSource.sourceAgentSha256; },
    e => { delete e.cli.admissionPin; },
    e => { e.reviewedBy = 'manual-edit'; },
    e => { e.version = '0.17.5'; }
  ];
  for (const [i, mutate] of mutations.entries()) {
    const badReg = path.join(root, 'reg-missing-' + i);
    const copy = structuredClone(validEntry);
    mutate(copy);
    writeJson(path.join(badReg, '0.17.4.json'), copy);
    assert.throws(() => listReviewedVersions({registryDir: badReg}), {code: 'REVIEWED_HOST_REGISTRY_INVALID'});
  }

  const replicaHost = path.join(root, 'paseo-replica');
  makeFakeHost(replicaHost, 'same-ver-exe-a', 'same-ver-asar-a');
  assert.throws(
    () => resolveReviewedHost({paseoInstallRoot: replicaHost, rehearsalRoot: path.join(root, 'other-root')}, {registryDir: regDir}),
    {code: 'CLI_PIN_RELOCATION_REQUIRES_REHEARSAL'}
  );
  assert.throws(
    () => resolveReviewedHost({paseoInstallRoot: replicaHost, rehearsalRoot: replicaHost}, {registryDir: regDir}),
    {code: 'CLI_PIN_RELOCATION_REQUIRES_REHEARSAL'}
  );
  assert.throws(
    () => resolveReviewedHost({paseoInstallRoot: replicaHost}, {registryDir: regDir}),
    {code: 'CLI_PIN_RELOCATION_REQUIRES_REHEARSAL'}
  );
});

test('R2 rejects rehearsal escape via dotdot and mixed-case drive before reading outside directory', t => {
  const root = ownRoot(t);
  const entry0174 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const origHost = path.join(root, 'orig-host');
  const rehearsalDir = path.join(root, 'rehearsal');
  const outsideHost = path.join(root, 'outside-host');
  const siblingHost = path.join(root, 'rehearsal-sibling');
  const insideHost = path.join(rehearsalDir, 'inside-host');

  const origInfo = makeFakeHost(origHost, 'r2-exe-bytes', 'r2-asar-bytes');
  makeFakeHost(outsideHost, 'r2-exe-bytes', 'r2-asar-bytes');
  makeFakeHost(siblingHost, 'r2-exe-bytes', 'r2-asar-bytes');
  makeFakeHost(insideHost, 'r2-exe-bytes', 'r2-asar-bytes');

  const regDir = path.join(root, 'reg-r2');
  writeJson(path.join(regDir, '0.17.4.json'), buildEntryForHost('0.17.4', origHost, origInfo, entry0174));

  const flipDrive = p => /^[A-Z]:/.test(p) ? p[0].toLowerCase() + p.slice(1) : p[0].toUpperCase() + p.slice(1);
  const watched = [canonicalPath(outsideHost), canonicalPath(siblingHost)];
  const recordIfOutside = p => {
    if (typeof p !== 'string' && !Buffer.isBuffer(p)) return;
    const text = Buffer.isBuffer(p) ? p.toString('utf8') : p;
    if (!path.isAbsolute(text)) return;
    const c = canonicalPath(text);
    if (watched.some(w => c === w || c.startsWith(w + '\\'))) touches.push(c);
  };
  let touches = [];
  const spyOutside = fn => {
    touches = [];
    const orig = {
      lstatSync: fs.lstatSync,
      statSync: fs.statSync,
      openSync: fs.openSync,
      readFileSync: fs.readFileSync,
      readdirSync: fs.readdirSync
    };
    fs.lstatSync = (p, ...rest) => { recordIfOutside(p); return orig.lstatSync.call(fs, p, ...rest); };
    fs.statSync = (p, ...rest) => { recordIfOutside(p); return orig.statSync.call(fs, p, ...rest); };
    fs.openSync = (p, ...rest) => { recordIfOutside(p); return orig.openSync.call(fs, p, ...rest); };
    fs.readFileSync = (p, ...rest) => { recordIfOutside(p); return orig.readFileSync.call(fs, p, ...rest); };
    fs.readdirSync = (p, ...rest) => { recordIfOutside(p); return orig.readdirSync.call(fs, p, ...rest); };
    try {
      return fn();
    } finally {
      Object.assign(fs, orig);
    }
  };

  const escapeInputs = [
    rehearsalDir + '\\..\\outside-host',
    flipDrive(outsideHost),
    flipDrive(rehearsalDir) + '\\..\\outside-host',
    flipDrive(rehearsalDir),
    siblingHost
  ];
  for (const paseoInstallRoot of escapeInputs) {
    assert.throws(
      () => spyOutside(() => resolveReviewedHost({paseoInstallRoot, rehearsalRoot: rehearsalDir}, {registryDir: regDir})),
      {code: 'CLI_PIN_RELOCATION_REQUIRES_REHEARSAL'}
    );
    assert.deepEqual(touches, [], 'unexpected fs reads outside rehearsalRoot for ' + paseoInstallRoot);
  }

  const positive = resolveReviewedHost({paseoInstallRoot: flipDrive(insideHost), rehearsalRoot: rehearsalDir}, {registryDir: regDir});
  assert.equal(positive.version, '0.17.4');
  assert.equal(canonicalPath(positive.entry.cli.program), canonicalPath(path.join(insideHost, 'Paseo.exe')));
});

test('R3 rejects output path through junction to registry copy without creating directories or corrupting registry', t => {
  const root = ownRoot(t);
  const scratchDeploy = path.join(root, 'deploy');
  const scratchSource = path.join(root, 'stage', 'terminal-chat');
  const scratchRegDir = path.join(scratchDeploy, 'reviewed-paseo');
  fs.mkdirSync(scratchRegDir, {recursive: true});
  for (const ent of fs.readdirSync(path.join(repo, 'deploy'), {withFileTypes: true})) {
    if (!ent.isFile()) continue;
    if (ent.name.endsWith('.mjs') && !ent.name.endsWith('.test.mjs') || ent.name === 'candidate-manifest.json') {
      fs.copyFileSync(path.join(repo, 'deploy', ent.name), path.join(scratchDeploy, ent.name));
    }
  }
  for (const ent of fs.readdirSync(path.join(repo, 'deploy', 'reviewed-paseo'), {withFileTypes: true})) {
    if (ent.isFile()) {
      fs.copyFileSync(path.join(repo, 'deploy', 'reviewed-paseo', ent.name), path.join(scratchRegDir, ent.name));
    }
  }
  fs.cpSync(path.join(repo, 'stage', 'terminal-chat'), scratchSource, {recursive: true});

  const snapshotTree = dir => {
    const out = [];
    const walk = cur => {
      for (const ent of fs.readdirSync(cur, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(cur, ent.name);
        const rel = path.relative(dir, full).split(path.sep).join('/');
        if (ent.isDirectory()) {
          out.push([rel, 'dir']);
          walk(full);
        } else {
          out.push([rel, sha(fs.readFileSync(full))]);
        }
      }
    };
    walk(dir);
    return out;
  };

  const beforeReg = snapshotTree(scratchRegDir);
  assert.ok(beforeReg.some(([rel]) => rel === '0.16.2.json'));
  assert.ok(beforeReg.some(([rel]) => rel === '0.17.4.json'));

  const regJunction = path.join(root, 'reg-junction');
  const otherDir = path.join(root, 'other-dir');
  const otherJunction = path.join(root, 'other-junction');
  fs.mkdirSync(otherDir, {recursive: true});
  fs.symlinkSync(scratchRegDir, regJunction, 'junction');
  fs.symlinkSync(otherDir, otherJunction, 'junction');

  const scratchCli = path.join(scratchDeploy, 'review-paseo-version.mjs');
  try {
    const viaRegJunction = spawnSync(
      process.execPath,
      [scratchCli, '--install', path.join(root, 'absent-host'), '--out', path.join(regJunction, 'injected-sub', '0.17.4.json'), '--source', scratchSource],
      {encoding: 'utf8', windowsHide: true}
    );
    assert.notEqual(viaRegJunction.status, 0);
    assert.deepEqual(snapshotTree(scratchRegDir), beforeReg);
    assert.deepEqual(listReviewedVersions({registryDir: scratchRegDir}), ['0.16.2', '0.17.4']);
    assert.match(viaRegJunction.stderr, /REVIEW_OUTPUT_IN_REGISTRY_FORBIDDEN/);

    const viaOtherJunction = spawnSync(
      process.execPath,
      [scratchCli, '--install', path.join(root, 'absent-host'), '--out', path.join(otherJunction, 'nested-sub', '0.17.4.json'), '--source', scratchSource],
      {encoding: 'utf8', windowsHide: true}
    );
    assert.notEqual(viaOtherJunction.status, 0);
    assert.match(viaOtherJunction.stderr, /LINK_FORBIDDEN/);
    assert.deepEqual(fs.readdirSync(otherDir), []);
  } finally {
    for (const j of [regJunction, otherJunction]) {
      if (fs.lstatSync(j, {throwIfNoEntry: false})) {
        try { fs.unlinkSync(j); } catch { fs.rmdirSync(j); }
      }
    }
  }
});
