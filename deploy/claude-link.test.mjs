import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {ownRoot,fixture,options,repo} from './test-support.mjs';

const moduleFile = pathToFileURL(path.join(repo, 'deploy/engine.mjs')).href;

// Mirrors the official npm layout: <pkg>/bin/claude.exe is a hard link of
// <pkg>/node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe.
function npmLayout(root) {
  const pkg = path.join(root, 'npm', '@anthropic-ai', 'claude-code');
  const peerDir = path.join(pkg, 'node_modules', '@anthropic-ai', 'claude-code-win32-x64');
  fs.mkdirSync(peerDir, {recursive: true});
  fs.mkdirSync(path.join(pkg, 'bin'), {recursive: true});
  const peer = path.join(peerDir, 'claude.exe');
  const bin = path.join(pkg, 'bin', 'claude.exe');
  fs.writeFileSync(peer, 'fake claude binary');
  fs.linkSync(peer, bin);
  return {pkg, peer, bin};
}

test('claudePath accepts exactly the official npm bin/platform hard-link pair', async t => {
  const m = await import(moduleFile);
  const root = ownRoot(t);
  const {bin} = npmLayout(root);
  assert.equal(fs.statSync(bin).nlink, 2);
  assert.doesNotThrow(() => m.claudeLinkCheck(bin));
  // Through validate as well, with every other path untouched.
  const s = fixture(t);
  assert.doesNotThrow(() => m.validate({...s, claudePath: bin}, options));
  // The generic rule is unchanged for every other spec path.
  assert.throws(() => m.validate({...s, nodePath: bin}, options), /LINK_FORBIDDEN/);
});

test('claudePath still rejects any other hard link shape', async t => {
  const m = await import(moduleFile);
  const root = ownRoot(t);

  // Third link anywhere: nlink 3.
  const a = npmLayout(path.join(root, 'a'));
  fs.linkSync(a.peer, path.join(root, 'a', 'extra.exe'));
  assert.throws(() => m.claudeLinkCheck(a.bin), /LINK_FORBIDDEN/);

  // Two links, but the other one is outside the package (peer path missing).
  const b = path.join(root, 'b', 'pkg', 'bin');
  fs.mkdirSync(b, {recursive: true});
  const outside = path.join(root, 'b', 'outside.exe');
  fs.writeFileSync(outside, 'x');
  fs.linkSync(outside, path.join(b, 'claude.exe'));
  assert.throws(() => m.claudeLinkCheck(path.join(b, 'claude.exe')), /LINK_FORBIDDEN/);

  // Peer path exists but is a different file, while bin is linked elsewhere.
  const c = npmLayout(path.join(root, 'c'));
  const decoy = path.join(root, 'c', 'decoy.exe');
  fs.writeFileSync(decoy, 'y');
  fs.unlinkSync(c.bin);
  fs.linkSync(decoy, c.bin);
  fs.unlinkSync(c.peer);
  fs.writeFileSync(c.peer, 'z');
  fs.linkSync(c.peer, path.join(root, 'c', 'peer-other-link.exe'));
  assert.throws(() => m.claudeLinkCheck(c.bin), /LINK_FORBIDDEN/);

  // Hard-linked file that is not bin/claude.exe.
  const d = npmLayout(path.join(root, 'd'));
  const renamed = path.join(path.dirname(d.bin), 'other.exe');
  fs.renameSync(d.bin, renamed);
  assert.throws(() => m.claudeLinkCheck(renamed), /LINK_FORBIDDEN/);

  // Plain single-link file keeps the original behaviour.
  const e = path.join(root, 'e', 'claude.exe');
  fs.mkdirSync(path.dirname(e), {recursive: true});
  fs.writeFileSync(e, 'single');
  assert.doesNotThrow(() => m.claudeLinkCheck(e));
});

test('claudePath rejects a symlinked package directory around the hard-link pair', async t => {
  const m = await import(moduleFile);
  const root = ownRoot(t);
  const {pkg} = npmLayout(path.join(root, 'real'));
  const alias = path.join(root, 'alias');
  try { fs.symlinkSync(pkg, alias, 'junction'); } catch (e) { t.skip('cannot create junction: ' + e.code); return; }
  assert.throws(() => m.claudeLinkCheck(path.join(alias, 'bin', 'claude.exe')), /LINK_FORBIDDEN/);
});
