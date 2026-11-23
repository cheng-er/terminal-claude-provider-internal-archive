import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {checkOrdinaryPath, saveIsolationState, validateRunRoot} from './isolated-env-ext.mjs';
import {evidenceDirectory} from './windows-runtime.mjs';

const archiveHash = egress => createHash('sha256').update(JSON.stringify(egress)).digest('hex');

export function cleanupHandoffFile(root) {
  validateRunRoot(root);
  return path.join(evidenceDirectory(root), path.basename(root) + '-cleanup-egress.json');
}

export function writeCleanupHandoff(root, startedAt, egress) {
  const file = cleanupHandoffFile(root);
  const time = name => {
    const marker = path.join(root, name);
    checkOrdinaryPath(marker);
    const stat = fs.statSync(marker, {throwIfNoEntry: false});
    return stat?.isFile() ? Math.trunc(stat.mtimeMs) : null;
  };
  const archive = {version: 1, root, startedAt, stopRequestedAt: time('egress-stop'), stoppedAt: time('egress-done.json'),
    archivedAt: Date.now(), sampleCount: egress.samples.length, sha256: archiveHash(egress), egress};
  checkOrdinaryPath(path.dirname(file));
  fs.mkdirSync(path.dirname(file), {recursive: true});
  checkOrdinaryPath(file);
  if (fs.existsSync(file)) throw new Error('Cleanup handoff already exists');
  saveIsolationState(file, file + '.pending', archive);
}

export function readCleanupHandoff(file) {
  try {
    checkOrdinaryPath(file);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    return {readError: error.code ?? error.name};
  }
}

export function mergeCleanupEgress(root, prior, archive, {requestedAt, finishedAt}) {
  const fail = reason => ({...prior, coverage: [...prior.coverage, {kind: 'sample-gap', at: finishedAt, reason}]});
  if (!archive || archive.readError) return fail(archive ? 'unreadable-cleanup-handoff' : 'missing-cleanup-handoff');
  const {startedAt, stopRequestedAt, stoppedAt, archivedAt, egress} = archive;
  if (archive.version !== 1 || archive.root !== root || !Array.isArray(egress?.samples) ||
      !Array.isArray(egress.violations) || !Array.isArray(egress.coverage) ||
      archive.sampleCount !== egress.samples.length || archive.sha256 !== archiveHash(egress) ||
      !prior.samples.length || !isDeepStrictEqual(egress.samples.slice(0, prior.samples.length), prior.samples)) {
    return fail('incomplete-cleanup-handoff');
  }
  const sampleTimes = egress.samples.map(row => row?.at);
  const frames = egress.samples.filter(row => Array.isArray(row?.processes) && Array.isArray(row.tcp));
  if (!frames.length || !sampleTimes.every((at, index) => Number.isFinite(at) && (!index || at >= sampleTimes[index - 1])) ||
      !egress.samples.every(row => Array.isArray(row.violations) && (row.coverage === undefined || Array.isArray(row.coverage)))) {
    return fail('invalid-cleanup-samples');
  }
  const last = frames.at(-1).at;
  const tail = egress.samples.at(-1);
  const tailCovered = tail.coverage?.some(row => row.kind === 'sampler-stop-tail') &&
    tail.at >= stopRequestedAt && tail.at - last <= 10_000;
  if (![requestedAt, startedAt, stopRequestedAt, stoppedAt, archivedAt, finishedAt].every(Number.isFinite) ||
      requestedAt > startedAt || startedAt > stopRequestedAt || stopRequestedAt > stoppedAt ||
      stoppedAt > archivedAt || archivedAt > finishedAt || frames[0].at > startedAt ||
      tail.at > stoppedAt || (last < stopRequestedAt && !tailCovered)) {
    return fail('cleanup-handoff-time-range');
  }
  const gaps = frames.flatMap((row, index) => {
    const milliseconds = index ? row.at - frames[index - 1].at : 0;
    return milliseconds > 10_000 ? [{kind: 'sample-gap', at: row.at, milliseconds}] : [];
  });
  const union = rows => [...new Map(rows.map(row => [JSON.stringify(row), row])).values()];
  return {...egress, violations: union([...prior.violations, ...egress.violations, ...egress.samples.flatMap(row => row.violations)]),
    coverage: union([...prior.coverage, ...egress.coverage, ...egress.samples.flatMap(row => row.coverage ?? []), ...gaps]),
    handoff: {startedAt, stopRequestedAt, stoppedAt, archivedAt, prefixSamples: prior.samples.length, sampleCount: egress.samples.length}};
}
