import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {tree, sourceCheck, cliCheck} from '../../deploy/engine.mjs';
import {migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {
  FORWARD_STEPS, forwardTransactionFile, rollbackJournalFile, rollbackPreviewFile
} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {runMigrationPhase} from '../../deploy/plugin-migration-wiring.mjs';
import {sha} from '../../deploy/platform.mjs';
import {ownRoot, repo} from '../../deploy/test-support.mjs';

function host(version, exe, asar, fileVersion = version) {
  return {version, entry:{installIdentity:{paseoExe:{fileVersion, sha256:exe}, appAsar:{sha256:asar}}}};
}

const hostA = host('0.17.3', sha('exe-a'), sha('asar-a'));
const hostB = host('0.17.4', sha('exe-b'), sha('asar-b'));
const identity = {
  version:hostA.version,
  paseoExeSha256:hostA.entry.installIdentity.paseoExe.sha256,
  appAsarSha256:hostA.entry.installIdentity.appAsar.sha256
};
const unknown = 'REVIEWED_HOST_UNKNOWN';
const invalid = 'REVIEWED_HOST_REGISTRY_INVALID';
const changed = 'REVIEWED_HOST_CHANGED';
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value)); };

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



function setup(t) {
  const fixtureSpec = localFixture(t);
  const root = fixtureSpec.rehearsalRoot;
  const spec = validateMigrationSpec({
    ...fixtureSpec, operation:'update-plugin', stateRoot:fixtureSpec.state,
    evidence:path.join(root, 'migration'), paseoInstallRoot:path.join(root, 'Paseo'),
    protectedPaths:[fixtureSpec.registry], commit:'a'.repeat(40),
    remote:'https://example.org/plugin.git', pluginPath:'stage/terminal-chat',
    rollbackArtifact:{path:path.join(root, 'rollback.bin'), sha256:sha('backup')}
  });
  fs.mkdirSync(spec.evidence);
  fs.writeFileSync(spec.rollbackArtifact.path, 'backup');
  const state = {host:hostA, code:null, stop:false, lookups:0, probes:0, effects:0};
  const hostRoot = spec.paseoInstallRoot;
  const runner = path.join(hostRoot, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  fs.mkdirSync(path.dirname(runner), {recursive:true});
  fs.writeFileSync(path.join(hostRoot, 'Paseo.exe'), 'exe-a');
  fs.writeFileSync(path.join(hostRoot, 'resources', 'app.asar'), 'asar-a');
  fs.writeFileSync(runner, 'runner');
  const base = readJson(path.join(repo, 'deploy', 'reviewed-paseo', '0.17.4.json'));
  const oldRoot = path.dirname(base.cli.program), oldUrl = pathToFileURL(oldRoot).href, newUrl = pathToFileURL(hostRoot).href;
  const relocate = value => typeof value === 'string' ? (value.startsWith(oldRoot + '\\') ? hostRoot + value.slice(oldRoot.length) : value.startsWith(oldUrl + '/') ? newUrl + value.slice(oldUrl.length) : value) : Array.isArray(value) ? value.map(relocate) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k,v]) => [k,relocate(v)])) : value;
  const registryDir = path.join(root, 'reviewed');
  for (const candidate of [hostA, hostB]) {
    const entry = structuredClone(base);
    entry.version = candidate.version;
    entry.installIdentity = structuredClone(candidate.entry.installIdentity);
    entry.cli = relocate(entry.cli);
    entry.cli.admissionPin.cliVersion = candidate.version;
    entry.cli.admissionPin.clientVersion = candidate.version;
    entry.cli.admissionPin.files[0].sha256 = candidate.entry.installIdentity.paseoExe.sha256;
    entry.cli.admissionPin.files[1].sha256 = candidate.entry.installIdentity.appAsar.sha256;
    entry.cli.admissionPin.files[2].sha256 = sha('runner');
    writeJson(path.join(registryDir, candidate.version + '.json'), entry);
    if (candidate === hostA) writeJson(spec.reviewedCli, entry.cli);
  }
  const reviewedHostOptions = {registryDir, readIdentity:() => state.host.entry.installIdentity};
  const forwardHost = {version:hostA.version, paseoExe:{sha256:identity.paseoExeSha256}, appAsar:{sha256:identity.appAsarSha256}};
  const forwardInputs = {reviewedHost:forwardHost, source:migrationReviewHash(sourceCheck(spec, reviewedHostOptions)), cli:migrationReviewHash(cliCheck(spec, reviewedHostOptions))};
  const forwardReviewHash = migrationReviewHash(forwardInputs);
  fs.writeFileSync(path.join(spec.evidence, 'migration-preview.json'), JSON.stringify({inputs:forwardInputs, reviewHash:forwardReviewHash}));
  fs.writeFileSync(forwardTransactionFile(spec), JSON.stringify({
    version:1, operation:spec.operation, status:'interrupted', reviewHash:forwardReviewHash,
    reviewedHost:forwardHost,
    steps:FORWARD_STEPS[spec.operation].map((name, i) => i === 0
      ? {name, state:'verified', plan:{summary:{name}}, code:null}
      : {name, state:'pending', plan:null, code:null})
  }));
  const deps = {
    reviewedHostOptions,
    async resolveReviewedHost(roots) {
      assert.deepEqual(roots, {paseoInstallRoot:spec.paseoInstallRoot, rehearsalRoot:root});
      state.lookups++;
      if (state.onLookup) state.onLookup(state.lookups);
      if (state.code) throw Object.assign(Error(state.code), {code:state.code});
      return state.host;
    },
    pluginCli:{daemonStatus() { state.probes++; return {localDaemon:'stopped'}; }},
    registryGate:() => ({active:[], safe:true}),
    classify:() => { if (state.onClassify) state.onClassify(); return {blocking:false, counts:{}}; }
  };
  const wiring = {
    createDeps:() => deps,
    stepFactory() {},
    actionFactory:id => ({
      id, plan:() => ({summary:{id}}),
      apply() {
        if (state.stop) throw Error('cut');
        state.effects++;
        fs.appendFileSync(spec.config, ' ');
        return {ok:true};
      },
      verify:() => ({ok:true})
    })
  };
  return {
    spec, state,
    preview:() => runMigrationPhase('rollback', spec, {}, wiring),
    apply:reviewHash => runMigrationPhase('rollback', spec, {apply:true, reviewHash}, wiring),
    snapshot:() => tree(root)
  };
}

