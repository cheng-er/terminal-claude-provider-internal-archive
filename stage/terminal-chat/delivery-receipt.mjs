import {buildPromptText} from './attachments.mjs';
import {localCommand} from './local-command.mjs';
import {userContentText} from './pasted-content.mjs';
import {normalizeForReceipt, TEXT_VERSION} from './prompt-text.mjs';

export const EXACT_RECEIPT = 3;
const WRAPPED_RECEIPT = 2;
const MISSING_ZWSP_RECEIPT = 1;
export const NORMALIZED_RECEIPT = 1;
const wrapOpen = '<pasted_content id="';
const internalText = /^\s*<(?:local-command(?:-[\w-]+)?|command-name|command-message|command-args|system-reminder|artifact-content|paseo-system|teammate-message|task-notification|notification|bash-[\w-]+|user-prompt-submit-hook)[\s>]|^\s*\[Request interrupted/i;

function unwrapReceipt(text) {
  const framed = text.startsWith('\n\n' + wrapOpen) && text.endsWith('\n');
  const candidate = framed ? text.slice(2, -1) : text;
  if (!candidate.startsWith(wrapOpen)) return null;

  const match = /^<pasted_content id="([^"\n]+)">\n([\s\S]*)\n<\/pasted_content id="\1">(?![\s\S])/.exec(candidate);
  if (!match || /<\/?pasted_content(?=[\s/>])/.test(match[2])) return null;
  return match[2];
}

export const isEnqueueReceipt = record => record.type === 'queue-operation' && record.operation === 'enqueue';

function validContent(content) {
  return typeof content === 'string' || Array.isArray(content) && content.every(block =>
    block && typeof block.type === 'string' && (block.type !== 'text' || typeof block.text === 'string'));
}

export function transcriptReceipt(record) {
  const content = record.message?.content ?? record.content;
  if (record.type === 'system' && record.subtype === 'local_command') {
    if (!validContent(content)) return null;
    const command = localCommand(record);
    return command && {raw: command.text};
  }

  const human = !record.isMeta && !record.isCompactSummary &&
    (!Object.hasOwn(record, 'origin') || record.origin?.kind === 'human');
  let raw, hasUserText;
  if (isEnqueueReceipt(record)) {
    raw = record.content;
    hasUserText = human;
  } else if (record.type === 'attachment' && record.attachment?.type === 'queued_command' &&
      record.attachment.origin?.kind === 'human') {
    raw = record.attachment.prompt;
    hasUserText = human;
  } else if (record.type === 'user') {
    if (!validContent(content) || record.message?.role != null && record.message.role !== 'user') return null;
    raw = userContentText(content, false);
    hasUserText = human && (!Array.isArray(content) || content.some(block => block.type === 'text') &&
      !content.some(block => block.type === 'tool_result'));
  }
  if (typeof raw !== 'string') return null;

  const decoded = unwrapReceipt(raw);
  hasUserText = hasUserText && !internalText.test(raw) && (decoded === null || !internalText.test(decoded));
  // Legacy user command tags alone cannot establish command provenance.
  return {raw, decoded, hasUserText};
}

function losesZeroWidthSpace(expected, observed) {
  if (observed == null || !expected.includes('\u200B') || observed.includes('\u200B')) return false;
  const key = expected.replace(/\u200B/g, '');
  return /\S/u.test(key) && !/^\s*\//.test(key) && key === observed.replace(/\u200B/g, '');
}

export function deliveryReceiptRank(entry, receipt) {
  if (receipt.raw === entry.body) return EXACT_RECEIPT;
  if (!receipt.hasUserText) return 0;
  if (receipt.decoded === entry.body) return WRAPPED_RECEIPT;
  if (entry.textVersion === TEXT_VERSION) {
    if (/^\s*\//.test(entry.body)) return 0;
    let expected = entry.body;
    let observed = [receipt.raw, receipt.decoded].filter(text => typeof text === 'string');
    if (entry.image || entry.attachmentPaths?.length) {
      if (!Array.isArray(entry.attachmentPaths) || !entry.attachmentPaths.length) return 0;
      const suffix = '\n' + buildPromptText('', entry.attachmentPaths);
      if (!expected.endsWith(suffix)) return 0;
      expected = expected.slice(0, -suffix.length);
      observed = observed.filter(text => text.endsWith(suffix)).map(text => text.slice(0, -suffix.length));
    }
    const target = normalizeForReceipt(expected);
    if (!/\S/u.test(target) || /^\s*\//.test(target)) return 0;
    return observed.some(text => normalizeForReceipt(text) === target) ? NORMALIZED_RECEIPT : 0;
  }
  if (entry.human !== true || !entry.body.includes('\u200B') || /^\s*\//.test(entry.body)) return 0;

  let expected = entry.body;
  let observed = [receipt.raw, receipt.decoded];
  if (entry.image || entry.attachmentPaths?.length) {
    if (!Array.isArray(entry.attachmentPaths) || !entry.attachmentPaths.length) return 0;
    const suffix = '\n' + buildPromptText('', entry.attachmentPaths);
    if (!expected.endsWith(suffix)) return 0;
    expected = expected.slice(0, -suffix.length);
    observed = observed.filter(text => text?.endsWith(suffix)).map(text => text.slice(0, -suffix.length));
  }
  return observed.some(text => losesZeroWidthSpace(expected, text)) ? MISSING_ZWSP_RECEIPT : 0;
}
