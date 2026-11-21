import {stripVTControlCharacters} from 'node:util';

export const TEXT_VERSION = 2;

const CANDIDATE_RANGES = [
  [0x0000, 0x0008],
  [0x000b, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x2029],
  [0x202a, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1107f, 0x1107f],
  [0x13430, 0x1343f],
  [0x16fe4, 0x16fe4],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff],
];

const CONTEXT_DEPENDENT_RANGES = [
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0xfe00, 0xfe02],
  [0xfe0e, 0xfe0f],
  [0x1107f, 0x1107f],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0xe0000, 0xe007f],
];

const PLACEHOLDER_PREFIX = /\[Pasted text #\d+/;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/gu;
const ECHO_NEEDLE_LENGTH = 12;

function inRanges(codePoint, ranges) {
  for (const [start, end] of ranges) {
    if (codePoint >= start && codePoint <= end) return true;
  }
  return false;
}

function isCandidateCodePoint(codePoint) {
  if (codePoint >= 0x20 && codePoint <= 0x7e) return false;
  return inRanges(codePoint, CANDIDATE_RANGES);
}

function isContextDependentCodePoint(codePoint) {
  return inRanges(codePoint, CONTEXT_DEPENDENT_RANGES);
}

function stripCodePoints(text, shouldDrop) {
  let result = '';
  for (const ch of text) {
    if (!shouldDrop(ch.codePointAt(0))) result += ch;
  }
  return result;
}

export function cleanPromptBody(text) {
  const sanitized = String(text)
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  return stripCodePoints(
    sanitized,
    codePoint => isCandidateCodePoint(codePoint) && !isContextDependentCodePoint(codePoint),
  );
}

export function normalizeForReceipt(text) {
  const noAnsi = stripVTControlCharacters(String(text));
  const unifiedNewlines = noAnsi.replace(/\r\n|\r/g, '\n');
  const expandedTabs = unifiedNewlines.replaceAll('\t', '    ');
  const stripped = stripCodePoints(expandedTabs, isCandidateCodePoint);
  const composed = stripped.normalize('NFC');
  return composed.trimEnd();
}

export function echoNeedle(body) {
  const cleaned = cleanPromptBody(body);
  const chars = cleaned.match(LETTER_OR_NUMBER);
  if (!chars || chars.length === 0) return null;
  return chars.slice(-ECHO_NEEDLE_LENGTH).join('');
}

export function pasteEchoSeen(lines, needle) {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const cleanedLines = lines.map(line => stripVTControlCharacters(String(line)));
  let lastPromptIndex = -1;
  for (let index = cleanedLines.length - 1; index >= 0; index--) {
    if (cleanedLines[index].includes('❯')) {
      lastPromptIndex = index;
      break;
    }
  }
  if (lastPromptIndex === -1) return null;
  const promptLine = cleanedLines[lastPromptIndex];
  const afterPrompt = promptLine.slice(promptLine.indexOf('❯') + 1);
  const visibleSegment = [afterPrompt, ...cleanedLines.slice(lastPromptIndex + 1)];
  if (visibleSegment.some(line => PLACEHOLDER_PREFIX.test(line))) return 'placeholder';
  if (typeof needle !== 'string' || needle.length === 0) return null;
  const alnum = (visibleSegment.join('').match(LETTER_OR_NUMBER) ?? []).join('');
  return alnum.includes(needle) ? 'needle' : null;
}