test('preview passes both roots, reports the identity and binds each digest into the review hash', async t => {
  const w = setup(t);
  const a = await w.preview();
  assert.equal(a.ok, true);
  assert.deepEqual(a.inputs.reviewedHost, identity);
  assert.equal(a.reviewHash, migrationReviewHash(a.inputs));
  assert.deepEqual(readJson(rollbackPreviewFile(w.spec)), a);
  w.state.host = host(hostA.version, identity.paseoExeSha256, identity.appAsarSha256, 'different file version');
  assert.equal((await w.preview()).reviewHash, a.reviewHash);
  w.state.host = host(hostA.version, sha('altered exe'), identity.appAsarSha256);
  assert.deepEqual((await w.preview()).blockers, [{code:changed, detail:null}]);
  w.state.host = host(hostA.version, identity.paseoExeSha256, sha('altered asar'));
  assert.deepEqual((await w.preview()).blockers, [{code:changed, detail:null}]);
  assert.equal(w.state.lookups, 10);
});

for (const code of [unknown, invalid]) {
  test('preview refuses ' + code + ' before daemon probes or writes', async t => {
    const w = setup(t);
    const before = w.snapshot();
    w.state.code = code;
    const result = await w.preview();
    assert.equal(result.ok, false);
    assert.deepEqual(result.blockers, [{code, detail:null}]);
    assert.equal(w.state.probes, 0);
    assert.deepEqual(w.snapshot(), before);
  });
}

test('first apply resolves again and persists the reviewed identity with the completed action', async t => {
  const w = setup(t);
  const {reviewHash} = await w.preview();
  const journal = await w.apply(reviewHash);
  assert.equal(journal.status, 'rolled-back');
  assert.deepEqual(journal.reviewedHost, identity);
  assert.deepEqual(readJson(rollbackJournalFile(w.spec)), journal);
  assert.equal(w.state.lookups, 6);
  assert.equal(w.state.effects, 1);
});

