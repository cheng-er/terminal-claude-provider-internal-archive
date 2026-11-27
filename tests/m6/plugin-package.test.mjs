import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {stagePlugin} from '../../stage/terminal-chat/tools/stage-plugin.mjs';

const work = path.resolve(import.meta.dirname, '../..');
const stage = path.join(work, 'stage/terminal-chat');
const sdk = path.join(stage, 'sdk');
const lockFile = path.join(stage, 'package-lock.json');
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const temp = label => fs.mkdtempSync(path.join(os.tmpdir(), `m6-t1-${label}-`));

let plugin;
let staging;
test.before(() => {
  staging = temp('plugin');
  plugin = stagePlugin(stage, path.join(staging, 'artifact'));
});
test.after(() => fs.rmSync(staging, {recursive: true, force: true}));

test('manifest lives at the plugin root with the reviewed host version range and provider identity', () => {
  const manifest = readJson(path.join(plugin, 'paseo-plugin.json'));
  assert.equal(fs.existsSync(path.join(stage, 'provider/paseo-plugin.json')), false);
  assert.equal(manifest.id, 'terminal-claude-provider');
  assert.equal(manifest.name, '终端 Claude');
  assert.deepEqual(manifest.requirements, {paseo: '>=0.16.2'});
  assert.equal(fs.existsSync(path.join(plugin, 'provider/paseo-plugin.json')), false);
  assert.ok(fs.statSync(path.join(plugin, 'index.server.ts')).isFile());
  assert.ok(fs.statSync(path.join(plugin, 'provider/icon.svg')).isFile());
  const entry = fs.readFileSync(path.join(plugin, 'index.server.ts'), 'utf8');
  assert.match(entry, /export default function contribute\(server\)/);
  assert.match(entry, /icon: 'provider\/icon\.svg'/);
  assert.match(entry, /from '\.\/server\/lifecycle\.mjs'/);
  for (const moved of ['server/lifecycle.mjs', 'server/prompt-binding.mjs', 'server/transport.mjs']) {
    assert.ok(fs.statSync(path.join(plugin, moved)).isFile(), moved);
  }
  assert.equal(fs.existsSync(path.join(plugin, 'provider/server')), false);
});

