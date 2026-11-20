import {
  absoluteRoot, digest, failure, isDigest, isId, isObject,
  MAX_INDEX_BYTES, MAX_TRANSCRIPT_BYTES, objectRef, parseJson, readBounded,
} from './files.mjs';
import { MAX_ROWS, PAGE_SIZE, transcriptPage } from './transcript.mjs';

export function createLegacyHistoryReader({ archiveRoot, indexDigest }) {
  const root = absoluteRoot(archiveRoot);
  if (!isDigest(indexDigest)) throw failure('INVALID_INDEX_DIGEST');

  return async function readLegacyHistory(request) {
    if (!isObject(request) || Reflect.ownKeys(request).length !== 2 ||
        !Object.hasOwn(request, 'id') || !Object.hasOwn(request, 'cursor') || !isId(request.id)) {
      throw failure('INVALID_REQUEST');
    }
    const { id, cursor } = request;
    if (cursor !== null && (!Number.isSafeInteger(cursor) || cursor <= 0 ||
        cursor >= MAX_ROWS || cursor % PAGE_SIZE !== 0)) throw failure('INVALID_CURSOR');

    const indexBytes = await readBounded(root, 'index.json', MAX_INDEX_BYTES);
    if (digest(indexBytes) !== indexDigest) throw failure('INDEX_DIGEST_MISMATCH');
    const index = parseJson(indexBytes, 'INVALID_INDEX');
    if (index?.v !== 1 || !Array.isArray(index.entries)) throw failure('INVALID_INDEX');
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
