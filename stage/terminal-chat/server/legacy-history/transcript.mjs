import { decode, failure, isObject } from './files.mjs';

const MAX_ROWS = 100_000;

export function validateTranscript(bytes, claudeSessionId) {
  let count = 0;
  let matchingSession = false;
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
    if (++count > MAX_ROWS) throw failure('TOO_MANY_ROWS');
  }
  if (!matchingSession) throw failure('TRANSCRIPT_IDENTITY_MISSING');
}
