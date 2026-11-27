import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {ownRoot, repo} from '../test-support.mjs';
import {resolveReviewedHost} from '../reviewed-paseo.mjs';

const realInstall = process.env.P3_HOST_COMPAT_ROOT;
if (!realInstall) throw new Error('USE_HOST_COMPAT_RUNNER');
const sha = b => createHash('sha256').update(b).digest('hex');
const inside = (root, file) => {
  const rel = path.relative(path.resolve(root), path.resolve(file));
  return rel === '' || rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};

test('S4 review-paseo-version CLI is deterministic, verifies output and refuses writing inside registry dir', t => {
  const cmd = path.join(repo, 'deploy', 'review-paseo-version.mjs');
  const help = spawnSync(process.execPath, [cmd, '--help'], {encoding: 'utf8', windowsHide: true});
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--install/);
  assert.match(help.stdout, /--out/);

  const root = ownRoot(t);
  const out1 = path.join(root, 'draft-1.json');
  const out2 = path.join(root, 'draft-2.json');
  const regDir = path.join(repo, 'deploy', 'reviewed-paseo');
  const beforeReg = fs.readdirSync(regDir).sort().map(n => [n, sha(fs.readFileSync(path.join(regDir, n)))]);

  const r1 = spawnSync(process.execPath, [cmd, '--install', realInstall, '--out', out1], {encoding: 'utf8', windowsHide: true});
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = spawnSync(process.execPath, [cmd, '--install', realInstall, '--out', out2], {encoding: 'utf8', windowsHide: true});
  assert.equal(r2.status, 0, r2.stderr);

  const b1 = fs.readFileSync(out1);
  const b2 = fs.readFileSync(out2);
  assert.equal(b1.equals(b2), true);
  const {entry} = resolveReviewedHost({paseoInstallRoot: realInstall, rehearsalRoot: path.dirname(realInstall)});
  assert.deepEqual(JSON.parse(b1), entry);

  const afterReg = fs.readdirSync(regDir).sort().map(n => [n, sha(fs.readFileSync(path.join(regDir, n)))]);
  assert.deepEqual(afterReg, beforeReg);

  const forbidden = spawnSync(process.execPath, [cmd, '--install', realInstall, '--out', path.join(regDir, '0.17.4.json')], {
    encoding: 'utf8',
    windowsHide: true
  });
  assert.notEqual(forbidden.status, 0);
  assert.match(forbidden.stderr, /REVIEW_OUTPUT_IN_REGISTRY_FORBIDDEN/);

  const defRun = spawnSync(process.execPath, [cmd, '--install', realInstall], {encoding: 'utf8', windowsHide: true});
  assert.equal(defRun.status, 0, defRun.stderr);
  const summary = JSON.parse(defRun.stdout.trim());
  try {
    assert.equal(inside(regDir, summary.out), false);
    assert.equal(inside(os.tmpdir(), summary.out), true);
    assert.equal(fs.readFileSync(summary.out).equals(b1), true);
  } finally {
    if (fs.existsSync(summary.out)) fs.unlinkSync(summary.out);
  }

  const missingInstall = spawnSync(process.execPath, [cmd, '--install', path.join(root, 'absent-paseo'), '--out', path.join(root, 'bad.json')], {
    encoding: 'utf8',
    windowsHide: true
  });
  assert.notEqual(missingInstall.status, 0);
});
