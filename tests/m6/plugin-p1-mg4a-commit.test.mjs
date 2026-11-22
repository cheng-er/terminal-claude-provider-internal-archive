import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {sha} from '../../deploy/platform.mjs';
import {activationPermitFile, maintenanceInProgress} from '../../deploy/plugin-migration-activation-contract.mjs';
import {loadObject, maintenanceMarkerFile, readOrdinary, storeObject} from '../../deploy/plugin-migration-data.mjs';
import {ROLLBACK_ACTIONS, forwardRow, forwardTransactionFile, rollbackActionIds} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {configRollbackActionFactory} from '../../deploy/plugin-migration-rollback-config.mjs';
import {migrationApply, migrationPreview, migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, paseoRewriteConfig, seedCoordinator} from './plugin-p1-mg4-world.mjs';

const commitId = 'undo-commit-activation';
const markerId = 'clear-maintenance';
const clearId = 'undo-clear-provider-override';
const stopFile = spec => path.join(spec.registry, 'stop-request.json');
const readProvider = bytes => JSON.parse(bytes).agents.providers['terminal-claude'];
function listObjects(spec) {
  const dir = path.join(spec.backup, 'objects');
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : [];
}

async function forward(spec, paseo, {coordinator = false, cutBeforeSnapshot = false, foreignStop = false} = {}) {
  const {world, deps} = createFakeDeps(spec, paseo);
  if (coordinator) seedCoordinator(spec, world);
  const cut = new Error('cut before maintenance marker');
  let configBefore;
  let stopBytes;
  const stepFactory = cutFactory(migrationStepFactory, (name, method, phase) => {
    if (name === 'commit-activation' && method === 'plan' && phase === 'before' && foreignStop) {
      fs.appendFileSync(stopFile(spec), '\n');
    }
    if (method !== 'apply') return;
    if (name === 'snapshot-and-mark-maintenance' && phase === 'before' && cutBeforeSnapshot) throw cut;
    if (name === 'verify-writers-exited' && phase === 'after') stopBytes = readOrdinary(stopFile(spec));
    if (name === 'commit-activation' && phase === 'before') configBefore = fs.readFileSync(spec.config);
  });
  const {reviewHash} = await migrationPreview(spec, deps);
  const apply = migrationApply(spec, deps, {reviewHash, stepFactory});
  if (cutBeforeSnapshot) {
    await assert.rejects(apply, error => error === cut);
  } else {
    assert.equal((await apply).status, 'applied');
  }
  const tx = JSON.parse(fs.readFileSync(forwardTransactionFile(spec)));
  const context = {spec, deps, tx, stepFactory: migrationStepFactory};
  const actionFor = id => configRollbackActionFactory(id, context);
  return {spec, paseo, context, actionFor, configBefore, stopBytes};
}

async function migrateWorld(t, options) {
  const spec = validateMigrationSpec(await buildR7bWorld(t));
  const paseo = createFakePaseo(spec, {row: directoryRow(spec.liveDirectoryPlugin, true)});
  return forward(spec, paseo, options);
}

async function updateWorld(t) {
  const first = await migrateWorld(t);
  const priorPermit = fs.readFileSync(activationPermitFile(first.spec));
  const priorMarker = fs.readFileSync(maintenanceMarkerFile(first.spec));
  const priorProvider = readProvider(fs.readFileSync(first.spec.config));
  await first.paseo.cli.daemonStart();
  const {liveDirectoryPlugin, legacyHistory, ...previous} = first.spec;
  const spec = validateMigrationSpec({
    ...previous, operation: 'update-plugin', commit: 'b'.repeat(40), evidence: path.join(previous.rehearsalRoot, 'update')
  });
  fs.mkdirSync(spec.evidence);
  return {...await forward(spec, first.paseo), priorPermit, priorMarker, priorProvider};
}

async function serializedPlan(action) {
  const plan = JSON.parse(JSON.stringify(await action.plan()));
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.deepEqual(plan, {ok: true, summary: plan.summary, digest: migrationReviewHash(plan.summary)});
  return plan;
}

