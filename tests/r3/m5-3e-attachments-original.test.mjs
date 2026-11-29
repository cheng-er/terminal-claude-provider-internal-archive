import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { saveImages, buildPromptText, cleanupAgent, sweep } from '../../stage/terminal-chat/attachments.mjs';
import { imageBlock, images } from './m5-3e-image-fixtures.mjs';

const base = path.dirname(fileURLToPath(import.meta.url));
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(base, '.test-'));
  // All generated files remain inside this task's authorized directory.
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return { dir, root: path.join(dir, 'root') };
}
const request = (blocks = [imageBlock()], messageKey = 'message-1', agentId = 'agent-1') => ({ agentId, messageKey, blocks });

test('four legal formats save original bytes under root/agentId with random extensions', async t => {
  const { root } = await fixture(t), formats = ['png', 'jpeg', 'gif', 'webp'];
  const result = await saveImages(request(formats.map(imageBlock)), { root });
  assert.deepEqual(result.rejected, []); assert.equal(result.paths.length, 4);
  for (const [i, file] of result.paths.entries()) {
    assert.equal(path.dirname(file), path.join(root, 'agent-1'));
    assert.equal(path.extname(file), '.' + (formats[i] === 'jpeg' ? 'jpg' : formats[i]));
    assert.deepEqual(await fs.readFile(file), images()[formats[i]]);
  }
});
test('rejects unsupported MIME, mismatched magic, corrupt base64, and uri-only images in Chinese', async t => {
  const { root } = await fixture(t);
  const blocks = [{ type: 'text', text: 'hi' }, { ...imageBlock(), mimeType: 'image/svg+xml' },
    { ...imageBlock(), mimeType: 'image/jpeg' }, { ...imageBlock(), data: '!!!!' },
    { type: 'image', mimeType: 'image/png', uri: 'https://example.invalid/image' }];
  const result = await saveImages(request(blocks), { root });
  assert.deepEqual(result.paths, []); assert.deepEqual(result.rejected.map(r => r.index), [1, 2, 3, 4]);
  for (const r of result.rejected) assert.match(r.reason, /[\u4e00-\u9fff]/);
});
test('10 MiB accepted; one byte over rejected before decoding; eight images maximum', async t => {
  const { root } = await fixture(t), exact = Buffer.alloc(10 * 1024 * 1024);
  images().png.copy(exact);
  const accepted = await saveImages(request([{ ...imageBlock(), data: exact.toString('base64') }]), { root });
  assert.equal(accepted.paths.length, 1);
  const tooBig = await saveImages(request([{ ...imageBlock(), data: Buffer.concat([exact, Buffer.from([0])]).toString('base64') }], 'big'), { root });
  assert.match(tooBig.rejected[0].reason, /10 MB/);
  const many = await saveImages(request([{ type: 'text', text: 'hi' }, ...Array.from({ length: 9 }, () => imageBlock())], 'many'), { root });
  assert.equal(many.paths.length, 8); assert.deepEqual(many.rejected, [{ index: 9, reason: '单条消息最多 8 张图片' }]);
});
test('rejects path traversal, absolute paths, Windows device names and invalid input', async t => {
  const { root } = await fixture(t);
  for (const id of ['../other', '..', 'a/b', 'a\\b', 'C:\\x', '/x', 'a:stream', 'CON', 'nul', 'agent.', 'a\n', '']) {
    await assert.rejects(saveImages(request(undefined, 'm', id), { root }), /agentId/);
    await assert.rejects(cleanupAgent(id, { root }), /agentId/);
  }
  await assert.rejects(saveImages(request(undefined, ''), { root }), /messageKey/);
  await assert.rejects(saveImages({ ...request(), blocks: null }, { root }), /blocks/);
});
test('durable replay returns same paths after module/process reload and enforces identity', async t => {
  const { root } = await fixture(t), first = await saveImages(request(), { root });
  const before = await fs.readdir(path.join(root, 'agent-1'));
  const again = await saveImages(request(), { root, randomId: () => { throw Error('must not allocate'); } });
  assert.deepEqual(again, first);
  const child = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {saveImages} from ${JSON.stringify(new URL('../../stage/terminal-chat/attachments.mjs', import.meta.url).href)}; console.log(JSON.stringify(await saveImages(${JSON.stringify(request())}, {root:${JSON.stringify(root)}})));`], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr); assert.deepEqual(JSON.parse(child.stdout), first);
  assert.deepEqual(await fs.readdir(path.join(root, 'agent-1')), before);
  await assert.rejects(saveImages(request([imageBlock('gif')]), { root }), /messageKey/);
  assert.equal((await saveImages(request(undefined, 'other'), { root })).paths.length, 1);
  assert.notEqual((await saveImages(request(undefined, 'message-1', 'agent-2'), { root })).paths[0], first.paths[0]);
});
test('concurrent same message is idempotent', async t => {
  const { root } = await fixture(t);
  const results = await Promise.all(Array.from({ length: 8 }, () => saveImages(request(), { root })));
  for (const r of results) assert.deepEqual(r, results[0]);
  assert.equal((await fs.readdir(path.join(root, 'agent-1'))).filter(n => n.endsWith('.png')).length, 1);
});

test('rollback accepts only the creation result and serializes removal with a same-key retry', async t => {
  const { root } = await fixture(t);
  const {rollbackImages} = await import('../../stage/terminal-chat/attachments.mjs');
  const first = await saveImages(request(), {root});
  const replay = await saveImages(request(), {root});
  const other = await saveImages(request(undefined, 'other'), {root});
  await rollbackImages(replay);
  assert.deepEqual(await fs.readFile(first.paths[0]), images().png);

  const removing = rollbackImages(first);
  const retry = await saveImages(request(), {root});
  await removing;
  await rollbackImages(first);
  await assert.rejects(fs.lstat(first.paths[0]), {code:'ENOENT'});
  assert.deepEqual(await fs.readFile(retry.paths[0]), images().png);
  assert.deepEqual(await fs.readFile(other.paths[0]), images().png);
  assert.deepEqual(await sweep({root, keepAgentIds:['agent-1'], olderThanMs:0}), {removed:[]});
});
test('partial write, rename and manifest failures roll back only files created by this call', async t => {
  const { root } = await fixture(t);
  const original = await saveImages(request(), { root });
  for (const failure of ['write', 'rename', 'manifest']) {
    let renames = 0;
    const injected = { ...fs, open: async (...args) => {
      const handle = await fs.open(...args);
      if (failure !== 'write') return handle;
      return { writeFile: async data => { await handle.writeFile(data.subarray(0, 5)); throw Error('injected write failure'); },
        sync: () => handle.sync(), close: () => handle.close() };
    }, rename: async (...args) => {
      renames++;
      if (failure === 'rename' || (failure === 'manifest' && renames === 2)) throw Error('injected rename failure');
      return fs.rename(...args);
    } };
    await assert.rejects(saveImages(request(undefined, failure), { root, fs: injected }), /injected/);
    assert.deepEqual((await fs.readdir(path.join(root, 'agent-1'))).filter(n => n.endsWith('.tmp')), []);
    assert.equal((await fs.readdir(path.join(root, 'agent-1'))).filter(n => n.endsWith('.png')).length, 1);
    assert.deepEqual(await saveImages(request(), { root }), original);
  }
});
test('malicious/random colliding IDs cannot escape or replace existing files', async t => {
  const { root } = await fixture(t);
  await assert.rejects(saveImages(request(), { root, randomId: () => '../outside' }), /randomId/);
  const first = await saveImages(request(), { root, randomId: () => 'fixed-id' });
  await assert.rejects(saveImages(request(undefined, 'new'), { root, randomId: () => 'fixed-id' }), /已存在|EEXIST/);
  assert.deepEqual(await fs.readFile(first.paths[0]), images().png);
});
test('rejects root/ancestor/agent symlinks and junctions without touching target', async t => {
  const { dir, root } = await fixture(t), outside = path.join(dir, 'outside');
  await fs.mkdir(root); await fs.mkdir(outside); await fs.writeFile(path.join(outside, 'sentinel'), 'keep');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  await fs.symlink(outside, path.join(root, 'agent-1'), kind);
  await assert.rejects(saveImages(request(), { root }), /符号链接/);
  await assert.rejects(cleanupAgent('agent-1', { root }), /符号链接/);
  await assert.rejects(sweep({ root, keepAgentIds: [], olderThanMs: 0 }), /符号链接/);
  const rootLink = path.join(dir, 'root-link'); await fs.symlink(root, rootLink, kind);
  await assert.rejects(saveImages(request(), { root: rootLink }), /符号链接/);
  await assert.rejects(saveImages(request(), { root: path.join(rootLink, 'nested') }), /符号链接/);
  assert.deepEqual(await fs.readdir(outside), ['sentinel']);
});
test('replay/cleanup refuse image replaced with symlink; no external target reads/deletes', async t => {
  const { dir, root } = await fixture(t), outside = path.join(dir, 'sentinel');
  await fs.writeFile(outside, 'keep');
  const result = await saveImages(request(), { root });
  await fs.unlink(result.paths[0]);
  // Junctions work without developer-mode privileges on Windows, and must be rejected as files too.
  const target = process.platform === 'win32' ? dir : outside;
  await fs.symlink(target, result.paths[0], process.platform === 'win32' ? 'junction' : 'file');
  await assert.rejects(saveImages(request(), { root }), /符号链接/);
  await assert.rejects(cleanupAgent('agent-1', { root }), /符号链接/);
  assert.equal(await fs.readFile(outside, 'utf8'), 'keep');
});
test('manifest symlink, hard-linked images and malicious persisted paths fail closed', async t => {
  const { dir, root } = await fixture(t);
  const first = await saveImages(request(), { root });
  const directory = path.join(root, 'agent-1');
  const manifest = path.join(directory, (await fs.readdir(directory)).find(n => n.startsWith('.message-')));
  const record = JSON.parse(await fs.readFile(manifest, 'utf8'));
  await fs.writeFile(manifest, JSON.stringify({ ...record, files: ['../../outside.png'] }));
  await assert.rejects(saveImages(request(), { root }), /无效文件名/);
  await fs.writeFile(manifest, JSON.stringify(record));
  const hardlink = path.join(dir, 'hardlink');
  await fs.link(first.paths[0], hardlink);
  await assert.rejects(saveImages(request(), { root }), /硬链接/);
  await assert.rejects(cleanupAgent('agent-1', { root }), /硬链接/);
  await fs.unlink(hardlink);
  await fs.unlink(manifest);
  await fs.symlink(dir, manifest, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(saveImages(request(), { root }), /符号链接/);
  await assert.rejects(cleanupAgent('agent-1', { root }), /符号链接/);
  assert.deepEqual(await fs.readFile(first.paths[0]), images().png);
});
test('I/O and rollback failures are surfaced and existing temporary files are never removed', async t => {
  const { root } = await fixture(t), directory = path.join(root, 'agent-1');
  await fs.mkdir(directory, { recursive: true });
  await fs.writeFile(path.join(directory, 'collision.tmp'), 'do not delete');
  await assert.rejects(saveImages(request(), { root, randomId: () => 'collision' }), { code: 'EEXIST' });
  assert.equal(await fs.readFile(path.join(directory, 'collision.tmp'), 'utf8'), 'do not delete');
  const injected = { ...fs, rename: async () => { throw Error('rename failed'); },
    unlink: async () => { throw Error('cleanup failed'); } };
  await assert.rejects(saveImages(request(), { root, fs: injected }), error => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors.map(e => e.message), ['rename failed', 'cleanup failed']);
    return true;
  });
});
test('now injection is persisted and missing replay files cannot masquerade as saved images', async t => {
  const { root } = await fixture(t);
  const first = await saveImages(request(), { root, now: () => 12345 });
  const directory = path.join(root, 'agent-1');
  const manifest = path.join(directory, (await fs.readdir(directory)).find(n => n.startsWith('.message-')));
  assert.equal(JSON.parse(await fs.readFile(manifest, 'utf8')).createdAt, 12345);
  await fs.unlink(first.paths[0]);
  await assert.rejects(saveImages(request(), { root }), { code: 'ENOENT' });
});
test('buildPromptText preserves body and adds one absolute attachment path per line', () => {
  const a = path.join(base, 'a.png'), b = path.join(base, 'b.gif');
  assert.equal(buildPromptText('正文', [a, b]), `正文\n（附图：${a}）\n（附图：${b}）`);
  assert.equal(buildPromptText('', [a]), `（附图：${a}）`);
  assert.equal(buildPromptText('原样\n', []), '原样\n');
  assert.throws(() => buildPromptText('正文', ['relative.png']), /绝对路径/);
  assert.throws(() => buildPromptText('正文', [a + '\nmalicious']), /路径/);
});
test('cleanup removes only selected agent; absent agent is harmless', async t => {
  const { root } = await fixture(t);
  const a = await saveImages(request(), { root }), b = await saveImages(request(undefined, 'b', 'agent-2'), { root });
  assert.equal(await cleanupAgent('agent-1', { root }), true);
  await assert.rejects(fs.lstat(a.paths[0]), { code: 'ENOENT' });
  assert.deepEqual(await fs.readFile(b.paths[0]), images().png);
  assert.equal(await cleanupAgent('agent-1', { root }), false);
});
test('sweep respects protected agents and age; validates retention inputs; missing root is empty', async t => {
  const { root } = await fixture(t);
  assert.deepEqual(await sweep({ root, keepAgentIds: [], olderThanMs: 0 }), { removed: [] });
  for (const id of ['protected', 'old', 'recent']) await saveImages(request(undefined, 'm', id), { root });
  const old = new Date(Date.now() - 100000);
  for (const id of ['protected', 'old']) await fs.utimes(path.join(root, id), old, old);
  assert.deepEqual(await sweep({ root, keepAgentIds: ['protected'], olderThanMs: 50000 }), { removed: ['old'] });
  assert.deepEqual((await fs.readdir(root)).sort(), ['protected', 'recent']);
  await assert.rejects(sweep({ root, olderThanMs: 0 }), /keepAgentIds/);
  await assert.rejects(sweep({ root, keepAgentIds: [], olderThanMs: -1 }), /olderThanMs/);
});