test('first apply refuses a changed reviewed host and lookup errors without writes', async t => {
  const w = setup(t);
  const {reviewHash} = await w.preview();
  const before = w.snapshot();
  w.state.host = hostB;
  await assert.rejects(w.apply(reviewHash), {code:changed});
  for (const code of [unknown, invalid]) {
    w.state.code = code;
    await assert.rejects(w.apply(reviewHash), {code});
  }
  assert.deepEqual(w.snapshot(), before);
  assert.equal(w.state.effects, 0);
});

async function interrupted(w) {
  const {reviewHash} = await w.preview();
  w.state.stop = true;
  await assert.rejects(w.apply(reviewHash), {message:'cut'});
  w.state.stop = false;
  assert.equal(readJson(rollbackJournalFile(w.spec)).status, 'interrupted');
  return reviewHash;
}

test('resume under the same reviewed host completes the interrupted action', async t => {
  const w = setup(t);
  const reviewHash = await interrupted(w);
  const preview = await w.preview();
  assert.equal(preview.resume, true);
  assert.deepEqual(preview.reviewedHost, identity);
  const journal = await w.apply(reviewHash);
  assert.deepEqual(journal.reviewedHost, identity);
  assert.equal(journal.status, 'rolled-back');
  assert.equal(w.state.effects, 1);
});

test('resume and its preview refuse a changed host and preserve the interrupted journal and product bytes', async t => {
  const w = setup(t);
  const reviewHash = await interrupted(w);
  const before = w.snapshot();
  w.state.host = hostB;
  const preview = await w.preview();
  assert.equal(preview.ok, false);
  assert.deepEqual(preview.blockers, [{code:changed, detail:null}]);
  await assert.rejects(w.apply(reviewHash), {code:changed});
  assert.deepEqual(w.snapshot(), before);
  assert.equal(w.state.effects, 0);
});

test('completed apply replays on the same host without writing', async t => {
  const w = setup(t);
  const {reviewHash} = await w.preview();
  const journal = await w.apply(reviewHash);
  const before = w.snapshot();
  assert.deepEqual(await w.apply(reviewHash), journal);
  assert.deepEqual(w.snapshot(), before);
  assert.equal(w.state.lookups, 8);
  assert.equal(w.state.effects, 1);
});

test('completed apply refuses replay on a changed host without writing', async t => {
  const w = setup(t);
  const {reviewHash} = await w.preview();
  await w.apply(reviewHash);
  const before = w.snapshot();
  w.state.host = hostB;
  await assert.rejects(w.apply(reviewHash), {code:changed});
  assert.deepEqual(w.snapshot(), before);
  assert.equal(w.state.effects, 1);
});

test('legacy interrupted journal requires a reviewed host and pins it when resumed', async t => {
  const w = setup(t);
  const reviewHash = await interrupted(w);
  const file = rollbackJournalFile(w.spec);
  const legacy = readJson(file);
  delete legacy.reviewedHost;
  fs.writeFileSync(file, JSON.stringify(legacy));
  const before = w.snapshot();
  w.state.code = unknown;
  await assert.rejects(w.apply(reviewHash), {code:unknown});
  assert.deepEqual(w.snapshot(), before);
  w.state.code = null;
  assert.deepEqual((await w.apply(reviewHash)).reviewedHost, identity);
  assert.equal(w.state.effects, 1);
});

