import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';
import * as engine from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {activationStepFactory} from '../../deploy/plugin-migration-activation-steps.mjs';
import {LOCATOR_RELATIVE, pluginProvider} from '../../deploy/plugin-migration-activation-contract.mjs';
import {migrationPreflight, migrationPreview, migrationReviewHash} from '../../deploy/plugin-migration.mjs';
import {listReviewedVersions, resolveReviewedHost} from '../../deploy/reviewed-paseo.mjs';
import {options, ownRoot, repo} from '../../deploy/test-support.mjs';
import {gitInstallPath, withPluginsEnabled, withoutOwnedGlobalHooks} from './plugin-p1-mg3c-world.mjs';

const blob = b => createHash('sha1').update(Buffer.from('blob ' + b.length + '\0')).update(b).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
};

function makeFakeHost(dir, exeContent, asarContent) {
  fs.mkdirSync(path.join(dir, 'resources'), {recursive: true});
  fs.writeFileSync(path.join(dir, 'Paseo.exe'), exeContent);
  fs.writeFileSync(path.join(dir, 'resources', 'app.asar'), asarContent);
}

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

function localFixture(t) {
  const root = ownRoot(t);
  const s = Object.fromEntries(['home', 'state', 'registry', 'install', 'backup', 'evidence', 'privateRoot'].map(k => [k, path.join(root, k)]));
  for (const key of ['home', 'state', 'registry', 'install', 'evidence']) fs.mkdirSync(s[key], {recursive: true});
  Object.assign(s, {source:path.join(repo, 'stage/terminal-chat'), oldRuntime:path.join(s.state, 'terminal-chat-runtime.json'), settings:path.join(s.home, 'settings.json'), config:path.join(s.home, 'config.json'), legacyManifest:path.join(s.state, 'backup-manifest.json'), reviewedCli:path.join(root, 'reviewed-cli.json'), nodePath:process.execPath, claudePath:process.execPath, claudeMinVersion:'2.1.323', rehearsalRoot:root, paseoInstallRoot:path.join(root, 'unreviewed')});
  fs.writeFileSync(path.join(s.install, 'bridge.mjs'), 'old code\r\n');
  writeJson(s.oldRuntime, {registry:s.registry, url:'ws://127.0.0.1:29660/ws', hookPort:28468, managedEnabled:true, hiddenTerminal:true, claudePath:process.execPath});
  const command = `"${process.execPath}" "${path.join(s.install, 'hook/register.mjs')}" --runtime "${s.oldRuntime}" --terminal-chat-owned-v1`;
  const provider = {extends:'acp', command:[process.execPath, path.join(s.install, 'bridge.mjs')], env:{TERMINAL_CHAT_RUNTIME:s.oldRuntime}};
  writeJson(s.settings, {hooks:Object.fromEntries(['SessionStart', 'UserPromptSubmit', 'SessionEnd'].map(event => [event, [{hooks:[{type:'command', command, timeout:1}]}]]))});
  writeJson(s.config, {daemon:{mcp:{injectIntoAgents:true}}, agents:{providers:{'terminal-claude':provider}}, plugins:{'better-paseo':{enabled:true}}});
  writeJson(s.legacyManifest, {v:1, status:'active', targets:[s.settings,s.config,s.oldRuntime], owned:{command,provider}});
  writeJson(path.join(s.registry, 'bindings.json'), {v:1, bindings:{}});
  writeJson(s.reviewedCli, readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json')).cli);
  return s;
}

function setupMigrationSpec(t) {
  const s = localFixture(t);
  const runtime = readJson(s.oldRuntime);
  fs.copyFileSync(s.oldRuntime, path.join(s.registry, 'terminal-chat-runtime.json'));
  withoutOwnedGlobalHooks(s);
  withPluginsEnabled(s);
  Object.assign(s, {
    operation: 'update-plugin',
    commit: 'a'.repeat(40),
    remote: 'https://example.org/plugin.git',
    pluginPath: 'stage/terminal-chat',
    rollbackArtifact: {path: path.join(s.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')},
    protectedPaths: [s.registry],
    stateRoot: s.state
  });
  const rowPath = gitInstallPath(s, 'u3a');
  fs.mkdirSync(rowPath, {recursive: true});
  fs.writeFileSync(s.rollbackArtifact.path, 'backup');
  const row = {
    id: 'terminal-claude-provider',
    path: rowPath,
    source: 'git',
    remote: s.remote,
    commit: 'b'.repeat(40),
    enabled: true,
    status: 'running',
    installation: {identity: {kind: 'git', remote: s.remote, pluginPath: s.pluginPath}, currentRevision: 'b'.repeat(40)}
  };
  const config = readJson(s.config);
  config.agents.providers = {other: {extends: 'acp'}, 'terminal-claude': pluginProvider(s, runtime, row.path)};
  writeJson(s.config, config);
  const deps = {
    pluginCli: {
      async list() { return [structuredClone(row)]; },
      async configGet(key) { return {source: 'configured', path: key, set: true, value: structuredClone(config.agents.providers)}; },
      async daemonStatus() { return {localDaemon: 'running', pid: 41000}; }
    },
    pluginRevision(list) {
      const item = list.find(x => x.id === 'terminal-claude-provider');
      return {found: !!item, enabled: item?.enabled ?? null, status: item?.status ?? null, kind: item?.installation?.identity?.kind ?? null, currentRevision: item?.installation?.currentRevision ?? null};
    },
    async classify() { return {version: 1, items: [], counts: {}, blocking: false}; }
  };
  return {s, deps, rowPath};
}

test('S6 HR gap blocks unreviewed 0.17.x host in migration preflight and preview with REVIEWED_HOST_UNKNOWN', async t => {
  const {s, deps} = setupMigrationSpec(t);
  const unreviewedHost = path.join(s.rehearsalRoot, 'unreviewed-017x');
  makeFakeHost(unreviewedHost, 'unreviewed-0.17.5-exe', 'unreviewed-0.17.5-asar');
  s.paseoInstallRoot = unreviewedHost;

  const pf = await migrationPreflight(s, deps);
  assert.equal(pf.ok, false);
  assert.ok(pf.blockers.some(b => b.code === 'REVIEWED_HOST_UNKNOWN'), JSON.stringify(pf.blockers));
  await assert.rejects(migrationPreview(s, deps), {code: 'REVIEWED_HOST_UNKNOWN'});
});

test('activation step passes through REVIEWED_HOST_UNKNOWN and REVIEWED_HOST_REGISTRY_INVALID instead of IO error', async t => {
  const {s, deps, rowPath} = setupMigrationSpec(t);
  fs.cpSync(s.source, rowPath, {recursive: true});
  const list = await deps.pluginCli.list();
  list[0].commit = s.commit;
  list[0].installation.currentRevision = s.commit;
  const alignedDeps = {
    ...deps,
    pluginCli: {...deps.pluginCli, async list() { return structuredClone(list); }}
  };
  const snapshot = engine.tree(rowPath);
  delete snapshot[LOCATOR_RELATIVE];
  const inputs = {source: migrationReviewHash(snapshot), cli: '0'.repeat(64)};
  const reviewHash = migrationReviewHash(inputs);
  writeJson(path.join(s.evidence, 'migration-preview.json'), {inputs, reviewHash});
  writeJson(path.join(s.evidence, 'migration-transaction.json'), {reviewHash, steps: []});

  const unreviewedHost = path.join(s.rehearsalRoot, 'unreviewed-activation-host');
  makeFakeHost(unreviewedHost, 'changed-host-exe', 'changed-host-asar');
  s.paseoInstallRoot = unreviewedHost;

  const step = activationStepFactory('publish-projections', {spec: s, deps: alignedDeps});
  const planRes = await step.plan();
  assert.deepEqual(planRes, {ok: false, code: 'REVIEWED_HOST_UNKNOWN'});

  const scratchRoot = ownRoot(t);
  const scratchDeploy = path.join(scratchRoot, 'deploy');
  fs.mkdirSync(path.join(scratchDeploy, 'reviewed-paseo'), {recursive: true});
  for (const ent of fs.readdirSync(path.join(repo, 'deploy'), {withFileTypes: true})) {
    if (!ent.isFile()) continue;
    if (ent.name.endsWith('.mjs') && !ent.name.endsWith('.test.mjs') || ent.name === 'candidate-manifest.json') {
      fs.copyFileSync(path.join(repo, 'deploy', ent.name), path.join(scratchDeploy, ent.name));
    }
  }
  fs.cpSync(path.join(repo, 'stage', 'terminal-chat'), path.join(scratchRoot, 'stage', 'terminal-chat'), {recursive: true});
  fs.writeFileSync(path.join(scratchDeploy, 'reviewed-paseo', '0.17.4.json'), '{broken');
  const {activationStepFactory: scratchStepFactory} = await import(
    pathToFileURL(path.join(scratchDeploy, 'plugin-migration-activation-steps.mjs')).href + '?u3a_inv=' + Date.now()
  );
  s.paseoInstallRoot = 'C:\\Program Files\\Paseo';
  const scratchStep = scratchStepFactory('publish-projections', {spec: s, deps: alignedDeps});
  assert.deepEqual(await scratchStep.plan(), {ok: false, code: 'REVIEWED_HOST_REGISTRY_INVALID'});

  const buildRoot = ownRoot(t);
  const buildDeploy = path.join(buildRoot, 'deploy');
  fs.cpSync(scratchDeploy, buildDeploy, {recursive:true});
  fs.cpSync(path.join(repo, 'stage', 'terminal-chat'), path.join(buildRoot, 'stage', 'terminal-chat'), {recursive:true});
  const resolverFile = path.join(buildDeploy, 'reviewed-paseo.mjs');
  const resolverText = fs.readFileSync(resolverFile, 'utf8');
  fs.writeFileSync(resolverFile, resolverText.replace(
    'export function resolveReviewedHost({paseoInstallRoot, rehearsalRoot} = {}, options = {}) {',
    "export function resolveReviewedHost({paseoInstallRoot, rehearsalRoot} = {}, options = {}) { fail('REVIEWED_HOST_BUILD_MISMATCH');"
  ));
  const {activationStepFactory: buildStepFactory} = await import(
    pathToFileURL(path.join(buildDeploy, 'plugin-migration-activation-steps.mjs')).href + '?build=' + Date.now()
  );
  const buildStep = buildStepFactory('publish-projections', {spec:s, deps:alignedDeps});
  assert.deepEqual(await buildStep.plan(), {ok:false, code:'REVIEWED_HOST_BUILD_MISMATCH'});
});

test('U3a contract: engine uses registry without PASEO_VERSION constant, keeps 0.16.2/0.17.4 entries and enforces S3/S5/S8', async t => {
  const engineSource = fs.readFileSync(path.join(repo, 'deploy', 'engine.mjs'), 'utf8');
  assert.equal(/const\s+PASEO_VERSION\b/.test(engineSource), false);
  assert.match(engineSource, /from\s+'\.\/reviewed-paseo\.mjs'/);

  const versions = listReviewedVersions();
  assert.ok(versions.includes('0.16.2'));
  assert.ok(versions.includes('0.17.4'));

  const root = ownRoot(t);
  const entry0162 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.16.2.json'));
  const entry0174 = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  assert.equal(entry0162.installIdentity.paseoExe.fileVersion, null);
  assert.equal(entry0162.reviewedBy, 'deploy/review-paseo-version.mjs');
  assert.equal(Object.hasOwn(entry0162, 'reviewedAt'), false);
  assert.equal(Object.hasOwn(entry0174, 'reviewedAt'), false);

  const synthHostDir = path.join(root, 'paseo-copy');
  makeFakeHost(synthHostDir, 'synthetic-exe-1', 'synthetic-asar-1');
  const regDir = path.join(root, 'reg');
  const synthEntry = structuredClone(entry0174);
  synthEntry.installIdentity.paseoExe.sha256 = sha(Buffer.from('synthetic-exe-1'));
  synthEntry.installIdentity.appAsar.sha256 = sha(Buffer.from('synthetic-asar-1'));
  synthEntry.cli.admissionPin.files[0].sha256 = synthEntry.installIdentity.paseoExe.sha256;
  synthEntry.cli.admissionPin.files[1].sha256 = synthEntry.installIdentity.appAsar.sha256;
  writeJson(path.join(regDir, '0.17.4.json'), synthEntry);

  assert.equal(
    resolveReviewedHost(
      {paseoInstallRoot: synthHostDir, rehearsalRoot: root},
      {registryDir: regDir, readIdentity: () => ({paseoExe: {fileVersion: '0.9.9-different', sha256: synthEntry.installIdentity.paseoExe.sha256}, appAsar: {sha256: synthEntry.installIdentity.appAsar.sha256}})}
    ).version,
    '0.17.4'
  );
  assert.throws(
    () => resolveReviewedHost(
      {paseoInstallRoot: synthHostDir, rehearsalRoot: root},
      {registryDir: regDir, readIdentity: () => ({productVersion:'0.17.4', paseoExe: {fileVersion: '0.17.4', sha256: 'f'.repeat(64)}, appAsar: {sha256: synthEntry.installIdentity.appAsar.sha256}})}
    ),
    {code: 'REVIEWED_HOST_BUILD_MISMATCH'}
  );
  assert.throws(
    () => resolveReviewedHost({paseoInstallRoot: synthHostDir}, {registryDir: regDir}),
    {code: 'CLI_PIN_RELOCATION_REQUIRES_REHEARSAL'}
  );

  const brokenReg = path.join(root, 'broken-reg');
  fs.mkdirSync(brokenReg, {recursive: true});
  fs.writeFileSync(path.join(brokenReg, '0.17.4.json'), '{broken');
  assert.throws(() => listReviewedVersions({registryDir: brokenReg}), {code: 'REVIEWED_HOST_REGISTRY_INVALID'});

  const v0173 = {
    schema: 1,
    paseoVersion: '0.17.3',
    pureRules: {sourceAgentSha256: 'a'.repeat(64), modelManifestSha256: 'b'.repeat(64), entries: []}
  };
  const m173 = makeScratchEngine(t, v0173, {'0.16.2.json': entry0162, '0.17.4.json': entry0174});
  const eng173 = await import(pathToFileURL(path.join(m173.deployDir, 'engine.mjs')).href + '?u3a173=' + Date.now());
  const spec = {};
  assert.throws(
    () => eng173.sourceCheck({...spec, source: m173.sourceDir}, options),
    {code: 'VENDOR_VERSION'}
  );

  const vBadSource = {
    schema: 1,
    paseoVersion: '0.17.4',
    pureRules: {sourceAgentSha256: '0'.repeat(64), modelManifestSha256: entry0174.vendorSource.modelManifestSha256, entries: []}
  };
  const mBadSource = makeScratchEngine(t, vBadSource, {'0.16.2.json': entry0162, '0.17.4.json': entry0174});
  const engBad = await import(pathToFileURL(path.join(mBadSource.deployDir, 'engine.mjs')).href + '?u3abad=' + Date.now());
  assert.throws(
    () => engBad.sourceCheck({...spec, source: mBadSource.sourceDir}, options),
    {code: 'VENDOR_SOURCE_MISMATCH'}
  );
});
