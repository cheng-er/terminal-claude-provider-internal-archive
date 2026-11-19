import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const deploy = path.resolve(import.meta.dirname, '../../deploy');
const parser = path.join(deploy, 'plugin-p1/node_modules/typescript');
const hint = 'npm ci --prefix deploy/plugin-p1';

function fixture(t) {
  const parent = path.resolve(process.env.PLUGIN_P1_TEST_ROOT ?? path.join(deploy, '../../runs/rework2/fixtures'));
  fs.mkdirSync(parent, {recursive: true});
  const root = fs.mkdtempSync(path.join(parent, 'parser-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const target = path.join(root, 'deploy');
  fs.mkdirSync(target);
  for (const name of ['check-plugin-p1.mjs', 'run-tests.mjs', 'plugin-p1']) {
    fs.cpSync(path.join(deploy, name), path.join(target, name), {
      recursive: true, filter: item => path.basename(item) !== 'node_modules'
    });
  }
  fs.mkdirSync(path.join(root, 'stage/terminal-chat'), {recursive: true});
  fs.writeFileSync(path.join(root, 'stage/terminal-chat/module.ts'), 'export {};');
  return root;
}

function install(root, directory) {
  const dest = path.join(root, directory, 'node_modules/typescript');
  fs.mkdirSync(path.join(dest, 'lib'), {recursive: true});
  for (const file of ['lib/typescript.js', 'package.json']) {
    fs.copyFileSync(path.join(parser, file), path.join(dest, file));
  }
  fs.copyFileSync(path.join(parser, '../.package-lock.json'), path.join(dest, '../.package-lock.json'));
  return dest;
}

function rejects(root, entry, reason) {
  const args = entry === 'run-tests.mjs' ? [] : ['--rule', 'S5'];
  const env = {...process.env};
  delete env.NODE_TEST_CONTEXT;
  const proc = spawnSync(process.execPath, [path.join(root, 'deploy', entry), ...args], {
    encoding: 'utf8', windowsHide: true, cwd: root, env
  });
  assert.equal(proc.status, 2, proc.stdout + proc.stderr);
  assert.match(proc.stderr, reason);
  assert.ok(proc.stderr.includes(hint), proc.stderr);
}

test('review2 I11 ignores a working ancestor parser', t => {
  const root = fixture(t);
  install(root, '.');
  rejects(root, 'check-plugin-p1.mjs', /local TypeScript/i);
});

test('review2 M2 deployment runner reports the local install command', t => {
  rejects(fixture(t), 'run-tests.mjs', /local TypeScript/i);
});

test('自加 parser rejects mismatched package metadata', t => {
  const root = fixture(t);
  const installed = install(root, 'deploy/plugin-p1');
  fs.writeFileSync(path.join(installed, 'package.json'), JSON.stringify({version: '4.0.0'}));
  rejects(root, 'check-plugin-p1.mjs', /version/i);
});

test('自加 parser rejects mismatched npm integrity', t => {
  const root = fixture(t);
  install(root, 'deploy/plugin-p1');
  const lockfile = path.join(root, 'deploy/plugin-p1/package-lock.json');
  const lock = JSON.parse(fs.readFileSync(lockfile));
  lock.packages['node_modules/typescript'].integrity = 'sha512-incorrect';
  fs.writeFileSync(lockfile, JSON.stringify(lock));
  rejects(root, 'check-plugin-p1.mjs', /integrity/i);
});

test('自加 parser verifies entry bytes before loading', t => {
  const root = fixture(t);
  const installed = install(root, 'deploy/plugin-p1');
  fs.appendFileSync(path.join(installed, 'lib/typescript.js'), '\nthrow Error("fixture entry executed");');
  rejects(root, 'check-plugin-p1.mjs', /digest/i);
});
