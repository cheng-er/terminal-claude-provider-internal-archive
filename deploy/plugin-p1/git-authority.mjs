import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const directory = 'deploy/plugin-p1/';
export const phases = ['P1', 'T3', 'T4', 'T5'];
export const recordKey = entry => JSON.stringify([entry.rule, entry.file, entry.site]);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function git(root, args, input) {
  return execFileSync('git', args, {cwd: root, input, windowsHide: true, maxBuffer: 64 * 1024 * 1024});
}

function readObjects(root, names) {
  if (!names.length) return [];
  const output = git(root, ['cat-file', '--batch'], names.join('\n') + '\n');
  let offset = 0;
  return names.map(() => {
    const end = output.indexOf(10, offset);
    const header = output.toString('utf8', offset, end);
    offset = end + 1;
    if (header.endsWith(' missing')) return null;
    const match = /^[\da-f]+ blob (\d+)$/.exec(header);
    if (!match) throw Error('unexpected Git object');
    const bytes = output.subarray(offset, offset + Number(match[1]));
    offset += bytes.length + 1;
    return bytes;
  });
}

function revisions(root, head, file) {
  const commits = git(root, ['log', '--full-history', '--format=%H', head, '--', file]).toString().trim();
  if (!commits) return [];
  const names = commits.split(/\s+/).map(commit => commit + ':' + file);
  return readObjects(root, names).filter(Boolean).map(bytes => JSON.parse(bytes));
}

function phaseIndex(phase) {
  const index = phases.indexOf(phase);
  if (index < 0) throw Error('unknown phase');
  return index;
}

const histories = new Map();
export function history(root) {
  const head = git(root, ['rev-parse', 'HEAD']).toString().trim();
  const key = root + ':' + head;
  if (histories.has(key)) return histories.get(key);
  const top = git(root, ['rev-parse', '--show-toplevel']).toString().trim();
  if (fs.realpathSync(top) !== fs.realpathSync(root)) throw Error('missing checker repository');
  const deadlines = new Map();
  const owners = new Map();
  for (const entries of revisions(root, head, directory + 'registry.json')) {
    for (const entry of entries) {
      const id = recordKey(entry);
      deadlines.set(id, Math.min(deadlines.get(id) ?? Infinity, phaseIndex(entry.deadline)));
      if (owners.has(id) && owners.get(id) !== entry.owner) throw Error('inconsistent registered owner');
      owners.set(id, entry.owner);
    }
  }
  const priorPhase = revisions(root, head, directory + 'phase.json')
    .reduce((max, item) => Math.max(max, phaseIndex(item.phase)), 0);
  const result = {deadlines, owners, priorPhase};
  histories.set(key, result);
  return result;
}

export function currentPhase(root, prior) {
  const {phase} = JSON.parse(fs.readFileSync(path.join(root, directory, 'phase.json')));
  if (phaseIndex(phase) < prior.priorPhase) throw Error('phase moved backwards');
  return phase;
}

const blobs = new Map();
export function baselineHashes(root, entries) {
  const names = new Set();
  for (const entry of entries) {
    if (['7eaff84', 'b64b9ca'].includes(entry.baseline) &&
        /^(?:stage\/terminal-chat\/|deploy\/)[\w./-]+$/.test(entry.file) &&
        !entry.file.split('/').includes('..')) names.add(entry.baseline + ':' + entry.file);
  }
  const missing = [...names].filter(name => !blobs.has(root + ':' + name));
  const objects = readObjects(root, missing);
  missing.forEach((name, index) => blobs.set(root + ':' + name, objects[index] && sha256(objects[index])));
  return new Map([...names].map(name => [name, blobs.get(root + ':' + name)]));
}

export function auditFile(root, filename, count) {
  const file = directory + filename;
  return {file, count, sha256: sha256(fs.readFileSync(path.join(root, file)))};
}
