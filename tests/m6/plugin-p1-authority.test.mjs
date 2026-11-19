import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import test from 'node:test';
import {run, validateRegistry} from '../../deploy/plugin-p1/check.mjs';
import {currentPhase, history, recordKey} from '../../deploy/plugin-p1/git-authority.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const dir = path.join(root, 'deploy/plugin-p1');
const entries = JSON.parse(fs.readFileSync(path.join(dir, 'registry.json')));
const legacy = entries.find(row => row.baseline === '7eaff84' && row.deadline === 'T3');

test('review2 I8 historical owner and deadline bind a legacy record', () => {
  for (const edit of [{owner: 'someone else'}, {deadline: 'T5'}]) {
    assert.throws(() => validateRegistry([{...legacy, ...edit}]));
  }
});

test('review2 I9 committed phase controls the CLI independently of environment', () => {
  const cli = path.join(root, 'deploy/check-plugin-p1.mjs');
  execFileSync(process.execPath, [cli, '--rule', 'S5'], {
    cwd: root, env: {...process.env, PLUGIN_P1_PHASE: 'invalid-ambient-setting'}, windowsHide: true
  });
});

test('review2 I10 every run identifies reviewed authority files', () => {
  const result = run(root, 'S5');
  for (const [key, file] of [['registry', 'registry.json'], ['anchors', 'approval-anchors.json']]) {
    assert.ok(result.authority[key].count > 0);
    assert.match(result.authority[key].sha256, /^[0-9a-f]{64}$/);
    assert.equal(result.authority[key].file, 'deploy/plugin-p1/' + file);
  }
});

test('自加 Git evidence survives removal of a registration and phase rollback', t => {
  const parent = path.resolve(process.env.PLUGIN_P1_TEST_ROOT ?? path.join(root, '../runs/rework1/fixtures'));
  fs.mkdirSync(parent, {recursive: true});
  const repo = fs.mkdtempSync(path.join(parent, 'history-'));
  t.after(() => fs.rmSync(repo, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@invalid', ...args],
    {cwd: repo, encoding: 'utf8', windowsHide: true}).trim();
  git('init', '--quiet');
  const folder = path.join(repo, 'deploy/plugin-p1');
  fs.mkdirSync(folder, {recursive: true});
  const phase = value => fs.writeFileSync(path.join(folder, 'phase.json'), JSON.stringify({phase: value}));
  let head;
  function snapshot(value, records) {
    phase(value);
    fs.writeFileSync(path.join(folder, 'registry.json'), JSON.stringify(records));
    git('add', '--', 'deploy');
    head = git('commit-tree', git('write-tree'), ...(head ? ['-p', head] : []), '-m', 'fixture');
    git('update-ref', '--no-deref', 'HEAD', head);
  }
  snapshot('P1', [{...legacy, deadline: 'T4'}]);
  snapshot('T3', [legacy]);
  snapshot('T4', []);
  const prior = history(repo);
  assert.equal(prior.deadlines.get(recordKey(legacy)), 1);
  assert.equal(currentPhase(repo, prior), 'T4');
  phase('T3');
  assert.throws(() => currentPhase(repo, prior), /backwards/);
});
