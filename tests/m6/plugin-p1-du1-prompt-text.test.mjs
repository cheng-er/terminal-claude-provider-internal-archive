import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {buildPromptText} from '../../stage/terminal-chat/attachments.mjs';
import {sanitize} from '../../stage/terminal-chat/delivery.mjs';
import * as receiptModule from '../../stage/terminal-chat/delivery-receipt.mjs';
import {hookSettings, registrationCommand} from '../../stage/terminal-chat/hook-settings.mjs';

const fixtureDir = path.resolve(import.meta.dirname, '../fixtures/du1');
const vectors = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'vectors.json'), 'utf8'));
const stripResult = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'strip-result.json'), 'utf8'));
const contextVectors = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'vectors-context.json'), 'utf8'));
const contextResult = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'strip-context-result.json'), 'utf8'));

const loadPromptText = () => import('../../stage/terminal-chat/prompt-text.mjs');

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

const isContextDependent = cp => CONTEXT_DEPENDENT_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
const parseCp = label => Number.parseInt(label.slice(2), 16);

test('DU1-01: exports TEXT_VERSION=2 and NORMALIZED_RECEIPT=1 alongside EXACT_RECEIPT=3', async () => {
  const mod = await loadPromptText();
  assert.equal(mod.TEXT_VERSION, 2);
  assert.equal(typeof mod.cleanPromptBody, 'function');
  assert.equal(typeof mod.normalizeForReceipt, 'function');
  assert.equal(typeof mod.echoNeedle, 'function');
  assert.equal(typeof mod.pasteEchoSeen, 'function');
  assert.equal(receiptModule.EXACT_RECEIPT, 3);
  assert.equal(receiptModule.NORMALIZED_RECEIPT, 1);
});

test('DU1-02: cleanPromptBody matches delivery.mjs sanitize on inputs without unconditional-delete codepoints', async () => {
  const {cleanPromptBody} = await loadPromptText();
  const samples = [
    'a\r\nb\x1b[201~\x00\t\x7f',
    'a\x03\r\n中',
    'a\r\nb\rc\td',
    'hello',
    '中文',
    '😀',
    'a\r\n中\n😀',
    '',
    12345,
    'x\x00\x01\x08\x0b\x0c\x0e\x1f\x7f\x80\x85\x9fy',
    'keep\t\n spaces',
    'line1\rline2\r\nline3\n',
    '<paseo-system version="1" kind="user-message" message-id="u1">\n&lt;x&gt;\n</paseo-system>',
  ];
  for (const sample of samples) {
    assert.equal(cleanPromptBody(sample), sanitize(sample), JSON.stringify(sample));
  }
});

test('DU1-03: cleanPromptBody deletes unconditional-delete codepoints across all 408 ASCII vectors and extra ranges', async () => {
  const {cleanPromptBody} = await loadPromptText();
  assert.equal(vectors.length, 408);
  assert.equal(stripResult.length, 408);
  assert.ok(stripResult.every(row => row.removed === true));

  const expectedDeleted = vectors.filter(v => !isContextDependent(parseCp(v.cp))).map(v => v.cp);
  const actualDeleted = vectors.filter(v => cleanPromptBody(v.text) === 'prefixsuffix').map(v => v.cp);
  assert.equal(expectedDeleted.length, 267);
  assert.deepEqual(actualDeleted, expectedDeleted);

  const extraUnconditional = [
    0x2028, 0x2029,
    0x2061, 0x2065, 0x206a, 0x206f,
    0xfff0, 0xfffb,
    0x16fe4,
    0x1d173, 0x1d17a,
    0xe0080, 0xe0fff,
  ];
  for (const cp of extraUnconditional) {
    const ch = String.fromCodePoint(cp);
    assert.equal(cleanPromptBody('pre' + ch + 'post'), 'prepost', 'U+' + cp.toString(16).toUpperCase());
  }
});

