import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const modules = new URL('../../stage/terminal-chat/server/legacy-history/', import.meta.url);
const scratch = fileURLToPath(new URL('../../../runs/t4h1/', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, 'fixture-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const sourceRoot = path.join(root, 'source');
  const archiveParent = path.join(root, 'archive');
  fs.mkdirSync(sourceRoot);
  fs.mkdirSync(archiveParent);
  const archiveRoot = path.join(archiveParent, 'legacy-history');
  function entry(id, { count = 1, raw, ref = id + '.jsonl' } = {}) {
    const identity = {
      agentId: id, acpSessionId: 'acp-' + id, terminalId: 'terminal-' + id,
      runId: 'run-' + id, claudeSessionId: 'claude-' + id,
    };
    const bytes = Buffer.from(raw ?? Array.from({ length: count }, (_, i) => JSON.stringify({
      type: i % 2 ? 'assistant' : 'user', sessionId: identity.claudeSessionId,
      message: { content: [{ type: 'text', text: 'text ' + i }, { type: 'tool_use', input: { secret: true } }] },
    })).join('\r\n') + '\r\n');
    if (ref === id + '.jsonl') fs.writeFileSync(path.join(sourceRoot, ref), bytes);
    return {
      id, binding: { ...identity, managed: false, archived: true }, managed: null,
      run: { ...identity, ended: true }, owner: { ...identity, active: false },
      transcript: { ref, sha256: sha(bytes) },
    };
  }
  function input(entries) {
    const bytes = Buffer.from(JSON.stringify({ v: 1, entries }));
    fs.writeFileSync(path.join(sourceRoot, 'manifest.json'), bytes);
    return { sourceRoot, archiveParent, sourceDigest: sha(bytes) };
  }
  return { root, sourceRoot, archiveRoot, entry, input };
}

async function freeze(input) {
  const { freezeLegacyHistory } = await import(new URL('indexer.mjs', modules));
  return freezeLegacyHistory(input);
}

async function reader(f, result) {
  const { createLegacyHistoryReader } = await import(new URL('reader.mjs', modules));
  return createLegacyHistoryReader({ archiveRoot: f.archiveRoot, indexDigest: result.indexDigest });
}

function treeHash(root) {
  const hash = createHash('sha256');
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      hash.update(JSON.stringify([path.relative(root, file), stat.isDirectory(), stat.size, stat.mtimeMs]));
      if (stat.isDirectory()) walk(file);
      else hash.update(fs.readFileSync(file));
    }
  }
  walk(root);
  return hash.digest('hex');
}

test('escapes in source references and read requests are rejected', async t => {
  const f = fixture(t);
  const external = path.join(f.root, 'outside.jsonl');
  fs.writeFileSync(external, 'outside');
  const bad = ['../outside.jsonl', external, 'C:outside.jsonl', 'x\\outside.jsonl',
    'safe/../outside.jsonl', 'safe/CON.jsonl', 'safe/outside.jsonl:stream.jsonl'];
  const entries = bad.map((ref, i) => f.entry('bad-' + i, { ref }));
  const result = await freeze(f.input([...entries, f.entry('good')]));
  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.quarantine.map(row => row.reason), bad.map(() => 'UNSAFE_REFERENCE'));
  const read = await reader(f, result);
  await assert.rejects(read({ id: '../outside', cursor: null }), { code: 'INVALID_REQUEST' });
  await assert.rejects(read({ id: 'outside', cursor: null }), { code: 'ENTRY_NOT_FOUND' });
  assert.deepEqual(fs.readdirSync(path.join(f.archiveRoot, 'objects')), [result.entries[0].sha256 + '.jsonl']);
});

test('directory reparse points are rejected on import and every read', async t => {
  const f = fixture(t);
  const external = path.join(f.root, 'external');
  fs.mkdirSync(external);
  const good = f.entry('good');
  fs.copyFileSync(path.join(f.sourceRoot, 'good.jsonl'), path.join(external, 'good.jsonl'));
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(external, path.join(f.sourceRoot, 'redirect'), type);
  const bad = f.entry('bad', { ref: 'redirect/good.jsonl' });
  const result = await freeze(f.input([bad, good]));
  assert.equal(result.quarantine[0].reason, 'REPARSE_POINT');
  const read = await reader(f, result);
  const objects = path.join(f.archiveRoot, 'objects');
  fs.renameSync(objects, path.join(f.root, 'moved-objects'));
  fs.symlinkSync(path.join(f.root, 'moved-objects'), objects, type);
  await assert.rejects(read({ id: 'good', cursor: null }), { code: 'REPARSE_POINT' });

  const linkedRoot = path.join(f.root, 'linked-root');
  fs.symlinkSync(f.archiveRoot, linkedRoot, type);
  const { createLegacyHistoryReader } = await import(new URL('reader.mjs', modules));
  const throughRoot = createLegacyHistoryReader({ archiveRoot: linkedRoot, indexDigest: result.indexDigest });
  await assert.rejects(throughRoot({ id: 'good', cursor: null }), { code: 'REPARSE_POINT' });
});

test('pagination ends cleanly and rejects misaligned or out-of-range cursors', async t => {
  const f = fixture(t);
  const result = await freeze(f.input([f.entry('long', { count: 51 })]));
  const read = await reader(f, result);
  const first = await read({ id: 'long', cursor: null });
  assert.equal(first.rows.length, 50);
  assert.equal(first.nextCursor, 50);
  assert.deepEqual(await read({ id: 'long', cursor: first.nextCursor }), {
    id: 'long', rows: [{ role: 'user', text: 'text 50' }], nextCursor: null,
  });
  for (const cursor of [-1, 1, 100, 1.5, '50', Infinity, Number.MAX_SAFE_INTEGER]) {
    await assert.rejects(read({ id: 'long', cursor }), { code: 'INVALID_CURSOR' });
  }
});

