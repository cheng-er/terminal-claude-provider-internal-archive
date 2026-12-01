import {mkdir, mkdtemp, rename, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  absoluteRoot, checkedDirectory, digest, failure, isDigest, isId, isObject,
  MAX_INDEX_BYTES, MAX_TRANSCRIPT_BYTES, objectRef, parseJson, readBounded,
} from './files.mjs';
import {validateTranscript} from './transcript.mjs';

const identityKeys = ['agentId', 'acpSessionId', 'terminalId', 'runId', 'claudeSessionId'];
const uniqueKeys = ['agentId', 'acpSessionId', 'runId', 'claudeSessionId'];
const maxEntries = 2048;
const maxArchiveBytes = 512 * 1024 * 1024;
const integrityErrors = new Set(['ENOENT', 'ENOTDIR', 'FILE_TYPE', 'REPARSE_POINT', 'FILE_TOO_LARGE', 'FILE_CHANGED']);
const acceptedReadErrors = new Set(['UNSAFE_REFERENCE', 'REPARSE_POINT', 'FILE_TYPE', 'FILE_TOO_LARGE', 'FILE_CHANGED']);
const transcriptErrors = new Set(['INVALID_TRANSCRIPT', 'TRANSCRIPT_IDENTITY_CONFLICT', 'TRANSCRIPT_IDENTITY_MISSING', 'TOO_MANY_ROWS']);
const exitCodes = {
  INVALID_ARGUMENTS: 2, INVALID_ROOT: 2, INVALID_SOURCE_DIGEST: 2, OVERLAPPING_ROOTS: 2,
  INVALID_MANIFEST: 3, SOURCE_DIGEST_MISMATCH: 3,
  INVALID_INDEX: 4, ARCHIVE_CONFLICT: 4, ARCHIVE_DIGEST_MISMATCH: 4,
};

const hasIdentity = row => isObject(row) && identityKeys.every(key => isId(row[key]));
const matchingIdentity = (a, b) => identityKeys.every(key => a[key] === b[key]);
const archiveConflict = reason => Object.assign(failure('ARCHIVE_CONFLICT'), {reason});
const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
};

function classify(entry, counts) {
  if (!isObject(entry) || !isId(entry.id)) return 'INVALID_ENTRY';
  const {binding, managed, run, owner} = entry;
  if (counts.get('id:' + entry.id) > 1 || uniqueKeys.some(key => isId(binding?.[key]) && counts.get(key + ':' + binding[key]) > 1)) {
    return 'DUPLICATE_IDENTITY';
  }
  if (!hasIdentity(binding) || !hasIdentity(run) || !hasIdentity(owner) || !Object.hasOwn(entry, 'managed') ||
      typeof binding.managed !== 'boolean' || typeof binding.archived !== 'boolean' ||
      typeof run.ended !== 'boolean' || typeof owner.active !== 'boolean') return 'INCOMPLETE_EVIDENCE';
  if (!matchingIdentity(binding, run)) return 'RUN_IDENTITY_CONFLICT';
  if (!matchingIdentity(binding, owner)) return 'OWNER_IDENTITY_CONFLICT';
  if (binding.managed) return hasIdentity(managed) && matchingIdentity(binding, managed) ? 'MANAGED_ENTRY' : 'MANAGED_IDENTITY_CONFLICT';
  if (managed !== null) return 'MANAGED_IDENTITY_CONFLICT';
  return owner.active || !binding.archived || !run.ended ? 'ACTIVE_ENTRY' : null;
}

function identityCounts(entries) {
  const counts = new Map();
  const add = (key, value) => { if (isId(value)) counts.set(key + ':' + value, (counts.get(key + ':' + value) ?? 0) + 1); };
  for (const entry of entries) {
    add('id', entry?.id);
    for (const key of uniqueKeys) add(key, entry?.binding?.[key]);
  }
  return counts;
}

function summarize(entry) {
  const id = isId(entry?.id) ? entry.id : null;
  const title = typeof entry?.title === 'string' ? entry.title.trim().slice(0, 200).toWellFormed() : '';
  const time = typeof entry?.time === 'string' && entry.time.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(entry.time)
    ? Date.parse(entry.time) : NaN;
  return {id, title: title || id, time: Number.isFinite(time) ? new Date(time).toISOString() : null};
}

const frozenReadError = error => { if (integrityErrors.has(error.code)) error.archiveIntegrity = true; return error; };
const readFrozen = (root, ref, limit) => readBounded(root, ref, limit).catch(error => { throw frozenReadError(error); });

async function existingIndex(root) {
  try { await checkedDirectory(root); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw frozenReadError(error);
  }
  return readFrozen(root, 'index.json', MAX_INDEX_BYTES);
}

async function verifyMatchedArchive(root, existingBytes, indexBytes, reason, sourceDigest, objects) {
  if (!existingBytes.equals(indexBytes)) throw archiveConflict(reason);
  if (digest(await readFrozen(root, 'manifest.json', MAX_INDEX_BYTES)) !== sourceDigest) throw failure('ARCHIVE_DIGEST_MISMATCH');
  for (const sha256 of objects) {
    if (digest(await readFrozen(root, objectRef(sha256), MAX_TRANSCRIPT_BYTES)) !== sha256) throw failure('ARCHIVE_DIGEST_MISMATCH');
  }
}

