import {buildPromptText} from './attachments.mjs';
import {localCommand} from './local-command.mjs';
import {userContentText} from './pasted-content.mjs';

export const EXACT_RECEIPT = 3;
const WRAPPED_RECEIPT = 2;
const MISSING_ZWSP_RECEIPT = 1;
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

export function transcriptReceipt(record) {
  const enqueue = record.type === 'queue-operation' && record.operation === 'enqueue';
  const systemCommand = localCommand(record);
  if (systemCommand) return {raw: systemCommand.text};

  const human = !record.isMeta && !record.isCompactSummary &&
    (!Object.hasOwn(record, 'origin') || record.origin?.kind === 'human');
  let raw, hasUserText;
  if (enqueue) {
    raw = record.content;
    hasUserText = human;
  } else if (record.type === 'attachment' && record.attachment?.type === 'queued_command' &&
      record.attachment.origin?.kind === 'human') {
    raw = record.attachment.prompt;
    hasUserText = human;
  } else if (record.type === 'user') {
    const content = record.message?.content ?? record.content;
    if (typeof content !== 'string' && !Array.isArray(content)) return null;
    if (Array.isArray(content) && content.some(block => block == null)) return null;
    raw = userContentText(content, false);
    hasUserText = human && (!record.message?.role || record.message.role === 'user') &&
      (!Array.isArray(content) || content.some(block => block?.type === 'text' && typeof block.text === 'string') &&
        !content.some(block => block.type === 'tool_result' || block.type === 'text' && typeof block.text !== 'string'));
  }
  if (typeof raw !== 'string') return null;

  const decoded = unwrapReceipt(raw);
  hasUserText = hasUserText && !internalText.test(raw) && (decoded === null || !internalText.test(decoded));
  // Legacy user command tags alone cannot establish command provenance.
  return {raw, decoded, hasUserText, enqueue};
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
