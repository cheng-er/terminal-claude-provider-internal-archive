import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  absoluteRoot, digest, failure, isDigest, isId, isObject,
  MAX_INDEX_BYTES, MAX_TRANSCRIPT_BYTES, objectRef, parseJson, readBounded,
} from './files.mjs';
import { MAX_ROWS, PAGE_SIZE, transcriptPage } from './transcript.mjs';

function createIndexLoader(root, indexDigest) {
  if (!isDigest(indexDigest)) throw failure('INVALID_INDEX_DIGEST');
  return async function loadIndex() {
    const bytes = await readBounded(root, 'index.json', MAX_INDEX_BYTES);
    if (digest(bytes) !== indexDigest) throw failure('INDEX_DIGEST_MISMATCH');
    const index = parseJson(bytes, 'INVALID_INDEX');
    if (index?.v !== 1 || !Array.isArray(index.entries) || !Array.isArray(index.quarantine)) {
      throw failure('INVALID_INDEX');
    }
    return index;
  };
}

function hasExactKeys(request, keys) {
  return isObject(request) && Reflect.ownKeys(request).length === keys.length &&
    keys.every(key => Object.hasOwn(request, key));
}

export function createLegacyHistoryReader({ archiveRoot, indexDigest }) {
  const root = absoluteRoot(archiveRoot);
  const loadIndex = createIndexLoader(root, indexDigest);

  return async function readLegacyHistory(request) {
    if (!hasExactKeys(request, ['id', 'cursor']) || !isId(request.id)) {
      throw failure('INVALID_REQUEST');
    }
    const { id, cursor } = request;
    if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor <= 0 ||
        cursor >= MAX_ROWS || cursor % PAGE_SIZE !== 0)) throw failure('INVALID_CURSOR');

    const index = await loadIndex();
    const matches = index.entries.filter(entry => entry?.id === id);
    if (matches.length === 0) throw failure('ENTRY_NOT_FOUND');
    const [entry] = matches;
    if (matches.length !== 1 || !isId(entry.claudeSessionId) || !isDigest(entry.sha256)) {
      throw failure('INVALID_INDEX');
    }
    const bytes = await readBounded(root, objectRef(entry.sha256), MAX_TRANSCRIPT_BYTES);
    if (digest(bytes) !== entry.sha256) throw failure('ARCHIVE_DIGEST_MISMATCH');
    return { id, ...transcriptPage(bytes, entry.claudeSessionId, cursor ?? 0) };
  };
}

export function createLegacyHistoryLister({ archiveRoot, indexDigest }) {
  const loadIndex = createIndexLoader(absoluteRoot(archiveRoot), indexDigest);
  const key = randomBytes(32);
  const signature = (offset, limit) => createHmac('sha256', key)
    .update(indexDigest + ':' + limit + ':' + offset).digest();

  return async function listLegacyHistory(request) {
    if (!hasExactKeys(request, ['cursor', 'limit'])) throw failure('INVALID_REQUEST');
    const { cursor, limit } = request;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > PAGE_SIZE) throw failure('INVALID_LIMIT');
    let offset = 0;
    if (cursor !== null) {
      const token = typeof cursor === 'string' && cursor.length <= 69 &&
        /^([1-9][0-9]{0,3})\.([a-f0-9]{64})$/.exec(cursor);
      if (!token || token[0] !== cursor) throw failure('INVALID_CURSOR');
      offset = Number(token[1]);
      if (offset % limit !== 0 ||
          !timingSafeEqual(signature(offset, limit), Buffer.from(token[2], 'hex'))) {
        throw failure('INVALID_CURSOR');
      }
    }

    const index = await loadIndex();
    const readableCount = index.entries.length;
    const total = readableCount + index.quarantine.length;
    if (offset !== 0 && offset >= total) throw failure('INVALID_CURSOR');
    const end = Math.min(offset + limit, total);
    const entries = [];
    for (let position = offset; position < end; position++) {
      const readable = position < readableCount;
      const row = readable ? index.entries[position] : index.quarantine[position - readableCount];
      const { id, title = id, time = null } = row;
      const status = readable ? { kind: 'readable' } : { kind: 'quarantined', reason: row.reason };
      entries.push({ id, title, time, status });
    }
    return {
      entries,
      nextCursor: end < total ? end + '.' + signature(end, limit).toString('hex') : null,
    };
  };
}
