import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagePlugin } from '../../stage/terminal-chat/tools/stage-plugin.mjs';

const modules = new URL('../../stage/terminal-chat/server/legacy-history/', import.meta.url);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 't4h-'));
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
      id, title: 'History ' + id, time: '2026-11-19T12:34:56.000Z',
      binding: { ...identity, managed: false, archived: true }, managed: null,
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

function cli(input, nodeArgs = []) {
  const script = fileURLToPath(new URL('indexer.mjs', modules));
  const args = ['--source-root', input.sourceRoot, '--archive-parent', input.archiveParent, '--source-digest', input.sourceDigest];
  const result = spawnSync(process.execPath, [...nodeArgs, script, ...args], { encoding: 'utf8', timeout: 15000 });
  if (result.error) throw result.error;
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
  return result.status;
}

test('empty manifest freezes an empty index and can be verified without writes', async t => {
  const f = fixture(t);
  const input = f.input([]);
  const expected = { v: 1, sourceDigest: input.sourceDigest, entries: [], quarantine: [] };
  const sourceBefore = treeHash(f.sourceRoot);
  const result = await freeze(input);
  const index = fs.readFileSync(path.join(f.archiveRoot, 'index.json'));
  assert.deepEqual(JSON.parse(index), expected);
  assert.deepEqual(result, { ...expected, indexDigest: sha(index) });
  assert.deepEqual(fs.readFileSync(path.join(f.archiveRoot, 'manifest.json')), fs.readFileSync(path.join(f.sourceRoot, 'manifest.json')));
  assert.deepEqual(fs.readdirSync(path.join(f.archiveRoot, 'objects')), []);
  const before = treeHash(f.archiveRoot);
  assert.equal(cli(input), 0);
  assert.equal(treeHash(f.archiveRoot), before);
  assert.equal(treeHash(f.sourceRoot), sourceBefore);
});

test('archive root junction is rejected without changing its target', async t => {
  const f = fixture(t);
  const input = f.input([f.entry('good')]);
  await freeze(input);
  const target = path.join(f.root, 'moved');
  fs.renameSync(f.archiveRoot, target);
  fs.symlinkSync(target, f.archiveRoot, process.platform === 'win32' ? 'junction' : 'dir');
  const before = treeHash(target);
  await assert.rejects(freeze(input), { code: 'REPARSE_POINT' });
  assert.equal(cli(input), 4);
  assert.equal(treeHash(target), before);
});

test('escapes in source references are isolated', async t => {
  const f = fixture(t);
  const external = path.join(f.root, 'outside.jsonl');
  fs.writeFileSync(external, 'outside');
  const bad = ['../outside.jsonl', external, 'C:outside.jsonl', 'x\\outside.jsonl',
    'safe/../outside.jsonl', 'safe/CON.jsonl', 'safe/outside.jsonl:stream.jsonl'];
  const entries = bad.map((ref, i) => f.entry('bad-' + i, { ref }));
  const result = await freeze(f.input([...entries, f.entry('good')]));
  assert.equal(result.entries.length, 1);
  assert.deepEqual(result.quarantine.map(row => row.reason), bad.map(() => 'UNSAFE_REFERENCE'));
  assert.deepEqual(fs.readdirSync(path.join(f.archiveRoot, 'objects')), [result.entries[0].sha256 + '.jsonl']);
});