test('default CLI wiring converts a failed dynamic import to a blocked preview with exit 1', t => {
  const w = setup(t);
  const specFile = path.join(w.spec.state, 'rollback-spec.json');
  fs.writeFileSync(specFile, JSON.stringify(w.spec));
  const before = w.snapshot();
  const cli = fileURLToPath(new URL('../../deploy/terminal-chat-deploy.mjs', import.meta.url));
  const hook = new URL('data:text/javascript,' + encodeURIComponent(`
    import {registerHooks} from 'node:module';
    registerHooks({resolve(specifier, context, next) {
      if (specifier === './reviewed-paseo.mjs' && context.parentURL?.endsWith('/deploy/plugin-migration-wiring.mjs')) {
        throw new Error('delivery fixture import failure');
      }
      return next(specifier, context);
    }});
  `));
  const child = spawnSync(process.execPath, ['--import', hook.href, cli, 'rollback', '--spec', specFile],
    {encoding:'utf8', windowsHide:true});
  assert.equal(child.status, 1, child.stderr);
  const output = JSON.parse(child.stdout.slice(child.stdout.indexOf('\n') + 1));
  assert.equal(output.ok, false);
  assert.deepEqual(output.blockers, [{code:invalid, detail:null}]);
  assert.deepEqual(w.snapshot(), before);
});

test('P3 rollback preview rechecks host under lock and leaves journal and product bytes unchanged', async t => {
  const w = setup(t);
  const before = w.snapshot();
  w.state.onClassify = () => {
    assert.equal(fs.existsSync(path.join(w.spec.evidence, 'migration.lock')), true);
    w.state.host = hostB;
  };
  const result = await w.preview();
  assert.equal(result.ok, false);
  assert.deepEqual(result.blockers, [{code:changed, detail:null}]);
  assert.equal(w.state.effects, 0);
  assert.deepEqual(w.snapshot(), before);
});

test('P3 rollback execution rechecks host after taking lock and performs no action on change', async t => {
  const w = setup(t);
  const {reviewHash} = await w.preview();
  const before = w.snapshot();
  const initialLookups = w.state.lookups;
  w.state.onLookup = count => { if (count === initialLookups + 2) w.state.host = hostB; };
  await assert.rejects(w.apply(reviewHash), {code:changed});
  assert.equal(w.state.effects, 0);
  assert.deepEqual(w.snapshot(), before);
});

test('P3 rollback refuses a host different from the forward transaction before probes or writes', async t => {
  const w = setup(t);
  const file = forwardTransactionFile(w.spec);
  const tx = readJson(file);
  tx.reviewedHost = {version:hostA.version, paseoExe:{sha256:identity.paseoExeSha256}, appAsar:{sha256:identity.appAsarSha256}};
  fs.writeFileSync(file, JSON.stringify(tx));
  w.state.host = hostB;
  const before = w.snapshot();
  const result = await w.preview();
  assert.equal(result.ok, false);
  assert.deepEqual(result.blockers, [{code:changed, detail:null}]);
  assert.equal(w.state.probes, 0);
  assert.equal(w.state.effects, 0);
  assert.deepEqual(w.snapshot(), before);
});

test('P3 rollback preserves a forward journal without provable host identity', async t => {
  const w = setup(t);
  const file = forwardTransactionFile(w.spec), tx = readJson(file);
  delete tx.reviewedHost;
  fs.writeFileSync(file, JSON.stringify(tx));
  fs.unlinkSync(path.join(w.spec.evidence, 'migration-preview.json'));
  const before = w.snapshot();
  const result = await w.preview();
  assert.equal(result.ok, false);
  assert.deepEqual(result.blockers, [{code:'REVIEWED_IDENTITY_REQUIRED', detail:null}]);
  assert.equal(w.state.probes, 0);
  assert.equal(w.state.effects, 0);
  assert.deepEqual(w.snapshot(), before);
});

test('P3 rollback refuses altered release source before probes or persistent writes', async t => {
  const w = setup(t);
  const isolatedSource = path.join(w.spec.rehearsalRoot, 'candidate-source');
  fs.cpSync(w.spec.source, isolatedSource, {recursive:true});
  w.spec.source = isolatedSource;
  fs.appendFileSync(path.join(isolatedSource, 'bridge.mjs'), '\n');
  const before = w.snapshot();
  const result = await w.preview();
  assert.equal(result.ok, false);
  assert.deepEqual(result.blockers, [{code:'CANDIDATE_HASH', detail:null}]);
  assert.equal(w.state.probes, 0);
  assert.equal(w.state.effects, 0);
  assert.deepEqual(w.snapshot(), before);
});
