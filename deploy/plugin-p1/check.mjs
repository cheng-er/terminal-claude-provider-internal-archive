import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {inventory,plugin,sha,ts} from './scan.mjs';
import {implementations} from './rules.mjs';
import {approvedFiles,auditFile,blobId,currentPhase,history,phases,recordKey} from './git-authority.mjs';

export const rules = Object.keys(implementations);
const ownRoot = fs.realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const listName = 'must-clear.json';

export function validateList(entries,prior) {
  const seen = new Set();
  if (!Array.isArray(entries)) throw Error('invalid must-clear list');
  for (const entry of entries) {
    const key = recordKey(entry);
    if (!rules.includes(entry.rule) || !/^(?:stage\/terminal-chat\/|deploy\/)[\w./-]+$/.test(entry.file) ||
        entry.file.split('/').some(part=>!part || part==='.' || part==='..') ||
        !Number.isSafeInteger(entry.line) || entry.line<1 || !entry.reason?.trim() || !entry.source?.trim() ||
        !/^[\da-f]{64}$/.test(entry.fingerprint) || !phases.slice(1).includes(entry.deadline) ||
        phases.indexOf(entry.deadline)>(prior.deadlines.get(key)??Infinity) ||
        seen.has(key+entry.fingerprint)) throw Error('invalid must-clear item or deadline');
    seen.add(key+entry.fingerprint);
  }
}

function fingerprint(source,pos,reason,bytes) {
  if (!source) return sha(JSON.stringify([reason,JSON.parse(bytes).requirements?.paseo]));
  let node = ts.getTokenAtPosition(source,pos);
  while (node.parent && node.parent.getStart(source)===pos && !ts.isStatement(node.parent)) {
    node=node.parent;
    if (ts.isCallExpression(node) || ts.isBinaryExpression(node) || ts.isElementAccessExpression(node)) break;
  }
  return sha(JSON.stringify([reason,node.getText(source)]));
}

export function run(root,selected,options={}) {
  const prior = history(ownRoot);
  const actual = currentPhase(ownRoot,prior);
  const phase = options.phase??actual;
  if (!phases.includes(phase) || phases.indexOf(phase)<phases.indexOf(actual)) throw Error('invalid phase');
  const entries = JSON.parse(fs.readFileSync(new URL('./must-clear.json',import.meta.url)));
  validateList(entries,prior);
  const authority = {mustClear:auditFile(ownRoot,listName,entries.length)};
  options.reportAuthority?.(authority);
  const baselines = approvedFiles(ownRoot);
  const sources = inventory(root);
  const findings=[], notices=[], rows=[];
  let indeterminate=false;
  for (const rule of selected?[selected]:rules) {
    const items=options.historical?[]:entries.filter(entry=>entry.rule===rule);
    const matched=new Set(), seen=new Set(), sites=new Set();
    const start=findings.length;
    const issue=(file,pos,reason,chain=[file])=>{
      const source=sources.get(file);
      const bytes=source||!fs.existsSync(path.join(root,file))?undefined:fs.readFileSync(path.join(root,file));
      const old=baselines.get(file)?.has(source?.blob??(bytes && blobId(bytes)));
      const candidates=items.filter(entry=>entry.file===file && entry.reason===reason);
      const line=source?source.source.getLineAndCharacterOfPosition(pos).line+1:1;
      let due;
      if (candidates.length) {
        const mark=fingerprint(source?.source,pos,reason,bytes);
        for (const item of candidates) if (item.fingerprint===mark) {
          matched.add(item);
          if (phases.indexOf(phase)>=phases.indexOf(item.deadline)) due=item.deadline;
        }
      }
      if (!options.historical && old && !due) return false;
      const site=sha(JSON.stringify([rule,file,pos,reason,chain]));
      if (!sites.has(site)) {
        sites.add(site);
        findings.push({rule,file,line,reason,chain,site,...(due?{deadline:due}:{})});
      }
      return true;
    };
    implementations[rule]({root,sources,cover:file=>seen.add(file),issue,plugin,
      uncertain:(file,pos,reason)=>{if(issue(file,pos,reason))indeterminate=true;}});
    for (const item of items) if (!matched.has(item)) notices.push({action:'REMOVE_RESOLVED_ITEM',...item});
    rows.push({rule,covered:seen.size,violations:findings.length-start});
  }
  return {authority,rows,findings,notices,exit:indeterminate||rows.some(row=>!row.covered)?2:findings.length?1:0};
}