test('DU1-04: cleanPromptBody keeps context-dependent codepoints across all 408 ASCII vectors and extra ranges', async () => {
  const {cleanPromptBody} = await loadPromptText();
  const expectedKept = vectors.filter(v => isContextDependent(parseCp(v.cp))).map(v => v.cp);
  const actualKept = vectors.filter(v => cleanPromptBody(v.text) === v.text).map(v => v.cp);
  assert.equal(expectedKept.length, 141);
  assert.deepEqual(actualKept, expectedKept);

  const extraContext = [
    0x17b4, 0x17b5,
    0x180b, 0x180c, 0x180d, 0x180f,
    0x1107f,
    0x13430, 0x1343f,
    0x1bca0, 0x1bca3,
  ];
  for (const cp of extraContext) {
    const ch = String.fromCodePoint(cp);
    assert.equal(cleanPromptBody('pre' + ch + 'post'), 'pre' + ch + 'post', 'U+' + cp.toString(16).toUpperCase());
  }
});

test('DU1-05: cleanPromptBody preserves real-world context-dependent examples byte-for-byte', async () => {
  const {cleanPromptBody} = await loadPromptText();
  const names = [
    'persian-zwnj',
    'emoji-zwj-family',
    'emoji-zwj-rainbow-flag',
    'heart-vs16',
    'keycap-1',
    'england-flag-tags',
  ];
  const byName = new Map(contextVectors.map(row => [row.name, row.text]));
  for (const name of names) {
    const input = byName.get(name);
    assert.equal(typeof input, 'string', name);
    const cleaned = cleanPromptBody(input);
    assert.equal(cleaned, input, name);
    assert.ok(Buffer.from(cleaned, 'utf8').equals(Buffer.from(input, 'utf8')), name);
  }
});

test('DU1-06: normalizeForReceipt aligns all 429 CLI probe vectors with recorded CLI outputs', async () => {
  const {normalizeForReceipt} = await loadPromptText();
  const resultByCp = new Map(stripResult.map(row => [row.cp, row.removed]));
  for (const row of vectors) {
    const cliOutput = resultByCp.get(row.cp) ? 'prefixsuffix' : row.text;
    assert.equal(normalizeForReceipt(cliOutput), normalizeForReceipt(row.text), row.cp);
  }
  const contextByName = new Map(contextResult.map(row => [row.name, row]));
  assert.equal(contextVectors.length, 21);
  for (const row of contextVectors) {
    const recorded = contextByName.get(row.name);
    assert.ok(recorded, row.name);
    const cliOutput = Buffer.from(recorded.outputHex, 'hex').toString('utf8');
    assert.equal(normalizeForReceipt(cliOutput), normalizeForReceipt(row.text), row.name);
  }
});

test('DU1-07: normalizeForReceipt step 1 strips ANSI escape sequences', async () => {
  const {normalizeForReceipt, TEXT_VERSION} = await loadPromptText();
  assert.equal(normalizeForReceipt('\x1b[31mhello\x1b[0m'), 'hello');
  assert.equal(normalizeForReceipt('\x1b]0;title\x07body'), 'body');
  assert.equal(normalizeForReceipt('\x1b[?2004hhi\x1b[?2004l'), 'hi');
  const rank = receiptModule.deliveryReceiptRank(
    {textVersion: TEXT_VERSION, body: '\x1b[32mgreen\x1b[0m'},
    {raw: 'green', decoded: null, hasUserText: true},
  );
  assert.equal(rank, receiptModule.NORMALIZED_RECEIPT);
});

test('DU1-08: normalizeForReceipt step 2 normalizes CRLF and lone CR to LF', async () => {
  const {normalizeForReceipt, TEXT_VERSION} = await loadPromptText();
  assert.equal(normalizeForReceipt('a\r\nb'), 'a\nb');
  assert.equal(normalizeForReceipt('a\rb'), 'a\nb');
  for (const body of ['a\r\nb', 'a\rb']) {
    const rank = receiptModule.deliveryReceiptRank(
      {textVersion: TEXT_VERSION, body},
      {raw: 'a\nb', decoded: null, hasUserText: true},
    );
    assert.equal(rank, receiptModule.NORMALIZED_RECEIPT, JSON.stringify(body));
  }
});