test('补1 已登记的操作员工具不随安装包交付，也不在候选运行时闭包中',async()=>{
  const {inventory}=await import('../../deploy/plugin-p1/scan.mjs');
  const {pluginGraph}=await import('../../deploy/plugin-p1/plugin-graph.mjs');
  const {reached}=pluginGraph(work,inventory(work),{runtimeOnly:true});
  const candidate=readJson(path.join(work,'deploy/candidate-manifest.json')).files;
  const entries=readJson(path.join(work,'deploy/plugin-p1/cli-tools.json'));
  const installed=fs.readdirSync(plugin,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
    .map(e=>path.join(e.parentPath,e.name));
  for(const {file} of entries){
    const source=fs.readFileSync(path.join(work,file));
    const blob=createHash('sha1').update('blob '+source.length+'\0').update(source).digest('hex');
    const relative=path.relative(stage,path.join(work,file));
    assert.equal(fs.existsSync(path.join(plugin,relative)),false,file);
    assert.equal(reached.has(file),false,file);
    assert.ok(!installed.some(f=>fs.statSync(f).size===source.length && source.equals(fs.readFileSync(f))),file);
    for(const [name,id] of Object.entries(candidate)){
      if(id===blob)assert.ok(!reached.has('stage/terminal-chat/'+name),name);
    }
  }
});

test('package.json declares only the exact external SDK and no host-provided modules', () => {
  const pkg = readJson(path.join(stage, 'package.json'));
  assert.deepEqual(pkg.dependencies, {'@getpaseo/client': '0.17.4'});
  for (const forbidden of ['@getpaseo/plugin', 'zod', 'react']) assert.equal(Object.hasOwn(pkg.dependencies, forbidden), false, forbidden);
  assert.equal(pkg.scripts?.postinstall, undefined);
  assert.equal(pkg.scripts?.preinstall, undefined);
});

test('checker-only dependencies and documents are absent from both release inventories', () => {
  const candidate=Object.keys(readJson(path.join(work,'deploy/candidate-manifest.json')).files);
  const shipped=fs.readdirSync(plugin,{recursive:true}).map(name=>name.split(path.sep).join('/'));
  for(const inventory of [candidate,shipped]){
    assert.ok(inventory.includes('paseo-plugin.json'));
    assert.deepEqual(inventory.filter(name=>/(?:^|\/)node_modules\/(?:react-native|@types\/react|@getpaseo\/plugin)(?:\/|$)/.test(name) ||
      name.endsWith('/@getpaseo/client/dist/daemon-client.d.ts')),[]);
    assert.deepEqual(inventory.filter(name=>/(?:^|\/)(?:typescript|check-plugin-p1(?:-history)?\.mjs|plugin-p1)(?:\/|$)/.test(name)),[]);
  }
  assert.equal(readJson(path.join(plugin,'package.json')).devDependencies?.typescript,undefined);
  assert.equal(readJson(path.join(plugin,'package-lock.json')).packages['node_modules/typescript'],undefined);
});

test('package-lock pins every package to https with sha512 integrity', () => {
  const lock = readJson(lockFile);
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].dependencies, {'@getpaseo/client': '0.17.4'});
  const names = Object.keys(lock.packages).filter(name => name !== '');
  assert.ok(names.length > 1);
  for (const name of names) {
    const item = lock.packages[name];
    const url = new URL(item.resolved);
    assert.equal(url.protocol, 'https:', name);
    assert.ok(['registry.npmjs.org', 'registry.npmmirror.com'].includes(url.hostname), `${name} ${item.resolved}`);
    assert.match(item.integrity ?? '', /^sha512-[A-Za-z0-9+/=]+$/, name);
    assert.match(item.version ?? '', /^\d+\.\d+\.\d+/, name);
  }
  assert.equal(lock.packages['node_modules/@getpaseo/client'].version, '0.17.4');
});