async function apply(action, plan) {
  const result = await action.apply(plan);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

async function verify(action, plan) {
  assert.deepEqual(await action.verify(plan), {ok: true, code: null});
}

async function rollback(action) {
  const plan = await serializedPlan(action);
  await apply(action, plan);
  await verify(action, plan);
  return plan;
}

function snapshot(spec) {
  return {
    permit: readOrdinary(activationPermitFile(spec)),
    stopRequest: readOrdinary(stopFile(spec)),
    config: readOrdinary(spec.config),
    marker: readOrdinary(maintenanceMarkerFile(spec)),
    objects: listObjects(spec)
  };
}

function assertCommitRestored({spec, stopBytes, configBefore}) {
  assert.equal(readOrdinary(activationPermitFile(spec)), null);
  assert.ok(stopBytes);
  assert.deepEqual(readOrdinary(stopFile(spec)), stopBytes);
  assert.deepEqual(readOrdinary(spec.config), configBefore);
}

test('A8 commit plan and apply pause while the daemon is running', async t => {
  const {spec, paseo, actionFor} = await migrateWorld(t);
  const action = actionFor(commitId);
  const plan = await serializedPlan(action);
  await paseo.cli.daemonStart();
  const before = snapshot(spec);
  const paused = error => error.message === 'MIGRATION_DAEMON_STATE' &&
    error.pause === 'MIGRATION_DAEMON_RUNNING' && error.code === undefined;
  await assert.rejects(action.plan(), paused);
  await assert.rejects(action.apply(plan), paused);
  await assert.rejects(action.verify(plan), paused);
  assert.deepEqual(snapshot(spec), before);
});

test('A12 persisted plans and apply results contain only safe evidence', async t => {
  const {spec, actionFor, paseo} = await migrateWorld(t, {coordinator: true});
  for (const id of [commitId, clearId, markerId]) {
    if (id === clearId) {
      await paseo.cli.daemonStart();
      await paseo.cli.remove();
      await paseo.cli.installDirectory(spec.liveDirectoryPlugin);
      await paseo.cli.disable();
      await paseo.cli.daemonStop();
    }
    const action = actionFor(id);
    const plan = await serializedPlan(action);
    const result = await apply(action, plan);
    const forbidden = ['base64', 'bridge.mjs', JSON.stringify(spec.install).slice(1, -1), 'TERMINAL_CHAT_'];
    for (const value of forbidden) assert.equal(JSON.stringify({plan, result}).includes(value), false, value);
    await verify(action, plan);
  }
});

test('A13 migrate commit rollback deletes permit and restores stop request and exact config', async t => {
  const world = await migrateWorld(t, {coordinator: true});
  const {spec, context, actionFor, configBefore, stopBytes} = world;
  assert.equal(forwardRow(context.tx, 'commit-activation').plan.summary.stopRequest.action, 'delete');
  const current = snapshot(spec);
  const action = actionFor(commitId);
  const plan = await serializedPlan(action);
  assert.deepEqual(plan.summary, {
    permit: {mode: 'restore', currentSha256: sha(current.permit), targetSha256: null},
    stopRequest: {mode: 'restore', currentSha256: null, targetSha256: sha(stopBytes)},
    config: {mode: 'exact', currentSha256: sha(current.config), targetSha256: sha(configBefore)}
  });
  await apply(action, plan);
  assertCommitRestored(world);
  await verify(action, plan);
  assert.deepEqual(loadObject(spec, sha(current.permit)), current.permit);
});

test('A14 commit rollback merges after quiesce and keeps the Paseo plugin row', async t => {
  const {spec, paseo, actionFor, stopBytes} = await migrateWorld(t, {coordinator: true});
  await paseo.cli.daemonStart();
  await paseo.cli.disable();
  await paseo.cli.daemonStop();
  const expected = JSON.parse(fs.readFileSync(spec.config));
  delete expected.agents.providers['terminal-claude'];
  const plan = await rollback(actionFor(commitId));
  assert.equal(plan.summary.config.mode, 'merge');
  assert.deepEqual(JSON.parse(fs.readFileSync(spec.config)), expected);
  assert.equal(readOrdinary(activationPermitFile(spec)), null);
  assert.deepEqual(fs.readFileSync(stopFile(spec)), stopBytes);
});

test('A15 update commit rollback restores the previous permit and provider', async t => {
  const {spec, actionFor, priorPermit, priorProvider} = await updateWorld(t);
  assert.notDeepEqual(readProvider(fs.readFileSync(spec.config)), priorProvider);
  const plan = await rollback(actionFor(commitId));
  assert.equal(plan.summary.permit.targetSha256, sha(priorPermit));
  assert.deepEqual(fs.readFileSync(activationPermitFile(spec)), priorPermit);
  assert.deepEqual(readProvider(fs.readFileSync(spec.config)), priorProvider);
});

test('A16 a forward stop-request action of none stays untouched', async t => {
  const {spec, context, actionFor} = await migrateWorld(t);
  assert.equal(forwardRow(context.tx, 'commit-activation').plan.summary.stopRequest.action, 'none');
  const stopBytes = readOrdinary(stopFile(spec));
  const plan = await rollback(actionFor(commitId));
  assert.deepEqual(plan.summary.stopRequest, {mode: 'untouched', currentSha256: null, targetSha256: null});
  assert.equal(readOrdinary(stopFile(spec)), stopBytes);
});

test('A17 permit drift blocks the commit plan without writes', async t => {
  const {spec, actionFor} = await migrateWorld(t, {coordinator: true});
  const action = actionFor(commitId);
  const plan = await serializedPlan(action);
  fs.appendFileSync(activationPermitFile(spec), '\n');
  const before = snapshot(spec);
  const drift = {ok: false, code: 'ACTIVATION_PERMIT_DRIFT'};
  assert.deepEqual(await action.plan(), drift);
  assert.deepEqual(await action.apply(plan), drift);
  assert.deepEqual(await action.verify(plan), drift);
  assert.deepEqual(snapshot(spec), before);
});

test('A18 stop-request drift blocks the commit plan without writes', async t => {
  const {spec, actionFor, stopBytes} = await migrateWorld(t, {coordinator: true});
  fs.writeFileSync(stopFile(spec), Buffer.concat([stopBytes, Buffer.from('\n')]));
  const before = snapshot(spec);
  assert.deepEqual(await actionFor(commitId).plan(), {ok: false, code: 'STOP_REQUEST_DRIFT'});
  assert.deepEqual(snapshot(spec), before);
});

test('A19 retry after permit and stop-request writes only restores config', async t => {
  const world = await migrateWorld(t, {coordinator: true});
  const {spec, actionFor} = world;
  const action = actionFor(commitId);
  const current = fs.readFileSync(spec.config);
  const plan = await serializedPlan(action);
  await apply(action, plan);
  fs.writeFileSync(spec.config, current);
  fs.utimesSync(stopFile(spec), 1, 1);
  const stopStamp = fs.statSync(stopFile(spec)).mtimeMs;
  const objects = listObjects(spec);
  await apply(action, plan);
  assertCommitRestored(world);
  await verify(action, plan);
  assert.equal(fs.statSync(stopFile(spec)).mtimeMs, stopStamp);
  assert.deepEqual(listObjects(spec), objects);
});

test('A20 first migration restores marker absence at the end of rollback', async t => {
  const {spec, context, actionFor, paseo} = await migrateWorld(t);
  assert.equal(rollbackActionIds(context.tx, 'stopped').at(-1), markerId);
  await rollback(actionFor(commitId));
  assert.equal(maintenanceInProgress(spec), true);
  await paseo.cli.daemonStart();
  const plan = await rollback(actionFor(markerId));
  assert.equal(plan.summary.marker.targetSha256, null);
  assert.equal(readOrdinary(maintenanceMarkerFile(spec)), null);
  assert.equal(maintenanceInProgress(spec), false);
});

test('A21 update rollback restores the old marker bytes with its matching permit', async t => {
  const {spec, actionFor, priorMarker} = await updateWorld(t);
  await rollback(actionFor(commitId));
  const plan = await rollback(actionFor(markerId));
  assert.equal(plan.summary.marker.targetSha256, sha(priorMarker));
  assert.deepEqual(fs.readFileSync(maintenanceMarkerFile(spec)), priorMarker);
});

test('A22 restored marker with a mismatched permit fails verification', async t => {
  const {spec, actionFor, priorMarker} = await updateWorld(t);
  const action = actionFor(markerId);
  const plan = await serializedPlan(action);
  await apply(action, plan);
  assert.deepEqual(fs.readFileSync(maintenanceMarkerFile(spec)), priorMarker);
  assert.deepEqual(await action.verify(plan), {ok: false, code: 'MAINTENANCE_STILL_IN_PROGRESS'});
});

test('A23 a changed marker returns marker drift without writes', async t => {
  const {spec, actionFor} = await migrateWorld(t);
  const action = actionFor(markerId);
  const plan = await serializedPlan(action);
  fs.appendFileSync(maintenanceMarkerFile(spec), '\n');
  const before = snapshot(spec);
  const drift = {ok: false, code: 'ROLLBACK_MARKER_DRIFT'};
  assert.deepEqual(await action.plan(), drift);
  assert.deepEqual(await action.apply(plan), drift);
  assert.deepEqual(await action.verify(plan), drift);
  assert.deepEqual(snapshot(spec), before);
});

test('A24 snapshot cut before writing leaves marker rollback already at target', async t => {
  const {spec, actionFor} = await migrateWorld(t, {cutBeforeSnapshot: true});
  const before = snapshot(spec);
  const plan = await rollback(actionFor(markerId));
  assert.deepEqual(plan.summary.marker, {mode: 'already', currentSha256: null, targetSha256: null});
  assert.deepEqual(snapshot(spec), before);
});

test('A25 factory routes only three config actions and reports missing forward plans', async t => {
  const {actionFor, context} = await migrateWorld(t);
  const owned = [commitId, markerId, clearId];
  const otherIds = Object.keys(ROLLBACK_ACTIONS).filter(id => !owned.includes(id));
  assert.equal(otherIds.length, 18);
  for (const id of [...otherIds, 'unknown-action', 'toString']) assert.equal(actionFor(id), null);
  for (const id of owned) {
    const action = actionFor(id);
    assert.equal(action.id, id);
    assert.deepEqual(Object.keys(action).sort(), ['apply', 'id', 'plan', 'verify']);
    const missing = configRollbackActionFactory(id, {...context, tx: null});
    assert.deepEqual(await missing.plan(), {ok: false, code: 'MIGRATION_JOURNAL_INCOMPLETE'});
  }
});

test('A26 native storeObject failure reports only a safe IO code', async t => {
  const {spec, actionFor} = await migrateWorld(t);
  const action = actionFor(markerId);
  const plan = await serializedPlan(action);
  const marker = fs.readFileSync(maintenanceMarkerFile(spec));
  fs.renameSync(spec.backup, spec.backup + '-saved');
  fs.writeFileSync(spec.backup, 'not a directory');
  let detail;
  assert.throws(() => storeObject(spec, marker), error => {
    detail = error.code;
    return typeof detail === 'string' && typeof error.errno === 'number';
  });
  assert.deepEqual(await action.apply(plan), {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail});
  assert.deepEqual(fs.readFileSync(maintenanceMarkerFile(spec)), marker);
});

test('A28 commit config drift after plan leaves all files and backups unchanged', async t => {
  const {spec, actionFor} = await migrateWorld(t, {coordinator: true});
  const action = actionFor(commitId);
  const plan = await serializedPlan(action);
  paseoRewriteConfig(spec, config => { config.daemon.mcp.injectIntoAgents = false; });
  const before = snapshot(spec);
  assert.deepEqual(await action.apply(plan), {ok: false, code: 'ROLLBACK_CONFIG_DRIFT'});
  assert.deepEqual(snapshot(spec), before);
});

test('A29 commit stop-request drift after plan leaves all files and backups unchanged', async t => {
  const {spec, actionFor, stopBytes} = await migrateWorld(t, {coordinator: true});
  const action = actionFor(commitId);
  const plan = await serializedPlan(action);
  fs.writeFileSync(stopFile(spec), Buffer.concat([stopBytes, Buffer.from('\n')]));
  const before = snapshot(spec);
  assert.deepEqual(await action.apply(plan), {ok: false, code: 'STOP_REQUEST_DRIFT'});
  assert.deepEqual(snapshot(spec), before);
});

test('A30 foreign stop-request keeps the forward target and ignores later edits', async t => {
  const {spec, context, actionFor} = await migrateWorld(t, {coordinator: true, foreignStop: true});
  const {summary, restore} = forwardRow(context.tx, 'commit-activation').plan;
  assert.equal(summary.stopRequest.action, 'foreign-kept');
  assert.equal(restore.stopRequest.sha256, sha(fs.readFileSync(stopFile(spec))));
  const action = actionFor(commitId);
  fs.appendFileSync(stopFile(spec), ' ');
  const plan = await serializedPlan(action);
  assert.deepEqual(plan.summary.stopRequest, {
    mode: 'untouched',
    currentSha256: sha(fs.readFileSync(stopFile(spec))),
    targetSha256: restore.stopRequest.sha256
  });
  fs.appendFileSync(stopFile(spec), '\n');
  const beforeApply = fs.readFileSync(stopFile(spec));
  await apply(action, plan);
  assert.deepEqual(fs.readFileSync(stopFile(spec)), beforeApply);
  fs.appendFileSync(stopFile(spec), ' ');
  const beforeVerify = fs.readFileSync(stopFile(spec));
  await verify(action, plan);
  assert.deepEqual(fs.readFileSync(stopFile(spec)), beforeVerify);
});