test('directory reparse points are rejected on import and archive verification', async t => {
  const f = fixture(t);
  const external = path.join(f.root, 'external');
  fs.mkdirSync(external);
  const good = f.entry('good');
  fs.copyFileSync(path.join(f.sourceRoot, 'good.jsonl'), path.join(external, 'good.jsonl'));
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  fs.symlinkSync(external, path.join(f.sourceRoot, 'redirect'), type);
  const bad = f.entry('bad', { ref: 'redirect/good.jsonl' });
  const input = f.input([bad, good]);
  const result = await freeze(input);
  assert.equal(result.quarantine[0].reason, 'REPARSE_POINT');
  const objects = path.join(f.archiveRoot, 'objects');
  fs.renameSync(objects, path.join(f.root, 'moved-objects'));
  fs.symlinkSync(path.join(f.root, 'moved-objects'), objects, type);
  await assert.rejects(freeze(input), { code: 'REPARSE_POINT' });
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
  assert.equal(fs.readFileSync(path.join(f.sourceRoot, 'corrupt.jsonl'), 'utf8'), '{bad json');
  assert.deepEqual(fs.readdirSync(path.join(f.archiveRoot, 'objects')), [good.transcript.sha256 + '.jsonl']);
});

test('concurrent duplicate import freezes exact bytes and retries perform no writes', async t => {
  const f = fixture(t);
  const item = f.entry('good');
  const input = f.input([item]);
  const sourceBefore = treeHash(f.sourceRoot);
  const [first, second] = await Promise.all([freeze(input), freeze(input)]);
  assert.deepEqual(first, second);
  // Byte-for-byte reference generated by 5a6c23f with this fixed input.
  assert.equal(first.indexDigest, 'a90fd9161e2ac5f4e1cfb27ff598670a518988230fb87b3073997a4b8f12dbba');
  assert.equal(sha(fs.readFileSync(path.join(f.archiveRoot, 'index.json'))), first.indexDigest);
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

test('missing classification evidence and active or managed records never become legacy history', async t => {
  const f = fixture(t);
  const entries = ['binding', 'run', 'owner', 'managed'].map(key => {
    const entry = f.entry('missing-' + key);
    delete entry[key];
    return entry;
  });
  const noFlag = f.entry('missing-flag');
  delete noFlag.binding.managed;
  const noOwnerActive = f.entry('missing-owner-active');
  delete noOwnerActive.owner.active;
  const noArchived = f.entry('missing-archived');
  delete noArchived.binding.archived;
  const noEnded = f.entry('missing-ended');
  delete noEnded.run.ended;
  const active = f.entry('active');
  active.owner.active = true;
  const managed = f.entry('managed');
  managed.binding.managed = true;
  managed.managed = structuredClone(managed.binding);
  const result = await freeze(f.input([...entries, noFlag, noOwnerActive, noArchived, noEnded, active, managed, f.entry('good')]));
  assert.deepEqual(result.entries.map(row => row.id), ['good']);
  assert.deepEqual(result.quarantine.map(row => row.reason), [
    ...Array(8).fill('INCOMPLETE_EVIDENCE'), 'ACTIVE_ENTRY', 'MANAGED_ENTRY',
  ]);
});

test('tampered archive data, hard links and oversized transcripts are refused', async t => {
  const f = fixture(t);
  const entry = f.entry('good');
  const large = f.entry('large', { raw: ' '.repeat(16 * 1024 * 1024 + 1) });
  const input = f.input([entry, large]);
  const result = await freeze(input);
  assert.equal(result.quarantine[0].reason, 'FILE_TOO_LARGE');
  const object = path.join(f.archiveRoot, 'objects', entry.transcript.sha256 + '.jsonl');
  fs.linkSync(object, path.join(f.root, 'alias'));
  await assert.rejects(freeze(input), { code: 'FILE_TYPE' });
  const hardLinkStatus = cli(input);
  fs.unlinkSync(path.join(f.root, 'alias'));
  const original = fs.readFileSync(object);
  fs.unlinkSync(object);
  const missingStatus = cli(input);
  assert.deepEqual({ hardLinkStatus, missingStatus }, { hardLinkStatus: 4, missingStatus: 4 });
  fs.writeFileSync(object, original);
  fs.appendFileSync(object, ' ');
  await assert.rejects(freeze(input), { code: 'ARCHIVE_DIGEST_MISMATCH' });
  fs.appendFileSync(path.join(f.archiveRoot, 'index.json'), ' ');
  await assert.rejects(freeze(input), { code: 'ARCHIVE_CONFLICT' });

  // Publish a competing directory immediately before the real atomic rename.
  // Its index matches but one of its supposedly immutable files differs.
  for (const corruptManifest of [true, false]) {
    const other = fixture(t);
    const good = other.entry('good');
    const rename = fs.promises.rename;
    const race = t.mock.method(fs.promises, 'rename', async (stage, root) => {
      fs.cpSync(stage, root, { recursive: true, errorOnExist: true, force: false });
      const file = corruptManifest ? 'manifest.json' : path.join('objects', good.transcript.sha256 + '.jsonl');
      fs.appendFileSync(path.join(root, file), ' ');
      await rename(stage, root);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(freeze(other.input([good])), { code: 'ARCHIVE_DIGEST_MISMATCH' });
      assert.equal(race.mock.callCount(), 1);
    } finally {
      race.mock.restore();
      syncBuiltinESMExports();
    }
  }
});

test('history fixtures use unique folders directly under the OS temporary directory', t => {
  const a = fixture(t);
  const b = fixture(t);
  assert.equal(path.relative(fs.realpathSync(os.tmpdir()), path.dirname(a.root)), '');
  assert.equal(path.relative(fs.realpathSync(os.tmpdir()), path.dirname(b.root)), '');
  assert.notEqual(a.root, b.root);
});

test('only readable original transcript bytes are copied', async t => {
  const f = fixture(t);
  const active = f.entry('active');
  active.owner.active = true;
  const managed = f.entry('managed');
  managed.binding.managed = true;
  managed.managed = structuredClone(managed.binding);
  const corrupt = f.entry('corrupt', { raw: '{broken' });
  const readable = f.entry('readable');
  const input = f.input([active, managed, corrupt, readable]);
  const sourceHash = treeHash(f.sourceRoot);
  const result = await freeze(input);
  assert.deepEqual(result.quarantine.map(({ id, reason }) => [id, reason]), [
    ['active', 'ACTIVE_ENTRY'], ['managed', 'MANAGED_ENTRY'], ['corrupt', 'INVALID_TRANSCRIPT'],
  ]);
  const objects = path.join(f.archiveRoot, 'objects');
  const filename = readable.transcript.sha256 + '.jsonl';
  assert.deepEqual(fs.readdirSync(objects), [filename]);
  assert.deepEqual(fs.readFileSync(path.join(objects, filename)),
    fs.readFileSync(path.join(f.sourceRoot, readable.transcript.ref)));
  assert.equal(treeHash(f.sourceRoot), sourceHash);
});

test('reruns report the cause of a frozen archive conflict when source bytes drift', async t => {
  const f = fixture(t);
  const entry = f.entry('good');
  const input = f.input([entry]);
  await freeze(input);
  const before = treeHash(f.archiveRoot);
  fs.appendFileSync(path.join(f.sourceRoot, entry.transcript.ref), '\n');
  await assert.rejects(freeze(input), { code: 'ARCHIVE_CONFLICT', reason: 'SOURCE_RECORDS_CHANGED' });
  assert.equal(treeHash(f.archiveRoot), before);
});

test('non-dialogue transcripts also require positive evidence of session identity', async t => {
  const f = fixture(t);
  const system = (sessionId) => JSON.stringify({ type: 'system', sessionId }) + '\n';
  const wrong = f.entry('wrong', { raw: system('unrelated') });
  const unknown = f.entry('unknown', { raw: system(undefined) });
  const matched = f.entry('good', { raw: system('claude-good') });
  const result = await freeze(f.input([wrong, unknown, matched]));
  assert.deepEqual(result.entries.map(item => item.id), ['good']);
  assert.deepEqual(result.quarantine.map(item => item.reason), [
    'TRANSCRIPT_IDENTITY_CONFLICT', 'TRANSCRIPT_IDENTITY_MISSING',
  ]);
  assert.deepEqual(fs.readFileSync(path.join(f.archiveRoot, 'objects', matched.transcript.sha256 + '.jsonl')),
    fs.readFileSync(path.join(f.sourceRoot, matched.transcript.ref)));
});

test('offline CLI freezes only explicit inputs and returns silent categorized exit codes', t => {
  const f = fixture(t);
  const input = f.input([f.entry('good')]);
  const script = fileURLToPath(new URL('indexer.mjs', modules));
  const args = ['--source-root', input.sourceRoot, '--archive-parent', input.archiveParent, '--source-digest', input.sourceDigest];
  function run(argv, expected) {
    const result = spawnSync(process.execPath, [script, ...argv], { encoding: 'utf8', timeout: 15000 });
    if (result.error) throw result.error;
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    assert.equal(result.status, expected);
  }
  // Emulate runtimes without import.meta.main for both entry and import.
  const preload = path.join(f.root, 'no-main.mjs');
  fs.writeFileSync(preload, [
    "import { registerHooks } from 'node:module';",
    "registerHooks({ load(url, ctx, next) { const result = next(url, ctx);",
    "  if (!url.endsWith('/legacy-history/indexer.mjs')) return result;",
    "  return { ...result, source: 'delete import.meta.main;\\n' + result.source }; } });",
  ].join('\n'));
  const wrongDigest = { ...input, sourceDigest: '0'.repeat(64) };
  assert.equal(cli(wrongDigest, ['--import', pathToFileURL(preload).href]), 3);
  const imported = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, '--input-type=module', '-e',
    'await import(' + JSON.stringify(new URL('indexer.mjs', modules).href) + ')'], { encoding: 'utf8' });
  assert.deepEqual([imported.status, imported.stdout, imported.stderr], [0, '', '']);
  run([], 2);
  run(args.slice(0, 4), 2);
  run([...args.slice(0, 4), '--source-root', input.sourceRoot], 2);
  run([...args.slice(0, 4), '--digest', input.sourceDigest], 2);
  run([...args.slice(0, 5), '0'.repeat(64)], 3);
  run(['--source-root', path.join(f.root, 'absent'), ...args.slice(2)], 1);
  run(args, 0);
  const before = treeHash(f.root);
  run(args, 0);
  assert.equal(treeHash(f.root), before);
  fs.appendFileSync(path.join(f.archiveRoot, 'manifest.json'), ' ');
  run(args, 4);
});

test('staged host excludes the offline command and archive modules', async t => {
  const f = fixture(t);
  const source = fileURLToPath(new URL('../../stage/terminal-chat/', import.meta.url));
  const output = stagePlugin(source, path.join(f.root, 'plugin'));
  const scripts = root => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  assert.equal(scripts(source)['freeze:legacy-history'], 'node server/legacy-history/indexer.mjs');
  const remaining = scripts(source);
  delete remaining['freeze:legacy-history'];
  assert.deepEqual(scripts(output), remaining);
  const { inventory } = await import('../../deploy/plugin-p1/scan.mjs');
  const { pluginGraph } = await import('../../deploy/plugin-p1/plugin-graph.mjs');
  const repo = path.resolve(import.meta.dirname, '../..');
  const sources = inventory(repo);
  const offline = pluginGraph(repo, sources);
  const online = pluginGraph(repo, sources, { runtimeOnly: true });
  for (const name of ['indexer', 'files', 'transcript']) {
    const file = 'stage/terminal-chat/server/legacy-history/' + name + '.mjs';
    assert.ok(offline.reached.has(file), file);
    assert.equal(online.reached.has(file), false, file);
  }
  assert.equal(fs.existsSync(path.join(output, 'server', 'legacy-history')), false);
  assert.equal(fs.existsSync(path.join(output, 'client', 'legacy-history-screen.tsx')), false);
});
