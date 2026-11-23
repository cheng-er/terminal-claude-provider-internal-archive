import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {evidenceDirectory, git as gitExe} from './windows-runtime.mjs';

export function openEvidence(filename, flags = {}, {prefix = 'e2e1', directory} = {}) {
  const repo = path.resolve(import.meta.dirname, '../..');
  const root = path.join('D:/CCSwitch/tmp', prefix + '-' + randomUUID());
  const evidenceFile = path.join(evidenceDirectory(root, directory), filename);
  const evidence = fs.existsSync(evidenceFile)
    ? JSON.parse(fs.readFileSync(evidenceFile, 'utf8'))
    : {runs: []};
  function git(args) {
    const result = spawnSync(gitExe, args, {cwd: repo, encoding: 'utf8', windowsHide: true});
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout.trim();
  }
  const run = {
    head: git(['rev-parse', 'HEAD']),
    status: git(['status', '--short']),
    root,
    smokePid: process.pid,
    ...flags,
    steps: [],
  };
  assert.equal(run.status, '');
  const usedPorts = evidence.runs.map(item => item.port).filter(Number.isInteger);
  evidence.runs.push(run);
  function save() {
    fs.mkdirSync(path.dirname(evidenceFile), {recursive: true});
    const pending = evidenceFile + '.pending';
    fs.writeFileSync(pending, JSON.stringify(evidence, null, 2) + '\n');
    fs.renameSync(pending, evidenceFile);
  }
  return {repo, run, save, usedPorts};
}
