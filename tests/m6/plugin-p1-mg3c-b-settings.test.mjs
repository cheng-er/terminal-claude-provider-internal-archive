import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {fixture} from '../../deploy/test-support.mjs';
import {sha} from '../../deploy/platform.mjs';
import {loadObject} from '../../deploy/plugin-migration-data.mjs';
import {readSettingsExport, settingsStepFactory} from '../../deploy/plugin-migration-settings-steps.mjs';

const keys = ['claudePath', 'claudeMinVersion', 'paseoInstallRoot', 'hookPort', 'nativeMcpHttpsPort', 'hiddenTerminal', 'idleCloseTerminal'];
const defaults = Object.fromEntries(keys.map(k => [k, null]));
const roundTrip = value => JSON.parse(JSON.stringify(value));

function setup(t) {
  const spec = fixture(t);
  spec.operation = 'update-plugin';
  const host = path.join(spec.home, 'plugin-settings', 'terminal-claude-provider', 'runtime.json');
  const evidence = path.join(spec.evidence, 'migration-settings-export.json');
  const deps = {pluginCli: {daemonStatus: async () => ({localDaemon: 'running'})}};
  const exp = settingsStepFactory('export-settings', {spec, deps});
  const imp = settingsStepFactory('import-settings', {spec, deps});
  return {spec, host, evidence, deps, exp, imp};
}

function writeRaw(file, text) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
}

const s1Cases = [
  ['canonical empty', '{"version":1,"values":{}}', defaults],
  ['reordered envelope', '{"values":{},"version":1}', defaults],
  ['extra envelope key', '{"version":1,"values":{},"extra":1}', defaults],
  ['missing values', '{"version":1}', 'SETTINGS_EXPORT_INVALID'],
  ['null values', '{"version":1,"values":null}', defaults],
  ['version 1.0', '{"version":1.0,"values":{}}', defaults],
  ['string version', '{"version":"1","values":{}}', 'SETTINGS_EXPORT_INVALID'],
  ['version 2', '{"version":2,"values":{}}', 'SETTINGS_EXPORT_INVALID'],
  ['version 0', '{"version":0,"values":{}}', 'SETTINGS_EXPORT_INVALID'],
  ['array envelope', '[1]', 'SETTINGS_EXPORT_INVALID'],
  ['trailing newline', '{"version":1,"values":{}}\n', defaults],
  ['leading space', ' {"version":1,"values":{}}', defaults],
  ['duplicate version key', '{"version":1,"values":{},"version":1}', defaults],
  ['unknown value key', '{"version":1,"values":{"extra":1}}', 'SETTINGS_EXPORT_INVALID'],
  ['__proto__ scalar', '{"version":1,"values":{"__proto__":1}}', defaults],
  ['__proto__ object', '{"version":1,"values":{"__proto__":{"hookPort":1}}}', defaults],
  ['constructor null', '{"version":1,"values":{"constructor":null}}', 'SETTINGS_EXPORT_INVALID'],
  ['case mismatch hookport', '{"version":1,"values":{"hookPort":1,"hookport":1}}', 'SETTINGS_EXPORT_INVALID'],
  ['array values', '{"version":1,"values":[]}', 'SETTINGS_EXPORT_INVALID'],
  ['string values', '{"version":1,"values":"x"}', 'SETTINGS_EXPORT_INVALID'],
  ['number values', '{"version":1,"values":1}', 'SETTINGS_EXPORT_INVALID'],
  ['all 7 null', '{"version":1,"values":{"claudePath":null,"claudeMinVersion":null,"paseoInstallRoot":null,"hookPort":null,"nativeMcpHttpsPort":null,"hiddenTerminal":null,"idleCloseTerminal":null}}', defaults],
  ['hiddenTerminal and hookPort', '{"version":1,"values":{"hiddenTerminal":true,"hookPort":1}}', {...defaults, hiddenTerminal: true, hookPort: 1}],
  ['idleCloseTerminal string', '{"version":1,"values":{"idleCloseTerminal":"true"}}', 'SETTINGS_EXPORT_INVALID'],
  ['idleCloseTerminal number', '{"version":1,"values":{"idleCloseTerminal":1}}', 'SETTINGS_EXPORT_INVALID'],
  ['duplicate hookPort last wins', '{"version":1,"values":{"hookPort":1,"hookPort":2}}', {...defaults, hookPort: 2}]
];

