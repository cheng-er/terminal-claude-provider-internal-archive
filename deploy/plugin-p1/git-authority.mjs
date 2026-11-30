import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const directory = 'deploy/plugin-p1/';
export const phases = ['P1', 'T3', 'T4', 'T5'];
export const recordKey = entry => JSON.stringify([entry.rule, entry.file, entry.reason]);
export const pointKey=entry=>JSON.stringify([entry.rule,entry.file,entry.reason,entry.fingerprint]);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function git(root, args, input) {
  return execFileSync('git', ['--no-replace-objects',...args], {cwd: root, input, windowsHide: true, maxBuffer: 64 * 1024 * 1024});
}

function readObjects(root, names, type='blob') {
  if (!names.length) return [];
  const output = git(root, ['cat-file', '--batch'], names.join('\n') + '\n');
  let offset = 0;
  return names.map(name => {
    const end = output.indexOf(10, offset);
    const header = output.toString('utf8', offset, end);
    offset = end + 1;
    if (header.endsWith(' missing')) return null;
    const match = /^([\da-f]+) (\w+) (\d+)$/.exec(header);
    if (!match || match[2]!==type || (/^[a-f0-9]{40}$/.test(name)&&match[1]!==name)) throw Error('unexpected Git object');
    const bytes = output.subarray(offset, offset + Number(match[3]));
    offset += bytes.length + 1;
    return bytes;
  });
}

function revisions(root, head, file) {
  const commits = git(root, ['log', '--full-history', '--format=%H', head, '--', file]).toString().trim();
  if (!commits) return [];
  const refs=commits.split(/\s+/);
  return readObjects(root,refs.map(ref=>ref+':'+file)).flatMap((bytes,index)=>
    bytes?[{ref:refs[index],value:JSON.parse(bytes)}]:[]);
}

function phaseIndex(phase) {
  const index = phases.indexOf(phase);
  if (index < 0) throw Error('unknown phase');
  return index;
}

const histories = new Map();
const gitDirs = new Map();
const APPROVED_COMMIT = 'f2f4dc84505376a8ec5d8b816db1a6182909a990';
function gitDirOf(root) {
  if (gitDirs.has(root)) return gitDirs.get(root);
  const dir = git(root, ['rev-parse', '--absolute-git-dir']).toString().trim();
  gitDirs.set(root, dir);
  return dir;
}
export function objectSizes(root, oids) {
  const unique = [...new Set(oids)];
  if (!unique.length) return new Map();
  const output = git(root, ['cat-file', '--batch-check=%(objectsize)'], unique.join('\n') + '\n').toString('utf8').split('\n');
  const sizes = new Map();
  for (let i = 0; i < unique.length; i++) {
    const line = output[i]?.trim();
    if (line && /^\d+$/.test(line)) sizes.set(unique[i], Number(line));
  }
  return sizes;
}
export function history(root) {
  const rev = git(root, ['rev-parse', 'HEAD', '--show-toplevel', '--absolute-git-dir']).toString().trim().split(/\r?\n/);
  const [head, top, absGitDir] = rev;
  if (absGitDir) gitDirs.set(root, absGitDir);
  const key = root + ':' + head;
  if (histories.has(key)) return histories.get(key);
  if (fs.realpathSync(top) !== fs.realpathSync(root)) throw Error('missing checker repository');
  const deadlines = new Map();
  const records=new Map();
  const mustClearRevs = revisions(root, head, directory + 'must-clear.json');
  const lookupSpecs = [];
  const revLookups = mustClearRevs.map(({ref, value: entries}) => {
    const files = [...new Set(entries.map(row => row.file))];
    const start = lookupSpecs.length;
    for (const f of files) lookupSpecs.push(ref + ':' + f);
    return {ref, entries, files, start};
  });
  const lookupOids = lookupSpecs.length
    ? git(root, ['cat-file', '--batch-check=%(objecttype) %(objectname)'], lookupSpecs.join('\n') + '\n').toString('utf8').split('\n')
    : [];
  for (const {entries, files, start} of revLookups) {
    const ids = new Map();
    for (let i = 0; i < files.length; i++) {
      const line = lookupOids[start + i]?.trim() ?? '';
      if (line.startsWith('blob ')) ids.set(files[i], line.slice(5));
    }
    for (const entry of entries) {
      const id = recordKey(entry);
      const identity=pointKey(entry);
      if(!records.has(identity))records.set(identity,{entry,blobs:new Set()});
      const oid=ids.get(entry.file);
      if(oid)records.get(identity).blobs.add(oid);
      deadlines.set(id, Math.min(deadlines.get(id) ?? Infinity, phaseIndex(entry.deadline)));
    }
  }
  const fileHistory=new Map([...records.values()].map(({entry})=>[entry.file,new Set()]));
  if(fileHistory.size){
    const changes=git(root,['log','--format=','--full-history','-m','--raw','--no-renames','--no-abbrev',head,'--',...fileHistory.keys()]);
    for(const line of changes.toString().split('\n')){
      const match=/^:[0-7]+ [0-7]+ ([0-9a-f]{40}) ([0-9a-f]{40}) [AMDT]\t(.+)$/.exec(line);
      const ids=match && fileHistory.get(match[3]);
      if(ids)for(const oid of match.slice(1,3))if(!/^0+$/.test(oid))ids.add(oid);
    }
  }
  const priorPhase = revisions(root, head, directory + 'phase.json')
    .reduce((max, item) => Math.max(max, phaseIndex(item.value.phase)), 0);
  const result = {deadlines, priorPhase,records,fileHistory};
  histories.set(key, result);
  return result;
}

