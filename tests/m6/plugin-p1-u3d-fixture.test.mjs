import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

function copyFixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'paseo-upstream-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.cpSync(new URL('../fixtures/paseo-upstream/', import.meta.url), path.join(directory, 'paseo-upstream'), { recursive: true });
  const origin = path.join(directory, 'paseo-upstream-origin.json');
  fs.copyFileSync(new URL('../fixtures/paseo-upstream-origin.json', import.meta.url), origin);
  return { directory, origin };
}

test('reviewed upstream fixture rejects a modified file', async t => {
  const { loadPaseoUpstreamFixture } = await import('../helpers/paseo-upstream-fixture.mjs');
  const { directory } = copyFixture(t);
  const fixture = loadPaseoUpstreamFixture(directory);
  fs.appendFileSync(fixture.file('node_modules/@getpaseo/server/dist/server/server/atomic-file.js'), '\n');
  assert.throws(() => loadPaseoUpstreamFixture(directory), { code: 'UPSTREAM_FIXTURE_MISMATCH' });
});

test('reviewed upstream fixture rejects a version inconsistent with the vendor', async t => {
  const { loadPaseoUpstreamFixture } = await import('../helpers/paseo-upstream-fixture.mjs');
  const { directory, origin } = copyFixture(t);
  const record = JSON.parse(fs.readFileSync(origin, 'utf8'));
  record.version = '0.17.3';
  fs.renameSync(path.join(directory, 'paseo-upstream', '0.17.4'), path.join(directory, 'paseo-upstream', record.version));
  fs.writeFileSync(origin, JSON.stringify(record));
  assert.throws(() => loadPaseoUpstreamFixture(directory), {
    code: 'UPSTREAM_FIXTURE_MISMATCH',
    message: /vendor version/,
  });
});

