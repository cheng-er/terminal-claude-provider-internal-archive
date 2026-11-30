import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {encode, preview, tree} from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {hashFileSync, relocateReviewedCli, resolveReviewedHost, validateRegistryEntry} from '../../deploy/reviewed-paseo.mjs';
import {ownRoot, repo} from '../../deploy/test-support.mjs';

const registry = path.join(repo, 'deploy', 'reviewed-paseo');
const version = '0.18.0';

function setup(t) {
  const root = ownRoot(t);
  const registryDir = path.join(root, 'reviewed');
  fs.cpSync(registry, registryDir, {recursive:true});
  const entryFile = process.env.P3_REG_0180_FIXTURE_ENTRY ?? path.join(registryDir, version + '.json');
  const entry = validateRegistryEntry(JSON.parse(fs.readFileSync(entryFile, 'utf8')), version);
  const paseoInstallRoot = path.join(root, 'host');
  fs.mkdirSync(paseoInstallRoot);
  return {root, entry, paseoInstallRoot, registryDir};
}

test('P3 registration resolves the exact 0.18.0 fingerprints and refuses each changed digest', t => {
  const {root, entry, paseoInstallRoot, registryDir} = setup(t);
  const installIdentity = {
    paseoExe: {
      fileVersion:version,
      sha256:'cc0e552b2d32ba64a30ba5b08f390d8dd849a87a3e000b42547c3803f16fd02a'
    },
    appAsar: {sha256:'8fb6dd9eef8e2f246961a3c5fdc75f6d18cc234c6eb34cdb623bd3d9c19b78b6'}
  };
  const pin = entry.cli.admissionPin;
  assert.equal(entry.version, version);
  assert.deepEqual(entry.installIdentity, installIdentity, 'installIdentity');
  assert.equal(pin.version, 1);
  assert.equal(pin.nodeVersion, '24.20.0');
  assert.equal(pin.electronVersion, '44.2.0');
  assert.equal(pin.clientVersion, version);
  assert.equal(pin.cliVersion, version);
  assert.deepEqual(pin.files.map(file => file.sha256), [
    installIdentity.paseoExe.sha256,
    installIdentity.appAsar.sha256,
    '1f4e8bcf57373018b7f9e0a0fc14cc0e7b51ab7f977a1339a52e2a7fac399c66'
  ], 'admissionPin.files');
  assert.equal(pin.observerSha256, '8300776afbda8efeba27ac34f0aadb34dd4570403e9249f011c92bc848374f27');
  assert.deepEqual(pin.adapterSha256, {
    runGuard:'c64e0e0a65ea7cc55f151cc14dd8f8baec7179c4d1d9b44b56bda7bdc3bc28ea',
    lease:'8be797e8a7a6ccba2a94f4d6f00fff42b68c2320241941a2602c2e13cc3445c6'
  }, 'admissionPin.adapterSha256');
  assert.deepEqual(pin.methods, {
    sendAgentMessage:'fea396530d47829c2d486c4023d35174b4d6c9441e310c72a79fabbc1ba59a2a',
    sendRequest:'d02a29c65222faf78755308c21fa20edcc5b702426d6b12e84a43bd97bc204ff',
    sendSessionPayload:'bb44564e2abf0e81d3a50e3a099aa264c0013460a78c60f94c81c598cef74548',
    waitForFinish:'51f0dea26277a6b5e4ac8ad6612a2050d1f81d58826599645eed7d01fae39118',
    close:'21f5fd94e52330de20f1b270cb2e777120645f04208f48823cbb9213eeb614e2'
  }, 'admissionPin.methods');
  assert.deepEqual(entry.vendorSource, {
    sourceAgentSha256:'6f56bf2aee54221707b40ea35bcc201525190d6e88a20c0414f465c1ba088569',
    modelManifestSha256:'2b151d27b373dac88b718bfed7f34385fe982a196e7ee25301f069aa57aba632'
  }, 'vendorSource');

  const input = {paseoInstallRoot, rehearsalRoot:root};
  const identity = {productVersion:version, ...installIdentity};
  const resolve = readIdentity => resolveReviewedHost(input, {registryDir, readIdentity});
  assert.equal(resolve(() => identity).version, version);
  for (const key of ['paseoExe', 'appAsar']) {
    const changed = structuredClone(identity);
    changed[key].sha256 = sha(changed[key].sha256);
    assert.throws(() => resolve(() => changed), {code:'REVIEWED_HOST_BUILD_MISMATCH'});
  }
});