export function currentPhase(root, prior) {
  const {phase} = JSON.parse(fs.readFileSync(path.join(root, directory, 'phase.json')));
  if (phaseIndex(phase) < prior.priorPhase) throw Error('phase moved backwards');
  return phase;
}

const baselineFiles = new Map();
const baselineBlobs = new Map();
export function readApprovedBlobs(root, names) {
  let cache = baselineBlobs.get(root);
  if (!cache) {
    cache = new Map();
    baselineBlobs.set(root, cache);
  }
  const files = approvedFiles(root);
  const missing = [];
  for (const name of names) {
    if (!cache.has(name) && files.has(name)) missing.push(name);
  }
  if (missing.length) {
    const blobs = readObjects(root, missing.map(name => [...files.get(name)][0]));
    for (let i = 0; i < missing.length; i++) {
      if (!blobs[i]) throw Error('approved blob unavailable');
      cache.set(missing[i], blobs[i]);
    }
  }
  return cache;
}
export function withApprovedTree(root,work){
  const files=[...approvedFiles(root)].filter(([name])=>!name.startsWith(directory+'node_modules/'));
  const cache=readApprovedBlobs(root,files.map(([name])=>name));
  const target=fs.mkdtempSync(path.join(os.tmpdir(),'p1-approved-'));
  try{
    for(const [name] of files){
      const output=path.join(target,name);
      fs.mkdirSync(path.dirname(output),{recursive:true});
      fs.writeFileSync(output,cache.get(name));
    }
    return work(target);
  }finally{fs.rmSync(target,{recursive:true,force:true});}
}
export function approvedFiles(root) {
  if (baselineFiles.has(root)) return baselineFiles.get(root);
  const files = new Map();
  let lines;
  try {
    lines = git(root, ['ls-tree', '-rz', APPROVED_COMMIT]).toString('utf8').split('\0').filter(Boolean);
  } catch {
    throw Error('approved commit unavailable');
  }
  for (const line of lines) {
    const tab = line.indexOf('\t');
    if (tab < 0) throw Error('invalid Git tree');
    const [mode, type, oid] = line.slice(0, tab).split(' ');
    const name = line.slice(tab + 1);
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) continue;
    if (!name.includes('/') || /^stage\/[^/]+$/.test(name) || name.startsWith('stage/terminal-chat/') || name.startsWith('deploy/')) {
      files.set(name, new Set([oid]));
    }
  }
  baselineFiles.set(root,files);
  return files;
}

export function blobId(bytes) {
  return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
}

