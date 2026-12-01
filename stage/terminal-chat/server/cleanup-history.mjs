import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {insideRoot, ordinaryDirStat, ordinaryFileStat, readOrdinaryJson} from './fs-read.mjs';
export {insideRoot, ordinaryDirStat, ordinaryFileStat, readOrdinaryJson};

const identifierPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const digestPattern = /^[a-f0-9]{64}$/;
const isObj = v => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const isNonNeg = v => Number.isSafeInteger(v) && v >= 0;

function safeJson(file, maxBytes = 1024 * 1024) {
  try {
    return readOrdinaryJson(file, {maxBytes}).value;
  } catch { return null; }
}

function validMeta(meta, runDir, id) {
  if (!isObj(meta) || Object.keys(meta).sort().join(',') !== 'actionCount,backupDir,cleanedCount,completedAt,id,mode,reviewHash,v') {
    return null;
  }
  if (meta.v !== 1 || meta.id !== id || !identifierPattern.test(meta.id) ||
      !isNonNeg(meta.completedAt) || !isNonNeg(meta.cleanedCount) || !isNonNeg(meta.actionCount) ||
      !digestPattern.test(meta.reviewHash ?? '') || typeof meta.backupDir !== 'string' || !path.isAbsolute(meta.backupDir) ||
      !['online-running', 'online-stopped'].includes(meta.mode) ||
      path.resolve(meta.backupDir) !== path.resolve(path.join(runDir, 'backup')) || !insideRoot(runDir, meta.backupDir)) {
    return null;
  }
  return {id: meta.id, completedAt: meta.completedAt, cleanedCount: meta.cleanedCount, backupPath: meta.backupDir, status: 'done'};
}

function validPartial(runDir, id) {
  const partial = safeJson(path.join(runDir, 'partial.json'));
  if (!isObj(partial) || Object.keys(partial).sort().join(',') !== 'backupPath,cleanedKeys,completedAt,id,remainingKeys,v') return null;
  if (partial.v !== 1 || partial.id !== id || !isNonNeg(partial.completedAt) ||
      !Array.isArray(partial.cleanedKeys) || !Array.isArray(partial.remainingKeys) ||
      ![...partial.cleanedKeys, ...partial.remainingKeys].every(key => digestPattern.test(key)) ||
      partial.backupPath !== path.join(runDir, 'backup')) return null;
  return {id, completedAt: partial.completedAt, cleanedCount: partial.cleanedKeys.length, backupPath: partial.backupPath, status: 'partial'};
}

const actionKey = action => JSON.stringify([
  action.class, action.action === 'end-run-current' ? action.summary?.sameAs ?? action.path : action.path, action.id,
]);

function preparedActionLanded(registry, backupPath, entry) {
  if (!registry || typeof entry.path !== 'string' || !/^[a-zA-Z0-9_./-]+$/.test(entry.path) || entry.path.includes('..') ||
      path.isAbsolute(entry.path) || !digestPattern.test(entry.beforeSha256 ?? '') ||
      (entry.afterSha256 !== null && !digestPattern.test(entry.afterSha256 ?? '')) ||
      entry.beforeSha256 === entry.afterSha256) return false;
  try {
    ordinaryFileStat(path.join(backupPath, 'objects', entry.beforeSha256 + '.bin'));
    const target = path.join(registry, entry.path);
    if (!ordinaryDirStat(path.dirname(target))) return false;
    try { fs.lstatSync(target); } catch (error) { return error?.code === 'ENOENT' && entry.afterSha256 === null; }
    ordinaryFileStat(target, {maxBytes: 1024 * 1024});
    return entry.afterSha256 !== null && createHash('sha256').update(fs.readFileSync(target)).digest('hex') === entry.afterSha256;
  } catch { return false; }
}

function journalFallback(runDir, id, registry) {
  const journalFile = path.join(runDir, 'journal.json');
  const journal = safeJson(journalFile);
  if (!isObj(journal) || Object.keys(journal).some(key => !['version', 'reviewHash', 'status', 'entries'].includes(key)) ||
      journal.version !== 1 || !['done', 'applying'].includes(journal.status) || !digestPattern.test(journal.reviewHash ?? '') ||
      !Array.isArray(journal.entries) || journal.entries.some(e => !e || !['pending', 'prepared', 'applied'].includes(e.state))) {
    return null;
  }
  const backupPath = path.join(runDir, 'backup');
  if (!ordinaryDirStat(backupPath)) return null;
  const preview = safeJson(path.join(backupPath, 'preview.json'));
  const actions = preview?.version === 1 && preview.reviewHash === journal.reviewHash && Array.isArray(preview.actions) &&
    preview.actions.every(isObj) ? preview.actions : null;
  const completedAt = Math.trunc(fs.lstatSync(journalFile).mtimeMs);
  if (journal.status === 'done') {
    return actions ? {id, completedAt, cleanedCount: new Set(actions.map(actionKey)).size, backupPath, status: 'done'} : null;
  }
  const matched = actions?.length === journal.entries.length && journal.entries.every((entry, i) =>
    entry.path === actions[i].path && entry.action === actions[i].action &&
    entry.beforeSha256 === actions[i].beforeSha256 && entry.afterSha256 === actions[i].afterSha256);
  const groups = new Map(), preparedRuns = new Set();
  if (matched) {
    for (const [i, entry] of journal.entries.entries()) {
      if (entry.action === 'end-run' && entry.state !== 'pending') preparedRuns.add(actionKey(actions[i]));
    }
  }
  let anyLanded = false;
  for (const [i, entry] of journal.entries.entries()) {
    const action = matched ? actions[i] : null;
    const key = action ? actionKey(action) : entry.path;
    const prepared = action && (entry.state === 'prepared' || entry.action === 'end-run-current' && preparedRuns.has(key));
    const landed = entry.state === 'applied' || Boolean(prepared && preparedActionLanded(registry, backupPath, entry));
    anyLanded ||= landed;
    if (!action && entry.action === 'end-run-current') continue;
    groups.set(key, (groups.get(key) ?? true) && landed);
  }
  return anyLanded ? {id, completedAt, cleanedCount: [...groups.values()].filter(Boolean).length, backupPath, status: 'partial'} : null;
}

export function readCleanupHistory(stateRoot, {limit = 20, registry} = {}) {
  const runsDir = path.join(stateRoot, 'cleanup', 'runs');
  let names;
  try {
    if (!ordinaryDirStat(runsDir)) return [];
    names = fs.readdirSync(runsDir);
  } catch { return []; }
  const entries = [];
  for (const name of names) {
    if (!identifierPattern.test(name)) continue;
    const runDir = path.join(runsDir, name);
    if (!ordinaryDirStat(runDir)) continue;
    let entry;
    try {
      entry = validMeta(safeJson(path.join(runDir, 'meta.json')), runDir, name) ??
        validPartial(runDir, name) ?? journalFallback(runDir, name, registry);
    } catch { continue; }
    if (entry && isNonNeg(entry.cleanedCount)) entries.push(entry);
  }
  entries.sort((left, right) => right.completedAt - left.completedAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  return entries.slice(0, Math.max(0, limit));
}
