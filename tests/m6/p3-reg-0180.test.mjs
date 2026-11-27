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
  const input = {paseoInstallRoot, rehearsalRoot:root};
  const identity = {productVersion:version, ...entry.installIdentity};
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
