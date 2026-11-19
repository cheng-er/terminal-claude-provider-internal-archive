import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const directory = 'deploy/plugin-p1/';
export const phases = ['P1', 'T3', 'T4', 'T5'];
export const recordKey = entry => JSON.stringify([entry.rule, entry.file, entry.reason]);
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
  for (const entries of revisions(root, head, directory + 'must-clear.json')) {
    for (const entry of entries) {
      const id = recordKey(entry);
      deadlines.set(id, Math.min(deadlines.get(id) ?? Infinity, phaseIndex(entry.deadline)));
    }
  }
  const priorPhase = revisions(root, head, directory + 'phase.json')
    .reduce((max, item) => Math.max(max, phaseIndex(item.phase)), 0);
  const result = {deadlines, priorPhase};
  histories.set(key, result);
  return result;
}

export function currentPhase(root, prior) {
  const {phase} = JSON.parse(fs.readFileSync(path.join(root, directory, 'phase.json')));
  if (phaseIndex(phase) < prior.priorPhase) throw Error('phase moved backwards');
  return phase;
}

const baselineFiles = new Map();
export function approvedFiles(root) {
  if (baselineFiles.has(root)) return baselineFiles.get(root);
  const files = new Map();
  for (const ref of ['7eaff84','b64b9ca','f2f4dc8']) {
    const tree = git(root, ['ls-tree','-rz',ref,'--','stage/terminal-chat','deploy']);
    for (const entry of tree.toString().split('\0').filter(Boolean)) {
      const [header,file] = entry.split('\t');
      const [mode,type,oid] = header.split(' ');
      if (type !== 'blob' || !['100644','100755'].includes(mode)) continue;
      if (!files.has(file)) files.set(file,new Set());
      files.get(file).add(oid);
    }
  }
  baselineFiles.set(root,files);
  return files;
}

export function blobId(bytes) {
  return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
}

export function auditFile(root, filename, count) {
  const file = directory + filename;
  return {file, count, sha256: sha256(fs.readFileSync(path.join(root, file)))};
}
