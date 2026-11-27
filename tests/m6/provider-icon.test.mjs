import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';


const work = path.resolve(import.meta.dirname, '../..');
const providerDir = path.join(work, 'stage/terminal-chat');
const iconFile = path.join(providerDir, 'provider/icon.svg');
const maxBytes = 64 * 1024;

function assertValidSvgXml(svg) {
assert.match(svg, /^\s*<svg(?:\s|>)/i, 'must start with <svg>');
assert.match(svg, /<\/svg>\s*$/i, 'must end with </svg>');
assert.doesNotMatch(svg, /<script(?:\s|>)/i);
assert.doesNotMatch(svg, /<foreignObject(?:\s|>)/i);
assert.doesNotMatch(svg, /<style(?:\s|>)/i);
assert.doesNotMatch(svg, /\son[a-z0-9_-]*\s*=/i);
assert.doesNotMatch(svg, /javascript\s*:/i);
for (const match of svg.matchAll(/\s(?:href|xlink:href)\s*=\s*(?:(["'])(.*?)\1|([^\s>]+))/gi)) {
  const href = match[2] ?? match[3] ?? '';
  assert.ok(href.startsWith('#'), `external href forbidden: ${href}`);
}
const stack = [];
const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9:_-]*)([^>]*)>/g;
let lastIndex = 0;
for (const match of svg.matchAll(tagPattern)) {
  const between = svg.slice(lastIndex, match.index);
  assert.equal(between.trim(), '', `unexpected text/junk between tags: ${between}`);
  lastIndex = match.index + match[0].length;
  const [, closing, tagName, rawAttrs] = match;
  const selfClosing = rawAttrs.trimEnd().endsWith('/');
  const attrText = selfClosing ? rawAttrs.trimEnd().slice(0, -1) : rawAttrs;
  if (closing) {
    assert.equal(attrText.trim(), '');
    assert.equal(stack.pop(), tagName, `mismatched closing tag </${tagName}>`);
  } else {
    let rest = attrText.trim();
    while (rest.length > 0) {
      const attrMatch = /^([a-zA-Z_:][a-zA-Z0-9:._-]*)\s*=\s*(?:"([^"<&]*)"|'([^'<&]*)')/.exec(rest);
      assert.ok(attrMatch, `invalid XML attribute syntax near: ${rest}`);
      rest = rest.slice(attrMatch[0].length).trimStart();
    }
    if (!selfClosing) stack.push(tagName);
  }
}
assert.equal(svg.slice(lastIndex).trim(), '');
assert.deepEqual(stack, [], 'unclosed XML tags remain');
}

test('icon.svg is valid, self-contained, uses currentColor, and is under 64 KiB', async () => {
  const stat = await fs.stat(iconFile);
  assert.ok(stat.isFile());
  const bytes = await fs.readFile(iconFile);
  assert.ok(bytes.byteLength > 0 && bytes.byteLength <= maxBytes, `size ${bytes.byteLength} out of range`);
  const svg = bytes.toString('utf8');
  assertValidSvgXml(svg);
  assert.match(svg, /\bviewBox="0 0 24 24"/);
  assert.match(svg, /\bcurrentColor\b/);
  assert.doesNotMatch(svg, /\bid=/i, 'avoid duplicate DOM id collisions');
});