export function batchChangedLineRanges(authorityRoot, root, fileBlobs) {
  const result = new Map();
  if (!fileBlobs.length) return result;
  const approvedMap = approvedFiles(authorityRoot);
  const names = fileBlobs.map(item => item.file).filter(name => approvedMap.has(name));
  const approvedBlobs = readApprovedBlobs(authorityRoot, names);
  const items = [];
  for (const {file, expectedBlob} of fileBlobs) {
    const baseBuf = approvedBlobs.get(file);
    if (!baseBuf) continue;
    let liveBuf;
    try {
      liveBuf = fs.readFileSync(path.join(root, file));
    } catch {
      continue;
    }
    if (blobId(liveBuf) !== expectedBlob) continue;
    items.push({file, baseBuf, liveBuf});
  }
  if (!items.length) return result;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-diff-'));
  try {
    const dirA = path.join(tmp, 'a');
    const dirB = path.join(tmp, 'b');
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    for (let i = 0; i < items.length; i++) {
      fs.writeFileSync(path.join(dirA, String(i)), items[i].baseBuf);
      fs.writeFileSync(path.join(dirB, String(i)), items[i].liveBuf);
    }
    const diff = spawnSync('git', [
      '--no-pager', '--no-replace-objects',
      '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false',
      'diff', '--no-index', '--no-ext-diff', '--no-textconv', '--text', '--no-color',
      '--unified=0', '--inter-hunk-context=0', '--no-indent-heuristic',
      '--diff-algorithm=myers', '--no-renames', '--', 'a', 'b'
    ], {cwd: tmp, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024});
    if (diff.error || (diff.status !== 0 && diff.status !== 1) || diff.stderr) return result;
    let current = null, sawHunk = false;
    const finish = () => {
      if (current && !sawHunk) result.delete(current);
    };
    for (const line of String(diff.stdout ?? '').split('\n')) {
      if (line.startsWith('diff --git ')) {
        finish();
        const m = /^diff --git a\/a\/(\d+) b\/b\/(\d+)$/.exec(line.replace(/\r$/, ''));
        const idx = m && m[1] === m[2] ? Number(m[1]) : -1;
        current = idx >= 0 && idx < items.length ? items[idx].file : null;
        sawHunk = false;
        if (current) result.set(current, []);
      } else if (current && line.startsWith('@@ ')) {
        const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@(?: .*|\r)?$/.exec(line);
        if (m) {
          sawHunk = true;
          const begin = Number(m[1]), count = m[2] === undefined ? 1 : Number(m[2]);
          if (count) result.get(current).push([begin, begin + count]);
        }
      }
    }
    finish();
  } finally {
    fs.rmSync(tmp, {recursive: true, force: true});
  }
  return result;
}

export function changedLineRanges(authorityRoot,root,file,baseline,expectedBlob) {
  const approved = approvedFiles(authorityRoot).get(file);
  let input;
  if (approved?.has(baseline)) {
    input = readApprovedBlobs(authorityRoot, [file]).get(file);
  } else {
    [input] = readObjects(authorityRoot, [baseline]);
  }
  if(!input)throw Error('approved blob unavailable');
  const target=path.join(root,file);
  const diff=spawnSync('git',['--no-pager','--no-replace-objects','-c','core.autocrlf=false','diff','--no-index',
    '--no-ext-diff','--no-textconv','--text','--no-color','--unified=0','--inter-hunk-context=0',
    '--no-indent-heuristic','--diff-algorithm=myers','--','-',target],
  {cwd:authorityRoot,input,encoding:'utf8',windowsHide:true,maxBuffer:64*1024*1024});
  const hunks=[...String(diff.stdout??'').matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@(?: .*|\r)?$/gm)];
  if(diff.error||diff.status!==1||diff.stderr||!hunks.length||blobId(fs.readFileSync(target))!==expectedBlob)
    throw Error('Git line mapping unavailable');
  return hunks.flatMap(([,begin,count='1'])=>Number(count)?[[Number(begin),Number(begin)+Number(count)]]:[]);
}

export function auditFile(root, filename, count) {
  const file = directory + filename;
  return {file, count, sha256: sha256(fs.readFileSync(path.join(root, file)))};
}
