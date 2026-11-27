import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {encode, rollback, resolveCloseTimeout, rollbackCloseTimeout, tree} from './engine.mjs';
import {sha} from './platform.mjs';
import {ownRoot, repo} from './test-support.mjs';

function setup(t) {
  const root = ownRoot(t);
  const s = Object.fromEntries(['home', 'state', 'registry', 'install', 'backup', 'evidence', 'privateRoot'].map(key => [key, path.join(root, key)]));
  for (const key of ['home', 'state', 'registry', 'install', 'evidence']) fs.mkdirSync(s[key], {recursive:true});
  Object.assign(s, {source:path.join(repo, 'stage/terminal-chat'), oldRuntime:path.join(s.state, 'runtime.json'), settings:path.join(s.home, 'settings.json'), config:path.join(s.home, 'config.json'), legacyManifest:path.join(s.state, 'manifest.json'), reviewedCli:path.join(root, 'reviewed-cli.json'), nodePath:process.execPath, claudePath:process.execPath, claudeMinVersion:'2.1.323', rehearsalRoot:root, paseoInstallRoot:path.join(root, 'unreviewed-host')});
  fs.mkdirSync(s.paseoInstallRoot);
  for (const file of [s.oldRuntime, s.settings, s.config, s.legacyManifest, s.reviewedCli]) fs.writeFileSync(file, '{}');
  fs.writeFileSync(path.join(s.registry, 'bindings.json'), '{}');
  fs.writeFileSync(path.join(s.evidence, 'transaction.json'), encode({version:1, phase:'apply', status:'interrupted', specHash:sha(encode(s)), reviewHash:'a'.repeat(64), transactionId:'test', ops:[], originalInstall:{}}));
  const options = {rehearsal:true, readIdentity:() => ({productVersion:'9.9.9', paseoExe:{sha256:'a'.repeat(64)}, appAsar:{sha256:'b'.repeat(64)}}), boundaries:{inventory:() => [], ports:() => ({listening:[], reserved:[]})}};
  return {root, s, options};
}

for (const [name, run] of Object.entries({rollback, resolveCloseTimeout, rollbackCloseTimeout})) {
  test(`P3 legacy ${name} rejects unknown host without changing durable bytes`, async t => {
    const {root, s, options} = setup(t);
    const before = tree(root);
    await assert.rejects(run(s, options), {code:'REVIEWED_HOST_UNKNOWN'});
    assert.deepEqual(tree(root), before);
  });
}
