import { decode, failure, isObject } from './files.mjs';

export const PAGE_SIZE = 50;
export const MAX_ROWS = 100_000;
const MAX_TEXT_LENGTH = 8192;

export function transcriptPage(bytes, claudeSessionId, cursor) {
  let count = 0;
  let matchingSession = false;
  const rows = [];
  let source;
  try {
    source = decode(bytes);
  } catch {
    throw failure('INVALID_TRANSCRIPT');
  }
  for (const line of source.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      throw failure('INVALID_TRANSCRIPT');
    }
    if (!isObject(record) || typeof record.type !== 'string') throw failure('INVALID_TRANSCRIPT');
    const dialogue = record.type === 'user' || record.type === 'assistant';
    if (dialogue || Object.hasOwn(record, 'sessionId')) {
      if (record.sessionId !== claudeSessionId) throw failure('TRANSCRIPT_IDENTITY_CONFLICT');
      matchingSession = true;
    }
    if (!dialogue) continue;
    const content = record.message?.content;
    if (typeof content !== 'string' && !Array.isArray(content)) throw failure('INVALID_TRANSCRIPT');
    const text = typeof content === 'string' ? content :
      content.filter(block => block?.type === 'text' && typeof block.text === 'string')
        .map(block => block.text).join('\n');
    if (!text) continue;
    if (count >= cursor && count < cursor + PAGE_SIZE) {
      rows.push({ role: record.type, text: text.slice(0, MAX_TEXT_LENGTH) });
    }
    if (++count > MAX_ROWS) throw failure('TOO_MANY_ROWS');
  }
  if (!matchingSession) throw failure('TRANSCRIPT_IDENTITY_MISSING');
  if (cursor !== 0 && cursor >= count) throw failure('INVALID_CURSOR');
  return { rows, nextCursor: cursor + PAGE_SIZE < count ? cursor + PAGE_SIZE : null };
}