test('committed SDK artifact matches the lock and carries source/integrity evidence', () => {
  const result = spawnSync(process.execPath, [path.join(stage, 'tools/build-sdk.mjs'), '--check'], {cwd: stage, env: {...process.env, NODE_OPTIONS: ''}, encoding: 'utf8', windowsHide: true, timeout: 120000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const checked = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
  assert.equal(checked.check, 'ok');
  const manifest = readJson(path.join(sdk, 'manifest.json'));
  assert.equal(manifest.kind, 'terminal-claude-sdk-artifact');
  assert.equal(manifest.clientVersion, '0.17.4');
  assert.equal(manifest.lockfile.sha256, sha256(lockFile));
  assert.equal(manifest.source.registry, 'https://registry.npmjs.org');
  const lock = readJson(lockFile);
  for (const pkg of manifest.packages) {
    const locked = lock.packages[`node_modules/${pkg.name}`];
    assert.ok(locked, pkg.name);
    assert.equal(pkg.version, locked.version);
    assert.equal(pkg.integrity, locked.integrity);
    assert.equal(pkg.resolved, locked.resolved);
  }
  for (const entry of manifest.entries) {
    assert.ok(fs.existsSync(path.join(sdk, entry)), entry);
    assert.ok(manifest.files[entry], entry);
  }
  assert.ok(Object.keys(manifest.files).length > 0);
  assert.equal(Object.keys(manifest.files).length, manifest.fileCount);
});

test('vendor keeps only reviewed pure rules and names the locked SDK artifact', () => {
  const vendor = path.join(plugin, 'vendor');
  assert.equal(fs.existsSync(path.join(vendor, 'node_modules')), false);
  const version = readJson(path.join(vendor, 'VERSION.json'));
  assert.equal(version.paseoVersion, '0.17.4');
  assert.equal(version.sdkArtifact, 'sdk/manifest.json');
  assert.equal(version.packages, undefined);
  assert.equal(version.entries, undefined);
  assert.equal(version.excludedOptionalPeers, undefined);
  const files = Object.keys(version.files).sort();
  assert.deepEqual(files, ['LICENSE', 'NOTICE', 'claude-model-manifest.mjs', 'claude-thinking-rules.mjs', 'claude-usage-rules.mjs', 'provider-notices.mjs', 'task-state.mjs'].sort());
  for (const [name, digest] of Object.entries(version.files)) assert.equal(sha256(path.join(vendor, name)), digest, name);
  for (const entry of version.pureRules.entries) assert.ok(fs.existsSync(path.join(vendor, entry)), entry);
  const sync = fs.readFileSync(path.join(plugin, 'vendor-sync.mjs'), 'utf8');
  assert.doesNotMatch(sync, /@getpaseo\/client\/dist\/daemon-client/);
  assert.match(sync, /tools\/build-sdk\.mjs/);
});

test('missing or modified artifact modules are rejected with a diagnostic', async () => {
  const {verifySdkArtifact, compareVersions, resetSdkArtifactCache} = await import(pathToFileURL(path.join(plugin, 'sdk-artifact.mjs')).href);
  const copy = temp('artifact');
  fs.cpSync(sdk, path.join(copy, 'sdk'), {recursive: true});
  try {
    resetSdkArtifactCache();
    const ok = verifySdkArtifact({root: path.join(copy, 'sdk'), fresh: true});
    assert.equal(ok.clientVersion, '0.17.4');
    const victim = path.join(copy, 'sdk', 'node_modules/@getpaseo/protocol/dist/agent-title-limits.js');
    fs.rmSync(victim);
    assert.throws(() => verifySdkArtifact({root: path.join(copy, 'sdk'), fresh: true}), error => error.code === 'SDK_ARTIFACT_INVALID' && /missing/.test(error.message));
    const events = [];
    const notices = [];
    const client = {getLastServerInfoMessage: () => ({version: '0.16.2'})};
    resetSdkArtifactCache();
    assert.equal(await compareVersions(client, (event, details) => events.push([event, details]), notice => notices.push(notice), {root: path.join(copy, 'sdk')}), false);
    assert.equal(events.at(-1)[0], 'sdk-artifact-rejected');
    assert.equal(notices.length, 1);
    fs.cpSync(path.join(sdk, 'node_modules'), path.join(copy, 'sdk', 'node_modules'), {recursive: true, force: true});
    fs.writeFileSync(victim, '// tampered\n');
    assert.throws(() => verifySdkArtifact({root: path.join(copy, 'sdk'), fresh: true}), /modified/);
  } finally {
    fs.rmSync(copy, {recursive: true, force: true});
  }
});

test('sdk.mjs loads the locked artifact and fails loudly when an entry is absent', async () => {
  const {artifactRoot, loadSdkFrom} = await import(pathToFileURL(path.join(plugin, 'sdk.mjs')).href);
  assert.equal(path.resolve(artifactRoot), path.join(plugin, 'sdk'));
  const loaded = await loadSdkFrom(sdk);
  assert.equal(typeof loaded.DaemonClient, 'function');
  assert.equal(typeof loaded.createPaseoApi, 'function');
  const copy = temp('sdk-load');
  fs.cpSync(sdk, path.join(copy, 'sdk'), {recursive: true});
  try {
    fs.rmSync(path.join(copy, 'sdk', 'node_modules/@getpaseo/client/dist/daemon-client.js'));
    await assert.rejects(loadSdkFrom(path.join(copy, 'sdk')), /missing|缺失/);
  } finally {
    fs.rmSync(copy, {recursive: true, force: true});
  }
});

test('the committed SDK manifest is anchored to the reviewed commit', async () => {
  const {ARTIFACT_MANIFEST_ANCHOR, manifestDigest, manifestFile} = await import(pathToFileURL(path.join(plugin, 'sdk-artifact.mjs')).href);
  assert.match(ARTIFACT_MANIFEST_ANCHOR, /^[a-f0-9]{64}$/);
  assert.equal(manifestDigest(readJson(manifestFile)), ARTIFACT_MANIFEST_ANCHOR);
});

test('a tampered manifest cannot vouch for itself and is rejected before any SDK module executes', async () => {
  const {verifySdkArtifact, resetSdkArtifactCache} = await import(pathToFileURL(path.join(plugin, 'sdk-artifact.mjs')).href);
  const {loadSdkFrom} = await import(pathToFileURL(path.join(plugin, 'sdk.mjs')).href);
  const copy = temp('artifact-anchor');
  const root = path.join(copy, 'sdk');
  fs.cpSync(sdk, root, {recursive: true});
  const member = 'node_modules/@getpaseo/client/dist/daemon-client.js';
  fs.appendFileSync(path.join(root, member), '\nglobalThis.__T12_TAMPERED_SDK_EVALUATED__ = true;\n');
  const manifestPath = path.join(root, 'manifest.json');
  const manifest = readJson(manifestPath);
  delete manifest.files[member];
  manifest.fileCount = Object.keys(manifest.files).length;
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  try {
    resetSdkArtifactCache();
    assert.throws(() => verifySdkArtifact({root, fresh: true}), error => error.code === 'SDK_ARTIFACT_INVALID' && /锚点|摘要/.test(error.message));
    delete globalThis.__T12_TAMPERED_SDK_EVALUATED__;
    await assert.rejects(loadSdkFrom(root), /锚点|摘要/);
    assert.equal(globalThis.__T12_TAMPERED_SDK_EVALUATED__, undefined);
  } finally {
    delete globalThis.__T12_TAMPERED_SDK_EVALUATED__;
    fs.rmSync(copy, {recursive: true, force: true});
  }
});

test('the artifact file set must equal the manifest file set', async () => {
  const {verifySdkArtifact, resetSdkArtifactCache} = await import(pathToFileURL(path.join(plugin, 'sdk-artifact.mjs')).href);
  const copy = temp('artifact-set');
  const root = path.join(copy, 'sdk');
  fs.cpSync(sdk, root, {recursive: true});
  try {
    const unexpected = path.join(root, 'node_modules/@getpaseo/client/dist/injected-extra.js');
    fs.writeFileSync(unexpected, '// injected\n');
    resetSdkArtifactCache();
    assert.throws(() => verifySdkArtifact({root, fresh: true}), error => error.code === 'SDK_ARTIFACT_INVALID' && /清单外|unexpected/.test(error.message));
    fs.rmSync(unexpected);
    const member = 'node_modules/@getpaseo/client/dist/daemon-client.js';
    fs.rmSync(path.join(root, member));
    resetSdkArtifactCache();
    assert.throws(() => verifySdkArtifact({root, fresh: true}), error => error.code === 'SDK_ARTIFACT_INVALID' && /缺失|missing/.test(error.message));
  } finally {
    fs.rmSync(copy, {recursive: true, force: true});
  }
});

test('host check accepts qualified handshakes across versions and rejects a wrong identity or missing handshake', async () => {
  const {compareVersions, resetSdkArtifactCache, upgradeNotice} = await import(pathToFileURL(path.join(plugin, 'sdk-artifact.mjs')).href);
  resetSdkArtifactCache();
  const run = async (version, statusServerId = 'one') => {
    const events = [];
    const notices = [];
    const client = {
      getLastServerInfoMessage: () => version === undefined ? undefined : {version, serverId: 'one', permissions: ['daemon.read'], protocolVersion: 1},
      getDaemonStatus: async () => ({serverId: statusServerId}),
    };
    const accepted = await compareVersions(client, (event, details) => events.push([event, details]), notice => notices.push(notice));
    return {accepted, events, notices};
  };
  for (const version of ['0.16.2', '0.18.0']) {
    const match = await run(version);
    assert.equal(match.accepted, true);
    assert.equal(match.events.at(-1)[0], 'host-qualified');
  }
  const mismatch = await run('0.16.2', 'other');
  assert.equal(mismatch.accepted, false);
  assert.equal(mismatch.events.at(-1)[0], 'host-unqualified');
  assert.equal(mismatch.events.at(-1)[1].decision, 'WRONG_IDENTITY');
  assert.deepEqual(mismatch.notices, [upgradeNotice]);
  const unknown = await run(undefined);
  assert.equal(unknown.accepted, false);
  assert.equal(unknown.events.at(-1)[0], 'host-unqualified');
  assert.equal(unknown.events.at(-1)[1].decision, 'no_server_info');
});

test('bootstrap registration records the reviewed install path, revision and digests', async () => {
  const {recordBootstrap, bootstrapRelative} = await import(pathToFileURL(path.join(stage, 'bootstrap-record.mjs')).href);
  const root = temp('bootstrap');
  try {
    const home = path.join(root, 'home');
    const install = path.join(home, 'plugins', 'terminal-claude-provider');
    fs.mkdirSync(path.join(install, 'sdk'), {recursive: true});
    fs.writeFileSync(path.join(install, 'bridge.mjs'), '// reviewed bridge\n');
    fs.copyFileSync(path.join(sdk, 'manifest.json'), path.join(install, 'sdk', 'manifest.json'));
    const revision = 'A'.repeat(40);
    const listing = [{id: 'terminal-claude-provider', path: install, installation: {currentRevision: revision, identity: {kind: 'git', remote: 'file:///reviewed/plugin.git', pluginPath: 'stage/terminal-chat'}}}];
    const {file, record} = recordBootstrap({home, listing, bridgePath: path.join(install, 'bridge.mjs')});
    assert.equal(file, path.join(home, bootstrapRelative));
    assert.equal(record.schema, 1);
    assert.equal(record.home, home);
    assert.equal(record.installPath, install);
    assert.equal(record.revision, revision.toLowerCase());
    assert.equal(record.bridge.sha256, sha256(path.join(install, 'bridge.mjs')));
    assert.equal(record.artifact.sha256, sha256(path.join(install, 'sdk/manifest.json')));
    assert.equal(record.artifact.clientVersion, '0.17.4');
    assert.deepEqual(readJson(file), record);
    assert.equal(recordBootstrap({home, listing: [{...listing[0], installation: {currentRevision: 'b'.repeat(40)}}], bridgePath: path.join(install, 'bridge.mjs')}).record.revision, 'b'.repeat(40));
    assert.throws(() => recordBootstrap({home, listing: [], bridgePath: path.join(install, 'bridge.mjs')}), error => error.code === 'BOOTSTRAP_PLUGIN_NOT_FOUND');
    assert.throws(() => recordBootstrap({home, listing, bridgePath: 'bridge.mjs'}), error => error.code === 'BOOTSTRAP_BRIDGE_INVALID');
    assert.throws(() => recordBootstrap({home, listing, bridgePath: path.join(home, 'bridge.mjs')}), error => error.code === 'BOOTSTRAP_BRIDGE_INVALID');
    assert.throws(() => recordBootstrap({home, listing: [{...listing[0], installation: {currentRevision: 'not-a-sha'}}], bridgePath: path.join(install, 'bridge.mjs')}), error => error.code === 'BOOTSTRAP_REVISION_INVALID');
    assert.throws(() => recordBootstrap({home, listing: [listing[0], listing[0]], bridgePath: path.join(install, 'bridge.mjs')}), error => error.code === 'BOOTSTRAP_PLUGIN_AMBIGUOUS');
  } finally {
    fs.rmSync(root, {recursive: true, force: true});
  }
});