async function inspectTranscript(source, entry) {
  const {transcript} = entry;
  let bytes;
  try {
    if (typeof transcript?.ref !== 'string' || !transcript.ref.endsWith('.jsonl')) throw failure('UNSAFE_REFERENCE');
    bytes = await readBounded(source, transcript.ref, MAX_TRANSCRIPT_BYTES);
  } catch (error) {
    const reason = acceptedReadErrors.has(error.code) ? error.code
      : error.code === 'ENOENT' ? 'MISSING_TRANSCRIPT'
      : (error.code === 'EACCES' || error.code === 'EPERM') ? 'UNREADABLE_TRANSCRIPT' : null;
    if (!reason) throw error;
    return {reason, sha256: null};
  }
  const sha256 = digest(bytes);
  if (!isDigest(transcript.sha256)) return {reason: 'INCOMPLETE_EVIDENCE', sha256};
  if (sha256 !== transcript.sha256) return {reason: 'SOURCE_DIGEST_MISMATCH', sha256};
  try { validateTranscript(bytes, entry.binding.claudeSessionId); }
  catch (error) { if (!transcriptErrors.has(error.code)) throw error; return {reason: error.code, sha256}; }
  return {bytes, sha256};
}

export async function freezeLegacyHistory({sourceRoot, archiveParent, sourceDigest}) {
  const source = absoluteRoot(sourceRoot), parent = absoluteRoot(archiveParent);
  const root = path.join(parent, 'legacy-history');
  if (!isDigest(sourceDigest)) throw failure('INVALID_SOURCE_DIGEST');
  if (inside(source, root) || inside(root, source)) throw failure('OVERLAPPING_ROOTS');
  await checkedDirectory(parent);
  const manifestBytes = await readBounded(source, 'manifest.json', MAX_INDEX_BYTES);
  if (digest(manifestBytes) !== sourceDigest) throw failure('SOURCE_DIGEST_MISMATCH');
  const manifest = parseJson(manifestBytes, 'INVALID_MANIFEST');
  if (manifest?.v !== 1 || !Array.isArray(manifest.entries) || manifest.entries.length > maxEntries) throw failure('INVALID_MANIFEST');
  const existing = await existingIndex(root);
  if (existing && parseJson(existing, 'INVALID_INDEX')?.sourceDigest !== sourceDigest) throw archiveConflict('SOURCE_MANIFEST_CHANGED');
  const index = {v: 1, sourceDigest, entries: [], quarantine: []};
  const counts = identityCounts(manifest.entries);
  const objects = new Set();
  let totalBytes = 0, published = false;
  const stage = existing ? null : await mkdtemp(path.join(parent, '.legacy-history-'));
  try {
    if (stage) {
      await mkdir(path.join(stage, 'objects'));
      await writeFile(path.join(stage, 'manifest.json'), manifestBytes, {flag: 'wx'});
    }
    for (const [row, entry] of manifest.entries.entries()) {
      const summary = summarize(entry);
      const classification = classify(entry, counts);
      if (classification) { index.quarantine.push({row, ...summary, reason: classification, sha256: null}); continue; }
      const {bytes, reason, sha256} = await inspectTranscript(source, entry);
      if (reason) { index.quarantine.push({row, ...summary, reason, sha256}); continue; }
      if (!objects.has(sha256)) {
        totalBytes += bytes.length;
        if (totalBytes > maxArchiveBytes) throw failure('ARCHIVE_TOO_LARGE');
        if (stage) await writeFile(path.join(stage, objectRef(sha256)), bytes, {flag: 'wx'});
        objects.add(sha256);
      }
      const identity = Object.fromEntries(identityKeys.map(key => [key, entry.binding[key]]));
      index.entries.push({...summary, ...identity, sha256});
    }
    const indexBytes = Buffer.from(JSON.stringify(index, null, 2) + '\n');
    if (indexBytes.length > MAX_INDEX_BYTES) throw failure('INDEX_TOO_LARGE');
    const result = {...index, indexDigest: digest(indexBytes)};
    if (existing) {
      await verifyMatchedArchive(root, existing, indexBytes, 'SOURCE_RECORDS_CHANGED', sourceDigest, objects);
      return result;
    }
    await writeFile(path.join(stage, 'index.json'), indexBytes, {flag: 'wx'});
    await checkedDirectory(parent);
    try {
      await rename(stage, root);
      published = true;
    } catch (error) {
      if (['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) {
        const winner = await existingIndex(root);
        if (winner) {
          await verifyMatchedArchive(root, winner, indexBytes, 'CONCURRENT_ARCHIVE_DIFFERS', sourceDigest, objects);
          return result;
        }
      }
      throw error;
    }
    return result;
  } finally {
    if (stage && !published) await rm(stage, {recursive: true, force: true});
  }
}

function parseArgs(args) {
  const names = new Map([['--source-root', 'sourceRoot'], ['--archive-parent', 'archiveParent'], ['--source-digest', 'sourceDigest']]);
  if (args.length !== names.size * 2) throw failure('INVALID_ARGUMENTS');
  const input = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = names.get(args[i]);
    if (!key || Object.hasOwn(input, key)) throw failure('INVALID_ARGUMENTS');
    input[key] = args[i + 1];
  }
  return input;
}

if (import.meta.main ?? (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  try { await freezeLegacyHistory(parseArgs(process.argv.slice(2))); }
  catch (error) { process.exitCode = exitCodes[error.code] ?? (error.archiveIntegrity === true ? 4 : 1); }
}