test('DU1-09: normalizeForReceipt step 3 expands TAB to four spaces', async () => {
  const {normalizeForReceipt, TEXT_VERSION} = await loadPromptText();
  assert.equal(normalizeForReceipt('a\tb'), 'a    b');
  const rank = receiptModule.deliveryReceiptRank(
    {textVersion: TEXT_VERSION, body: 'col1\tcol2'},
    {raw: 'col1    col2', decoded: null, hasUserText: true},
  );
  assert.equal(rank, receiptModule.NORMALIZED_RECEIPT);
});

test('DU1-10: normalizeForReceipt step 4 strips all candidate-table codepoints', async () => {
  const {normalizeForReceipt, TEXT_VERSION} = await loadPromptText();
  assert.equal(normalizeForReceipt('a\u00adb\u200bc\u200cd\u200de\u202ef\ufeffg\u2028h\u2029i'), 'abcdefghi');
  const rank = receiptModule.deliveryReceiptRank(
    {textVersion: TEXT_VERSION, body: 'hello\u200Bworld\u200D'},
    {raw: 'helloworld', decoded: null, hasUserText: true},
  );
  assert.equal(rank, receiptModule.NORMALIZED_RECEIPT);
});

test('DU1-11: normalizeForReceipt step 5 applies NFC normalization', async () => {
  const {normalizeForReceipt, TEXT_VERSION} = await loadPromptText();
  assert.equal(normalizeForReceipt('e\u0301'), '\u00e9');
  assert.equal(normalizeForReceipt('e\u200B\u0301'), '\u00e9');
  const rank = receiptModule.deliveryReceiptRank(
    {textVersion: TEXT_VERSION, body: 'cafe\u0301'},
    {raw: 'caf\u00e9', decoded: null, hasUserText: true},
  );
  assert.equal(rank, receiptModule.NORMALIZED_RECEIPT);
});

test('DU1-12: normalizeForReceipt step 6 trims trailing whitespace only', async () => {
  const {normalizeForReceipt, TEXT_VERSION} = await loadPromptText();
  assert.equal(normalizeForReceipt('  hello   \n  '), '  hello');
  const rank = receiptModule.deliveryReceiptRank(
    {textVersion: TEXT_VERSION, body: 'hello   \n'},
    {raw: 'hello', decoded: null, hasUserText: true},
  );
  assert.equal(rank, receiptModule.NORMALIZED_RECEIPT);
});

test('DU1-13: deliveryReceiptRank v2 handles exact, wrapped, normalized, slash, no-user-text, null decoded, and attachments', async () => {
  const {TEXT_VERSION} = await loadPromptText();
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'exact'}, {raw: 'exact', decoded: null, hasUserText: false}),
    receiptModule.EXACT_RECEIPT,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'hello  '}, {raw: 'hello', decoded: null, hasUserText: false}),
    0,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'wrapped'}, {raw: '<pasted>', decoded: 'wrapped', hasUserText: true}),
    2,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'a\tb'}, {raw: '<pasted>', decoded: 'a    b', hasUserText: true}),
    receiptModule.NORMALIZED_RECEIPT,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, human: false, body: '【通知】\na\tb'}, {raw: '【通知】\na    b', decoded: null, hasUserText: true}),
    receiptModule.NORMALIZED_RECEIPT,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: '/compact'}, {raw: '/compact', decoded: null, hasUserText: true}),
    receiptModule.EXACT_RECEIPT,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: '/compact  '}, {raw: '/compact', decoded: null, hasUserText: true}),
    0,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: '  /clear\t'}, {raw: '  /clear', decoded: null, hasUserText: true}),
    0,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'null'}, {raw: 'other', decoded: null, hasUserText: true}),
    0,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'different'}, {raw: 'other', decoded: null, hasUserText: true}),
    0,
  );

  const attachmentPaths = ['D:\\tmp\\a.png', 'D:\\tmp\\b.png'];
  const suffix = '\n' + buildPromptText('', attachmentPaths);
  assert.equal(
    receiptModule.deliveryReceiptRank(
      {textVersion: TEXT_VERSION, body: 'caption\t1' + suffix, attachmentPaths},
      {raw: 'caption    1' + suffix, decoded: null, hasUserText: true},
    ),
    receiptModule.NORMALIZED_RECEIPT,
  );
  assert.equal(
    receiptModule.deliveryReceiptRank(
      {textVersion: TEXT_VERSION, body: 'caption\t1' + suffix, attachmentPaths},
      {raw: 'caption    1\n（附图：D:\\tmp\\wrong.png）', decoded: null, hasUserText: true},
    ),
    0,
  );
});