for (const [name, raw, expected] of s1Cases) {
  test('S1 host envelope/object shape: ' + name, async t => {
    const f = setup(t);
    writeRaw(f.host, raw);
    if (typeof expected === 'string') {
      await assert.rejects(f.exp.plan(), {code: expected});
    } else {
      const plan = await f.exp.plan();
      await f.exp.apply(roundTrip(plan));
      const record = readSettingsExport(f.spec);
      assert.deepEqual(record.values, expected);
    }
  });
}

test('S2 host-settings export excludes base64 and stores raw host bytes in backup objects', async t => {
  const f = setup(t);
  const raw = JSON.stringify({version: 1, values: {...defaults, hookPort: 1234, hiddenTerminal: true}});
  writeRaw(f.host, raw);
  const rawBytes = Buffer.from(raw);
  const rawSha = sha(rawBytes);
  const plan = await f.exp.plan();
  await f.exp.apply(roundTrip(plan));
  const exportText = fs.readFileSync(f.evidence, 'utf8');
  assert.equal(exportText.includes('base64'), false);
  const parsed = JSON.parse(exportText);
  assert.deepEqual(parsed.hostFile, {sha256: rawSha});
  assert.deepEqual(loadObject(f.spec, rawSha), rawBytes);
  const read = readSettingsExport(f.spec);
  assert.deepEqual(read.hostFile, {sha256: rawSha});
  assert.ok((await f.exp.verify(plan)).ok);
  assert.ok((await f.exp.final(plan)).ok);
});

test('S3 readSettingsExport rejects missing/tampered backup object or extra hostFile.base64 key', async t => {
  const f = setup(t);
  const raw = JSON.stringify({version: 1, values: {...defaults, hookPort: 1}});
  writeRaw(f.host, raw);
  const rawSha = sha(Buffer.from(raw));
  const plan = await f.exp.plan();
  await f.exp.apply(roundTrip(plan));
  const objFile = path.join(f.spec.backup, 'objects', rawSha + '.bin');

  fs.writeFileSync(objFile, 'tampered');
  assert.throws(() => readSettingsExport(f.spec), {code: 'SETTINGS_EXPORT_CORRUPT'});

  fs.unlinkSync(objFile);
  assert.throws(() => readSettingsExport(f.spec), {code: 'SETTINGS_EXPORT_CORRUPT'});

  fs.writeFileSync(objFile, raw);
  const exported = JSON.parse(fs.readFileSync(f.evidence, 'utf8'));
  exported.hostFile.base64 = Buffer.from(raw).toString('base64');
  fs.writeFileSync(f.evidence, JSON.stringify(exported));
  assert.throws(() => readSettingsExport(f.spec), {code: 'SETTINGS_EXPORT_CORRUPT'});
});

test('S4 import without clearing retired keys restores exact original bytes from backup object and preserves revision', async t => {
  const f = setup(t);
  const raw = ' ' + JSON.stringify({version: 1, values: {...defaults, hookPort: 7, hiddenTerminal: true, idleCloseTerminal: false}}) + '\n';
  writeRaw(f.host, raw);
  const rawBytes = Buffer.from(raw);
  const rawSha = sha(rawBytes);
  const expPlan = await f.exp.plan();
  await f.exp.apply(roundTrip(expPlan));
  fs.unlinkSync(f.host);
  const impPlan = await f.imp.plan();
  await f.imp.apply(roundTrip(impPlan));
  assert.deepEqual(fs.readFileSync(f.host), rawBytes);
  assert.equal(readSettingsExport(f.spec).revision, rawSha);
  assert.ok((await f.imp.verify(impPlan)).ok);
});

