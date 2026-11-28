import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {createRequire, registerHooks} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const urls = new Map(['zod', '@getpaseo/plugin'].map(name => [name, pathToFileURL(require.resolve(name)).href]));
registerHooks({resolve(name, context, next) {
  if (urls.has(name)) return {url: urls.get(name), shortCircuit: true};
  return next(name, context);
}});
const readings = () => import('../../stage/terminal-chat/server/versions-read-model.mjs');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const commit = 'a1b2c3d'.repeat(6).slice(0, 40);
const installedAt = Date.UTC(2026, 10, 23, 20, 5);

function fixture(t) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ui3-readings-')));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const registry = path.join(root, 'registry');
  const pluginRoot = path.join(root, 'plugin');
  const evidence = path.join(root, 'evidence');
  for (const dir of [registry, pluginRoot, evidence]) fs.mkdirSync(dir);
  const permit = path.join(root, 'terminal-chat-activation.json');
  const marker = path.join(root, 'terminal-chat-maintenance.json');
  const write = (operation, overrides = {}) => {
    const maintenance = JSON.stringify({v: 1, kind: 'terminal-chat-maintenance', operation, registry, evidence});
    fs.writeFileSync(marker, maintenance);
    fs.writeFileSync(permit, JSON.stringify({v: 1, kind: 'terminal-chat-activation', operation,
      registry, evidence, installPath: pluginRoot, commit, committedAt: installedAt, markerSha256: sha(maintenance),
      arbitrary: 'private fixture text', ...overrides}));
  };
  return {root, permit, marker, write, trusted: {registry, pluginRoot, protectedRoots: [path.join(root, 'private'), registry, root]}};
}

function treeHash(root) {
  const hash = createHash('sha256');
  function walk(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, name);
      const stat = fs.lstatSync(file);
      hash.update(JSON.stringify([path.relative(root, file), stat.mode, stat.mtimeMs, stat.size]));
      if (stat.isDirectory()) walk(file);
      else hash.update(fs.readFileSync(file));
    }
  }
  walk(root);
  return hash.digest('hex');
}

test('激活记录给出版本、安装时间、最近安装记录与可退回状态，读取前后目录哈希一致', async t => {
  const {registerVersionsReadModel} = await readings();
  const {root, write, trusted} = fixture(t);
  write('migrate-plugin');
  let rpc;
  let read;
  registerVersionsReadModel({handle(definition, handler) {rpc = definition; read = handler;}}, () => trusted);
  assert.equal(rpc.name, 'versions');
  const before = treeHash(root);
  const model = await read({});
  assert.deepEqual(model, {
    commit: {value: commit, reason: null},
    installedAt: {value: installedAt, reason: null},
    rollback: {value: 'available', reason: null},
    latestChange: {value: 'installed', reason: null},
    backups: {value: [], reason: null},
    history: {value: [], reason: null},
    hotUpgradeReady: false,
  });
  assert.deepEqual(rpc.output.parse(model), model);
  assert.equal(rpc.output.safeParse({...model, arbitrary: 'private fixture text'}).success, false);
  assert.equal(treeHash(root), before);
});

test('已完成换版本时不能一键退回，并给出最近一次更新记录', async t => {
  const {collectVersions} = await readings();
  const {trusted, write} = fixture(t);
  write('update-plugin');
  const view = collectVersions(trusted);
  assert.deepEqual(view.rollback, {value: 'switched', reason: null});
  assert.deepEqual(view.latestChange, {value: 'updated', reason: null});
});

test('缺少、损坏或错绑的激活记录只返回空值和固定原因码', async t => {
  const {collectVersions} = await readings();
  const {permit, trusted, write} = fixture(t);
  const missing = {
    commit: {value: null, reason: 'COMMIT_UNAVAILABLE'},
    installedAt: {value: null, reason: 'INSTALL_TIME_UNAVAILABLE'},
    rollback: {value: null, reason: 'ROLLBACK_UNDETERMINED'},
    latestChange: {value: null, reason: 'CHANGE_RECORD_UNAVAILABLE'},
  };
  assert.deepEqual(collectVersions(null), {...missing,
    backups: {value: null, reason: 'BACKUP_RECORDS_UNAVAILABLE'},
    history: {value: null, reason: 'HISTORY_UNAVAILABLE'},
    hotUpgradeReady: false});
  const present = {...missing, backups: {value: [], reason: null}, history: {value: [], reason: null}, hotUpgradeReady: false};
  assert.deepEqual(collectVersions(trusted), present);
  fs.writeFileSync(permit, 'private fixture text');
  assert.deepEqual(collectVersions(trusted), present);
  write('migrate-plugin', {registry: path.join(path.dirname(trusted.registry), 'other-registry')});
  assert.deepEqual(collectVersions(trusted), present);
});

test('分别处理无效提交号、安装时间和不明操作，旧记录不会证明当前能退回', async t => {
  const {collectVersions} = await readings();
  const {marker, trusted, write} = fixture(t);
  write('migrate-plugin', {commit: 12345});
  assert.deepEqual(collectVersions(trusted).commit, {value: null, reason: 'COMMIT_UNAVAILABLE'});
  assert.deepEqual(collectVersions(trusted).installedAt, {value: installedAt, reason: null});
  assert.deepEqual(collectVersions(trusted).latestChange, {value: null, reason: 'CHANGE_RECORD_UNAVAILABLE'});
  write('update-plugin', {committedAt: Number.MAX_SAFE_INTEGER});
  assert.deepEqual(collectVersions(trusted).installedAt, {value: null, reason: 'INSTALL_TIME_UNAVAILABLE'});
  assert.deepEqual(collectVersions(trusted).commit, {value: commit, reason: null});
  write('unrecognized');
  assert.deepEqual(collectVersions(trusted).rollback, {value: null, reason: 'ROLLBACK_UNDETERMINED'});
  assert.deepEqual(collectVersions(trusted).latestChange, {value: null, reason: 'CHANGE_RECORD_UNAVAILABLE'});
  write('migrate-plugin');
  fs.writeFileSync(marker, 'changed');
  assert.deepEqual(collectVersions(trusted).rollback, {value: null, reason: 'ROLLBACK_UNDETERMINED'});
});
