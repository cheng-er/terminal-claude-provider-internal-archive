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
export function history(root) {
  const head = git(root, ['rev-parse', 'HEAD']).toString().trim();
  const key = root + ':' + head;
  if (histories.has(key)) return histories.get(key);
  const top = git(root, ['rev-parse', '--show-toplevel']).toString().trim();
  if (fs.realpathSync(top) !== fs.realpathSync(root)) throw Error('missing checker repository');
  const deadlines = new Map();
  const records=new Map();
  for (const {ref,value:entries} of revisions(root,head,directory+'must-clear.json')) {
    const files=[...new Set(entries.map(row=>row.file))];
    const tree=files.length?git(root,['ls-tree','-rz',ref,'--',...files]).toString().split('\0').filter(Boolean):[];
    const ids=new Map(tree.map(line=>{const [head,name]=line.split('\t');return [name,head.split(' ')[2]];}));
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
export function withApprovedTree(root,work){
  const files=[...approvedFiles(root)].filter(([name])=>!name.startsWith(directory+'node_modules/'));
  const bytes=readObjects(root,files.map(([,ids])=>[...ids][0]));
  const target=fs.mkdtempSync(path.join(os.tmpdir(),'p1-approved-'));
  try{
    for(const [index,[name]] of files.entries()){
      const output=path.join(target,name);
      fs.mkdirSync(path.dirname(output),{recursive:true});
      fs.writeFileSync(output,bytes[index]);
    }
    return work(target);
  }finally{fs.rmSync(target,{recursive:true,force:true});}
}
export function approvedFiles(root) {
  if (baselineFiles.has(root)) return baselineFiles.get(root);
  const files = new Map();
  const commit='f2f4dc84505376a8ec5d8b816db1a6182909a990';
  const [object]=readObjects(root,[commit],'commit');
  const tree=/^tree ([0-9a-f]{40})\n/.exec(object?.toString()??'')?.[1];
  if(!tree)throw Error('approved commit unavailable');
  let level=[{name:'',oid:tree}];
  while(level.length){
    const bytes=readObjects(root,level.map(item=>item.oid),'tree');
    const next=[];
    for(const [index,folder] of level.entries()){
      const buf=bytes[index];
      if(!buf)throw Error('approved tree unavailable');
      for(let offset=0;offset<buf.length;){
        const space=buf.indexOf(32,offset),end=buf.indexOf(0,space+1);
        if(space<offset||end<=space||end+21>buf.length)throw Error('invalid Git tree');
        const mode=buf.toString('ascii',offset,space);
        const name=folder.name+buf.toString('utf8',space+1,end);
        const oid=buf.toString('hex',end+1,end+21);
        offset=end+21;
        if(mode==='40000'){
          if(name==='stage'||name==='stage/terminal-chat'||name==='deploy'||
              name.startsWith('stage/terminal-chat/')||name.startsWith('deploy/'))next.push({name:name+'/',oid});
        }else if(mode==='100644'||mode==='100755')files.set(name,new Set([oid]));
      }
    }
    level=next;
  }
  baselineFiles.set(root,files);
  return files;
}

export function blobId(bytes) {
  return createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
}

export function changedLineRanges(authorityRoot,root,file,baseline,expectedBlob) {
  const [input]=readObjects(authorityRoot,[baseline]);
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