test('pre-P6c settings evidence still imports and rolls back with its original value shape', async t => {
  const f = setup(t);
  const {idleCloseTerminal, ...legacy} = {...defaults, nativeMcpHttpsPort:443};
  writeRaw(f.host, JSON.stringify({version:1, values:legacy}));
  await f.exp.apply(await f.exp.plan());
  const evidence = JSON.parse(fs.readFileSync(f.evidence, 'utf8'));
  evidence.values = legacy;
  evidence.valuesSha256 = sha(JSON.stringify(legacy));
  writeRaw(f.evidence, JSON.stringify(evidence));
  assert.deepEqual(readSettingsExport(f.spec).values, legacy);
  const before = JSON.stringify({version:1, values:{...defaults, idleCloseTerminal:true}});
  writeRaw(f.host, before);
  const plan = await f.imp.plan();
  await f.imp.apply(plan);
  assert.ok((await f.imp.verify(plan)).ok);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.host, 'utf8')).values, {...legacy, nativeMcpHttpsPort:null});
  assert.ok((await f.imp.rollback(null,plan)).ok);
  assert.equal(fs.readFileSync(f.host, 'utf8'), before);
});

test('S5 envelope extra field stays out of journal/planResult and rollback restores exact bytes', async t => {
  const f = setup(t);
  const exportedRaw = JSON.stringify({version: 1, values: {...defaults, hookPort: 1}});
  writeRaw(f.host, exportedRaw);
  await f.exp.apply(roundTrip(await f.exp.plan()));

  const secret = 'envelope-secret-token-xyz';
  const raw = JSON.stringify({version: 1, values: {...defaults, hookPort: 2}, extra: secret});
  writeRaw(f.host, raw);
  const rawBytes = Buffer.from(raw);
  const rawSha = sha(rawBytes);
  const plan = await f.imp.plan();
  assert.equal(JSON.stringify(plan).includes(secret), false);
  assert.equal(JSON.stringify(plan).includes(rawBytes.toString('base64')), false);
  const applyRes = await f.imp.apply(roundTrip(plan));
  assert.equal(JSON.stringify(applyRes).includes(secret), false);
  assert.deepEqual(loadObject(f.spec, rawSha), rawBytes);
  assert.deepEqual(fs.readFileSync(f.host), Buffer.from(exportedRaw));
  assert.ok((await f.imp.rollback(null, roundTrip(plan))).ok);
  assert.deepEqual(fs.readFileSync(f.host), rawBytes);
});

test('R1 M2 import verify and rollback reject inconsistent or non-hex restore.settingsFile.sha256 with SETTINGS_IMPORT_DRIFT', async t => {
  const f = setup(t);
  writeRaw(f.host, JSON.stringify({version: 1, values: {...defaults, hookPort: 1}}));
  await f.exp.apply(roundTrip(await f.exp.plan()));

  writeRaw(f.host, JSON.stringify({version: 1, values: {...defaults, hookPort: 2}, extra: 'x'}));
  const plan = roundTrip(await f.imp.plan());
  await f.imp.apply(plan);

  const tamperedSha = roundTrip(plan);
  tamperedSha.restore.settingsFile.sha256 = 'f'.repeat(64);
  assert.deepEqual(await f.imp.verify(tamperedSha), {ok: false, code: 'SETTINGS_IMPORT_DRIFT'});
  assert.deepEqual(await f.imp.rollback(null, tamperedSha), {ok: false, code: 'SETTINGS_IMPORT_DRIFT'});

  const tamperedHex = roundTrip(plan);
  tamperedHex.summary.beforeSha256 = 'not-hex';
  tamperedHex.restore.settingsFile.sha256 = 'not-hex';
  assert.deepEqual(await f.imp.verify(tamperedHex), {ok: false, code: 'SETTINGS_IMPORT_DRIFT'});
  assert.deepEqual(await f.imp.rollback(null, tamperedHex), {ok: false, code: 'SETTINGS_IMPORT_DRIFT'});
});
