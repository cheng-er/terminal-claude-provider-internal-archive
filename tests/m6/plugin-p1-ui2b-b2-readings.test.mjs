import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import test from 'node:test';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const urls = new Map(['zod', '@getpaseo/plugin'].map(name => [name, pathToFileURL(require.resolve(name)).href]));
registerHooks({resolve(spec, context, next) {
  return urls.has(spec) ? {url: urls.get(spec), shortCircuit: true} : next(spec, context);
}});

test('清理工具短持有的锁不表示后台运行，普通后台锁仍为运行中', async t => {
  const {collectOverview} = await import('../../stage/terminal-chat/server/admin-readings.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui2b-reading-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const registry = path.join(root, 'registry');
  fs.mkdirSync(registry);
  const lock = path.join(registry, 'coordinator.lock');
  const base = {pid:process.pid, token:'fixture', startedAt:new Date().toISOString()};
  const trusted = {registry, runtimeFile:path.join(root,'runtime'), pluginRoot:root, protectedRoots:[root,root,root]};
  fs.writeFileSync(lock, JSON.stringify({...base, tool:'plugin-cleanup'}));
  assert.deepEqual(collectOverview(trusted, null, true).service, {running:false, since:null});
  fs.writeFileSync(lock, JSON.stringify(base));
  assert.equal(collectOverview(trusted, null, true).service.running, true);
});