test('DU1-14: deliveryReceiptRank preserves legacy behavior on entries without textVersion: 2', async () => {
  const {TEXT_VERSION} = await loadPromptText();
  const zwspReceipt = {raw: 'ab', decoded: null, hasUserText: true};
  assert.equal(receiptModule.deliveryReceiptRank({human: true, body: 'a\u200Bb'}, zwspReceipt), 1);
  assert.equal(receiptModule.deliveryReceiptRank({textVersion: TEXT_VERSION, body: 'a\u200Bb'}, zwspReceipt), receiptModule.NORMALIZED_RECEIPT);
  assert.equal(receiptModule.deliveryReceiptRank({human: false, body: 'a\u200Bb'}, zwspReceipt), 0);
  assert.equal(receiptModule.deliveryReceiptRank({human: true, body: 'hello  '}, {raw: 'hello', decoded: null, hasUserText: true}), 0);
  assert.equal(receiptModule.deliveryReceiptRank({human: true, body: 'a\tb'}, {raw: 'a    b', decoded: null, hasUserText: true}), 0);
  assert.equal(receiptModule.deliveryReceiptRank({human: true, body: 'e\u0301'}, {raw: '\u00e9', decoded: null, hasUserText: true}), 0);
  assert.equal(receiptModule.deliveryReceiptRank({human: true, body: 'a\u200Cb'}, {raw: 'ab', decoded: null, hasUserText: true}), 0);
  assert.equal(receiptModule.deliveryReceiptRank({human: true, textVersion: 1, body: 'a\tb'}, {raw: 'a    b', decoded: null, hasUserText: true}), 0);
});

test('DU1-15: echoNeedle extracts up to last 12 Unicode letters/numbers from cleaned body', async () => {
  const {echoNeedle} = await loadPromptText();
  assert.equal(echoNeedle('你好世界测试'), '你好世界测试');
  assert.equal(echoNeedle('日本語のテスト12345'), '日本語のテスト12345');
  assert.equal(echoNeedle('prefix_abcdefghijklmno'), 'defghijklmno');
  assert.equal(echoNeedle('短文!'), '短文');
  assert.equal(echoNeedle('ab\u00ADcd\x00ef'), 'abcdef');
  assert.equal(echoNeedle('中文一二三四五六七八九十甲乙'), '一二三四五六七八九十甲乙');
  assert.equal(echoNeedle('   ... !!! 😀\n\t--- '), null);
  assert.equal(echoNeedle(''), null);
});

