import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {encode} from '../../deploy/engine.mjs';
import {sha} from '../../deploy/platform.mjs';
import {loadObject} from '../../deploy/plugin-migration-data.mjs';
import {forwardRow, forwardTransactionFile} from '../../deploy/plugin-migration-rollback-contract.mjs';
import * as rollback from '../../deploy/plugin-migration-rollback-config.mjs';
import {migrationApply, migrationPreview, migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, paseoRewriteConfig} from './plugin-p1-mg4-world.mjs';

const id = 'undo-clear-provider-override';
const forward = 'clear-provider-override';
const provider = 'terminal-claude';
const objects = spec => fs.readdirSync(path.join(spec.backup, 'objects')).sort();
const readConfig = spec => fs.readFileSync(spec.config);

async function clearWorld(t, {step = 'import-settings', timing = 'after'} = {}) {
  const spec = validateMigrationSpec(await buildR7bWorld(t));
  const paseo = createFakePaseo(spec, {row: directoryRow(spec.liveDirectoryPlugin, true)});
  const {deps} = createFakeDeps(spec, paseo);
  const cut = new Error('cut forward apply');
  let before;
  const stepFactory = cutFactory(migrationStepFactory, (name, method, phase) => {
    if (method !== 'apply') return;
    if (name === forward && phase === 'before') before = readConfig(spec);
    if (name === step && phase === timing) throw cut;
  });
  const {reviewHash} = await migrationPreview(spec, deps);
  await assert.rejects(migrationApply(spec, deps, {reviewHash, stepFactory}), error => error === cut);
  const tx = JSON.parse(fs.readFileSync(forwardTransactionFile(spec)));
  const row = forwardRow(tx, forward);
  assert.equal(sha(before), row.plan.restore.configBeforeSha256);
  if (step === 'import-settings') {
    await paseo.cli.remove();
    await paseo.cli.installDirectory(spec.liveDirectoryPlugin);
    await paseo.cli.disable();
    await paseo.cli.daemonStop();
  }
  const actionFor = (transaction = tx) => rollback.configRollbackActionFactory(id, {
    spec, deps, tx: transaction, stepFactory: migrationStepFactory
  });
  return {spec, paseo, before, tx, row, action: actionFor(), actionFor};
}

async function serializedPlan(action, mode, current, target) {
  const summary = {config: {mode, currentSha256: sha(current), targetSha256: sha(target)}};
  const plan = JSON.parse(JSON.stringify(await action.plan()));
  assert.deepEqual(plan, {ok: true, summary, digest: migrationReviewHash(summary)});
  return plan;
}