const snapshot = process.env.P3_REG_0180_SNAPSHOT;

test('P3 0.18.0 deployment preview admits copied host bytes and refuses a modified exe without writes',
  {skip:snapshot ? false : 'set P3_REG_0180_SNAPSHOT to an isolated 0.18.0 snapshot'}, async t => {
    const {root, entry, paseoInstallRoot, registryDir} = setup(t);
    const installRoot = path.dirname(entry.cli.program);
    for (const file of entry.cli.admissionPin.files) {
      const relative = path.relative(installRoot, file.path);
      const target = path.join(paseoInstallRoot, relative);
      fs.mkdirSync(path.dirname(target), {recursive:true});
      fs.copyFileSync(path.join(snapshot, relative), target);
      assert.equal(hashFileSync(target), file.sha256, relative);
    }
    const s = Object.fromEntries(['home', 'state', 'registry', 'install', 'backup', 'evidence', 'privateRoot'].map(key => [key, path.join(root, key)]));
    for (const key of ['home', 'state', 'registry', 'install', 'evidence']) fs.mkdirSync(s[key]);
    Object.assign(s, {
      source:path.join(repo, 'stage/terminal-chat'),
      oldRuntime:path.join(s.state, 'runtime.json'),
      settings:path.join(s.home, 'settings.json'),
      config:path.join(s.home, 'config.json'),
      legacyManifest:path.join(s.state, 'manifest.json'),
      reviewedCli:path.join(root, 'reviewed-cli.json'),
      nodePath:process.execPath, claudePath:process.execPath, claudeMinVersion:'2.1.323',
      rehearsalRoot:root, paseoInstallRoot
    });
    const write = (file, value) => fs.writeFileSync(file, encode(value));
    const command = '"' + process.execPath + '" "' + path.join(s.install, 'hook/register.mjs') + '" --runtime "' + s.oldRuntime + '" --terminal-chat-owned-v1';
    const events = ['SessionStart', 'UserPromptSubmit', 'SessionEnd'];
    write(s.oldRuntime, {registry:s.registry, url:'ws://127.0.0.1:29660/ws', hookPort:28468, managedEnabled:true});
    write(s.settings, {hooks:Object.fromEntries(events.map(event => [event, [{hooks:[{type:'command', command, timeout:1}]}]]))});
    write(s.config, {daemon:{mcp:{injectIntoAgents:true}}});
    write(s.legacyManifest, {owned:{command}});
    write(s.reviewedCli, relocateReviewedCli(entry.cli, paseoInstallRoot, root));
    write(path.join(s.evidence, 'preflight.json'), {ok:true, specHash:sha(encode(s)), namesHash:sha(encode([])), recordHash:'a'.repeat(64), processes:[]});
    const options = {rehearsal:true, registryDir, boundaries:{processIdentity:pid => ({pid, createdAt:'2026-01-01T00:00:00Z'})}};
    const result = await preview(s, options);
    assert.equal(result.dryRun, true);
    assert.deepEqual(result.maintenanceIdentity.host, {version, exe:entry.installIdentity.paseoExe.sha256, asar:entry.installIdentity.appAsar.sha256});

    fs.appendFileSync(path.join(paseoInstallRoot, 'Paseo.exe'), Buffer.from([0]));
    const before = tree(root);
    await assert.rejects(preview(s, options), {code:'REVIEWED_HOST_BUILD_MISMATCH'});
    assert.deepEqual(tree(root), before);
  });