test('duplicates, malformed records, and digest mismatches are isolated with reasons', async t => {
  const f = fixture(t);
  const good = f.entry('good');
  const dupeA = f.entry('dupe');
  const dupeB = structuredClone(dupeA);
  const identities = f.entry('other');
  identities.binding.runId = 'conflicting-run';
  const corrupt = f.entry('corrupt', { raw: '{bad json' });
  const wrong = f.entry('wrong');
  wrong.transcript.sha256 = '0'.repeat(64);
  const result = await freeze(f.input([good, dupeA, dupeB, identities, corrupt, wrong]));
  assert.deepEqual(result.entries.map(row => row.id), ['good']);
  assert.deepEqual(result.quarantine.map(row => [row.id, row.reason]), [
    ['dupe', 'DUPLICATE_IDENTITY'], ['dupe', 'DUPLICATE_IDENTITY'],
    ['other', 'RUN_IDENTITY_CONFLICT'], ['corrupt', 'INVALID_TRANSCRIPT'], ['wrong', 'SOURCE_DIGEST_MISMATCH'],
  ]);
  const read = await reader(f, result);
  await assert.rejects(read({ id: 'dupe', cursor: null }), { code: 'ENTRY_NOT_FOUND' });
  const quarantined = result.quarantine.find(row => row.id === 'corrupt');
  assert.equal(fs.readFileSync(path.join(f.archiveRoot, 'objects', quarantined.sha256 + '.jsonl'), 'utf8'), '{bad json');
});

test('concurrent duplicate import freezes exact bytes and retries perform no writes', async t => {
  const f = fixture(t);
  const item = f.entry('good');
  const input = f.input([item]);
  const sourceBefore = treeHash(f.sourceRoot);
  const [first, second] = await Promise.all([freeze(input), freeze(input)]);
  assert.deepEqual(first, second);
  assert.equal(treeHash(f.sourceRoot), sourceBefore);
  assert.deepEqual(fs.readFileSync(path.join(f.archiveRoot, 'objects', item.transcript.sha256 + '.jsonl')),
    fs.readFileSync(path.join(f.sourceRoot, item.transcript.ref)));
  const before = treeHash(f.archiveRoot);
  assert.deepEqual(await freeze(input), first);
  assert.equal(treeHash(f.archiveRoot), before);
  await assert.rejects(freeze({ ...input, sourceDigest: '0'.repeat(64) }), { code: 'SOURCE_DIGEST_MISMATCH' });
  await assert.rejects(freeze(f.input([f.entry('new')])), { code: 'ARCHIVE_CONFLICT' });
  assert.equal(treeHash(f.archiveRoot), before);
});

test('read returns inert text only and writes nothing anywhere in the fixture', async t => {
  const f = fixture(t);
  const result = await freeze(f.input([f.entry('good')]));
  const before = treeHash(f.root);
  const read = await reader(f, result);
  assert.deepEqual(await read({ id: 'good', cursor: null }), {
    id: 'good', rows: [{ role: 'user', text: 'text 0' }], nextCursor: null,
  });
  for (const key of ['launch', 'write', 'replay', 'root', 'path', 'limit']) {
    await assert.rejects(read({ id: 'good', cursor: null, [key]: () => assert.fail(key) }), { code: 'INVALID_REQUEST' });
  }
  assert.equal(treeHash(f.root), before);
});

test('missing classification evidence and active or managed records never become legacy history', async t => {
  const f = fixture(t);
  const entries = ['binding', 'run', 'owner', 'managed'].map(key => {
    const entry = f.entry('missing-' + key);
    delete entry[key];
    return entry;
  });
  const noFlag = f.entry('missing-flag');
  delete noFlag.binding.managed;
  const active = f.entry('active');
  active.owner.active = true;
  const managed = f.entry('managed');
  managed.binding.managed = true;
  managed.managed = structuredClone(managed.binding);
  const result = await freeze(f.input([...entries, noFlag, active, managed, f.entry('good')]));
  assert.deepEqual(result.entries.map(row => row.id), ['good']);
  assert.deepEqual(result.quarantine.map(row => row.reason), [
    ...Array(5).fill('INCOMPLETE_EVIDENCE'), 'ACTIVE_ENTRY', 'MANAGED_ENTRY',
  ]);
});

test('tampered archive data, hard links and oversized transcripts are refused', async t => {
  const f = fixture(t);
  const entry = f.entry('good');
  const large = f.entry('large', { raw: ' '.repeat(16 * 1024 * 1024 + 1) });
  const result = await freeze(f.input([entry, large]));
  assert.equal(result.quarantine[0].reason, 'FILE_TOO_LARGE');
  const read = await reader(f, result);
  const object = path.join(f.archiveRoot, 'objects', entry.transcript.sha256 + '.jsonl');
  fs.linkSync(object, path.join(f.root, 'alias'));
  await assert.rejects(read({ id: 'good', cursor: null }), { code: 'FILE_TYPE' });
  fs.unlinkSync(path.join(f.root, 'alias'));
  fs.appendFileSync(object, ' ');
  await assert.rejects(read({ id: 'good', cursor: null }), { code: 'ARCHIVE_DIGEST_MISMATCH' });
  fs.appendFileSync(path.join(f.archiveRoot, 'index.json'), ' ');
  await assert.rejects(read({ id: 'good', cursor: null }), { code: 'INDEX_DIGEST_MISMATCH' });
});