async function applyAndVerify(action, plan) {
  const result = await action.apply(plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(await action.verify(plan), {ok: true, code: null});
}

function assertUnchanged(spec, bytes, backups) {
  assert.deepEqual(readConfig(spec), bytes);
  assert.deepEqual(objects(spec), backups);
}

test('A1 clear cut before writing is already without a config backup', async t => {
  const {action, spec, before} = await clearWorld(t, {step: forward, timing: 'before'});
  const backupFile = path.join(spec.backup, 'objects', sha(before) + '.bin');
  fs.rmSync(backupFile, {force: true});
  const backups = objects(spec);
  const plan = await serializedPlan(action, 'already', before, before);
  await applyAndVerify(action, plan);
  assertUnchanged(spec, before, backups);
});

test('A2 clear cut after writing restores exact bytes with a null journal', async t => {
  const {action, spec, before, row} = await clearWorld(t, {step: forward});
  assert.equal(row.state, 'applying');
  assert.equal(row.journal, null);
  const plan = await serializedPlan(action, 'exact', readConfig(spec), before);
  await applyAndVerify(action, plan);
  assert.deepEqual(readConfig(spec), before);
});

test('A3 fake Paseo reserialization permits exact rollback and stores overwritten bytes', async t => {
  const {action, spec, before} = await clearWorld(t);
  const current = readConfig(spec);
  assert.notEqual(sha(current), sha(before));
  assert.equal(objects(spec).includes(sha(current) + '.bin'), false);
  const plan = await serializedPlan(action, 'exact', current, before);
  await applyAndVerify(action, plan);
  assert.deepEqual(readConfig(spec), before);
  assert.deepEqual(loadObject(spec, sha(current)), current);
});

test('A4 merge keeps the extra provider and daemon changes', async t => {
  const {action, spec, before} = await clearWorld(t);
  paseoRewriteConfig(spec, config => {
    config.agents.providers.extra = {extends: 'acp', command: ['node', 'extra.mjs']};
    config.daemon.mcp.injectIntoAgents = false;
  });
  const current = readConfig(spec);
  const merged = JSON.parse(current);
  merged.agents.providers[provider] = JSON.parse(before).agents.providers[provider];
  const expected = encode(merged);
  const plan = await serializedPlan(action, 'merge', current, expected);
  await applyAndVerify(action, plan);
  assert.deepEqual(readConfig(spec), expected);
});

test('A5 a competing terminal-claude value blocks clear rollback without writes', async t => {
  const {action, spec} = await clearWorld(t);
  paseoRewriteConfig(spec, config => {
    config.agents.providers[provider] = {extends: 'acp', command: ['node', 'other.mjs']};
  });
  const bytes = readConfig(spec);
  const backups = objects(spec);
  assert.deepEqual(await action.plan(), {ok: false, code: 'OWNED_VALUE_EDITED'});
  assertUnchanged(spec, bytes, backups);
});

test('A6 config changes after planning return drift without writes', async t => {
  const {action, spec, before} = await clearWorld(t);
  const plan = await serializedPlan(action, 'exact', readConfig(spec), before);
  paseoRewriteConfig(spec, config => { config.daemon.mcp.injectIntoAgents = false; });
  const bytes = readConfig(spec);
  const backups = objects(spec);
  const drift = {ok: false, code: 'ROLLBACK_CONFIG_DRIFT'};
  assert.deepEqual(await action.apply(plan), drift);
  assert.deepEqual(await action.verify(plan), drift);
  assertUnchanged(spec, bytes, backups);
});

test('A7 repeating clear apply skips writes once config is at target', async t => {
  const {action, spec, before} = await clearWorld(t);
  const plan = await serializedPlan(action, 'exact', readConfig(spec), before);
  await applyAndVerify(action, plan);
  const backups = objects(spec);
  fs.utimesSync(spec.config, 1, 1);
  const stamp = fs.statSync(spec.config).mtimeMs;
  await applyAndVerify(action, plan);
  assertUnchanged(spec, before, backups);
  assert.equal(fs.statSync(spec.config).mtimeMs, stamp);
});

test('A8 clear plan and apply pause while the daemon is running', async t => {
  const {action, spec, paseo, before} = await clearWorld(t);
  const plan = await serializedPlan(action, 'exact', readConfig(spec), before);
  await paseo.cli.daemonStart();
  const bytes = readConfig(spec);
  const backups = objects(spec);
  const paused = error => error.message === 'MIGRATION_DAEMON_STATE' &&
    error.pause === 'MIGRATION_DAEMON_RUNNING' && error.code === undefined;
  await assert.rejects(action.plan(), paused);
  await assert.rejects(action.apply(plan), paused);
  await assert.rejects(action.verify(plan), paused);
  assertUnchanged(spec, bytes, backups);
});

test('A9 missing and tampered config backups return BACKUP_CORRUPT', async t => {
  const {action, spec, before} = await clearWorld(t);
  const backupFile = path.join(spec.backup, 'objects', sha(before) + '.bin');
  const bytes = readConfig(spec);
  const plan = await serializedPlan(action, 'exact', bytes, before);
  fs.unlinkSync(backupFile);
  const missing = {ok: false, code: 'BACKUP_CORRUPT'};
  assert.deepEqual(await action.plan(), missing);
  assert.deepEqual(await action.apply(plan), missing);
  fs.writeFileSync(backupFile, bytes);
  assert.deepEqual(await action.plan(), missing);
  assert.deepEqual(readConfig(spec), bytes);
});

test('A10 config BOM and invalid JSON return their respective codes', async t => {
  const {action, spec} = await clearWorld(t);
  const backups = objects(spec);
  const bom = Buffer.concat([Buffer.from('\uFEFF'), readConfig(spec)]);
  fs.writeFileSync(spec.config, bom);
  assert.deepEqual(await action.plan(), {ok: false, code: 'BOM_FORBIDDEN'});
  assertUnchanged(spec, bom, backups);
  const invalid = Buffer.from('{');
  fs.writeFileSync(spec.config, invalid);
  assert.deepEqual(await action.plan(), {ok: false, code: 'ROLLBACK_CONFIG_INVALID'});
  assertUnchanged(spec, invalid, backups);
});

test('A11 clear rejects a tampered remaining-provider digest', async t => {
  const {spec, tx, actionFor} = await clearWorld(t);
  const changed = structuredClone(tx);
  const details = forwardRow(changed, forward).plan.summary;
  details.remaining = (details.remaining[0] === '0' ? '1' : '0') + details.remaining.slice(1);
  const current = readConfig(spec);
  const backups = objects(spec);
  assert.deepEqual(await actionFor(changed).plan(), {ok: false, code: 'ROLLBACK_CONFIG_INVALID'});
  assertUnchanged(spec, current, backups);
});

test('A27 inverse chooses exact, already and merge and rejects invalid input', () => {
  const before = Buffer.from('{"agents":{"providers":{"terminal-claude":"before"}},"z":true}');
  const after = {agents: {providers: {[provider]: 'after'}}, z: true};
  const reordered = Buffer.from('{"z":true,"agents":{"providers":{"terminal-claude":"before"}}}');
  const extra = {...after, other: 'keep'};
  const merge = currentBytes => rollback.mergeOwnedConfig({beforeBytes: before, afterJson: after, currentBytes});
  assert.deepEqual(merge(encode(after)), {mode: 'exact', targetBytes: before});
  assert.deepEqual(merge(before), {mode: 'already', targetBytes: before});
  assert.deepEqual(merge(reordered), {mode: 'already', targetBytes: reordered});
  assert.deepEqual(merge(encode(extra)), {mode: 'merge', targetBytes: encode({...JSON.parse(before), other: 'keep'})});
  assert.throws(() => merge(encode({...after, agents: {providers: {[provider]: 'edited'}}})), {code: 'OWNED_VALUE_EDITED'});
  assert.throws(() => merge(encode([])), {code: 'ROLLBACK_CONFIG_INVALID'});
  assert.throws(() => rollback.mergeOwnedConfig({
    beforeBytes: encode([]), afterJson: after, currentBytes: before
  }), {code: 'ROLLBACK_CONFIG_INVALID'});
  const lossy = Buffer.from('{"agents":{"providers":{"terminal-claude":"after"}},"z":true,"independent":-0}');
  assert.throws(() => merge(lossy), {code: 'ROLLBACK_CONFIG_INVALID'});
});