test('DU1-16: pasteEchoSeen recognizes placeholders and wrapped needles after the last ❯', async () => {
  const {echoNeedle, pasteEchoSeen} = await loadPromptText();
  assert.equal(pasteEchoSeen(['────────', '❯ [Pasted text #12 +3 lines]', '────────'], 'anything'), 'placeholder');
  assert.equal(pasteEchoSeen(['❯ [Pasted text #1]'], null), 'placeholder');
  assert.equal(pasteEchoSeen(['❯ [Pasted text #99', ' +4 lines]'], null), 'placeholder');

  const zhNeedle = echoNeedle('请检查这个中文段落的最终输出');
  assert.equal(pasteEchoSeen(['❯ 请检查这个中文段落', '的最终输出'], zhNeedle), 'needle');

  const jaNeedle = echoNeedle('これは日本語テスト123です');
  assert.equal(pasteEchoSeen(['│ ❯ これは日本語  ', '│ テスト 123', '╰─ です ─╯'], jaNeedle), 'needle');

  assert.equal(pasteEchoSeen(['❯ \x1b[32mwrapped\x1b[0m', '│ line 123'], echoNeedle('wrapped line 123')), 'needle');
  assert.equal(pasteEchoSeen(['❯ hello world'], null), null);
  assert.equal(pasteEchoSeen(['no prompt here', '[Pasted text #1]'], 'prompt'), null);
  assert.equal(pasteEchoSeen(['❯ something else'], 'missing'), null);
  assert.equal(pasteEchoSeen(['❯ echo ❯ target123'], echoNeedle('echo ❯ target123')), 'needle');
});

test('DU1-17: pasteEchoSeen ignores stale placeholders and text above or before the last ❯', async () => {
  const {pasteEchoSeen} = await loadPromptText();
  assert.equal(
    pasteEchoSeen([
      '❯ [Pasted text #5 +2 lines]',
      'Claude replied here',
      '────────',
      '❯ ',
      '────────',
    ], 'needle'),
    null,
  );
  assert.equal(
    pasteEchoSeen([
      '❯ [Pasted text #5 +2 lines]',
      'Claude replied here',
      '❯ freshNeedle99',
    ], 'freshNeedle99'),
    'needle',
  );
  assert.equal(
    pasteEchoSeen([
      '[Pasted text #5 +2 lines] ❯ ',
    ], 'needle'),
    null,
  );
  assert.equal(
    pasteEchoSeen([
      '❯ oldNeedle99',
      '────────',
      '❯ ',
    ], 'oldNeedle99'),
    null,
  );
});

test('DU1-18: hookSettings adds only promptSuggestionEnabled:false at top level relative to 31effea', () => {
  const port = 18460;
  const runtimeFile = 'D:\\state\\runtime.json';
  const node = 'C:\\node\\node.exe';
  const actual = hookSettings({port, runtimeFile, node});
  assert.equal(actual.promptSuggestionEnabled, false);

  const withoutFlag = JSON.parse(JSON.stringify(actual));
  delete withoutFlag.promptSuggestionEnabled;

  const command = registrationCommand(runtimeFile, node);
  const notifyPath = path.resolve(import.meta.dirname, '../../stage/terminal-chat/hook/notify.mjs');
  const notification = '"' + node + '" "' + notifyPath + '" --runtime "' + runtimeFile + '"';
  const http = (event, timeout) => ({
    type: 'http',
    url: `http://127.0.0.1:${port}/terminal-chat/${event}`,
    headers: {'X-Paseo-Terminal-Id': '$PASEO_TERMINAL_ID'},
    allowedEnvVars: ['PASEO_TERMINAL_ID'],
    timeout,
  });
  const expected31effea = {
    hooks: {
      SessionStart: [{hooks: [{type: 'command', command, timeout: 1}]}],
      UserPromptSubmit: [{hooks: [{type: 'command', command, timeout: 1}]}],
      SessionEnd: [{hooks: [{type: 'command', command, timeout: 1}]}],
      MessageDisplay: [{hooks: [http('MessageDisplay', 1)]}],
      Stop: [{hooks: [http('Stop', 1)]}],
      StopFailure: [{hooks: [http('StopFailure', 1)]}],
      PermissionRequest: [{hooks: [http('PermissionRequest', 1800)]}],
      PreToolUse: [{matcher: 'AskUserQuestion', hooks: [http('PreToolUse', 1800)]}],
      Notification: [{matcher: 'permission_prompt', hooks: [{type: 'command', command: notification, timeout: 1}]}],
    },
  };

  assert.deepEqual(Object.keys(withoutFlag), ['hooks']);
  assert.deepEqual(Object.keys(actual.hooks), Object.keys(expected31effea.hooks));
  assert.deepEqual(withoutFlag, expected31effea);
});
