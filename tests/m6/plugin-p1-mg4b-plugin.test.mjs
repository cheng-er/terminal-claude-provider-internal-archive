import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import test from 'node:test';
import {pluginProvider} from '../../deploy/plugin-migration-activation-contract.mjs';
import {migrationApply, migrationPreview, migrationReviewHash, validateMigrationSpec} from '../../deploy/plugin-migration.mjs';
import {forwardRow, forwardTransactionFile, ROLLBACK_ACTIONS} from '../../deploy/plugin-migration-rollback-contract.mjs';
import {pluginRollbackActionFactory} from '../../deploy/plugin-migration-rollback-plugin.mjs';
import {migrationStepFactory} from '../../deploy/plugin-migration-wiring.mjs';
import {createPluginCli, PLUGIN_ID} from '../../deploy/paseo-plugin-cli.mjs';
import {sha} from '../../deploy/platform.mjs';
import {fixture} from '../../deploy/test-support.mjs';
import {checkoutCandidate} from './plugin-p1-mg3c-world.mjs';
import {buildR7bWorld, createFakeDeps, createFakePaseo, cutFactory, directoryRow, gitRow, paseoRewriteConfig} from './plugin-p1-mg4-world.mjs';

const undoInstall = 'undo-install-git-plugin';
const reinstall = 'reinstall-directory-plugin';
const undoDisable = 'undo-disable-old-plugin';
const interrupt = new Error('fixture cut');
const unexpected = {ok: false, code: 'ROLLBACK_PLUGIN_STATE_UNEXPECTED'};
const drift = {ok: false, code: 'ROLLBACK_SETTINGS_DRIFT'};
const readJson = file => JSON.parse(fs.readFileSync(file));
const roundTrip = value => JSON.parse(JSON.stringify(value));
const mutations = new Set(['remove', 'installDirectory', 'enable', 'disable', 'install', 'update', 'daemonStart', 'daemonStop']);
const commands = paseo => paseo.state.calls.filter(name => mutations.has(name));

async function setup(t, {cut = 'import-settings', when = 'after', method = 'verify', host = false, update = false, enabled = true} = {}) {
  const input = await buildR7bWorld(t);
  if (update) {
    input.operation = 'update-plugin';
    delete input.liveDirectoryPlugin;
    delete input.legacyHistory;
  }
  const spec = validateMigrationSpec(input);
  const hostRoot = path.join(spec.home, 'plugin-settings', PLUGIN_ID);
  const originals = {
    'runtime.json': Buffer.from(JSON.stringify({version: 1, values: {
      claudePath: null, claudeMinVersion: null, paseoInstallRoot: null, hookPort: 28468,
      nativeMcpHttpsPort: null, hiddenTerminal: true
    }})),
    'extra.json': Buffer.from('{"preserve": true}\n')
  };
  if (host) {
    fs.mkdirSync(hostRoot, {recursive: true});
    for (const [name, bytes] of Object.entries(originals)) fs.writeFileSync(path.join(hostRoot, name), bytes);
  }
  let row;
  if (update) {
    const installed = checkoutCandidate(spec, randomUUID());
    row = gitRow(spec, installed, 'b'.repeat(40), true);
    const runtime = readJson(path.join(spec.registry, 'terminal-chat-runtime.json'));
    paseoRewriteConfig(spec, config => { config.agents.providers['terminal-claude'] = pluginProvider(spec, runtime, installed); });
  } else {
    row = directoryRow(spec.liveDirectoryPlugin, true);
  }
  const paseo = createFakePaseo(spec, {row});
  const {deps} = createFakeDeps(spec, paseo);
  if (!enabled) await paseo.cli.disable();
  const preview = await migrationPreview(spec, deps);
  const stepFactory = cutFactory(migrationStepFactory, (name, phase, side) => {
    if (name === cut && phase === method && side === when) throw interrupt;
  });
  await assert.rejects(migrationApply(spec, deps, {reviewHash: preview.reviewHash, stepFactory}), error => error === interrupt);
  const tx = readJson(forwardTransactionFile(spec));
  assert.equal(tx.status, 'interrupted');
  assert(forwardRow(tx, cut).plan);
  paseo.state.calls.length = 0;
  return {spec, deps, tx, paseo, hostRoot, originals};
}

function action(id, world, tx = world.tx) {
  return pluginRollbackActionFactory(id, {...world, tx, stepFactory: migrationStepFactory});
}

async function planFor(step) {
  const result = await step.plan();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.digest, migrationReviewHash(result.summary));
  return roundTrip(result);
}

async function removeGit(world) {
  await world.paseo.cli.remove();
  world.paseo.state.calls.length = 0;
}

async function directoryDisabled(world) {
  await removeGit(world);
  await world.paseo.cli.installDirectory(world.spec.liveDirectoryPlugin);
  await world.paseo.cli.disable();
  world.paseo.state.calls.length = 0;
}

function expectDirectory(world) {
  const {spec, paseo} = world;
  assert.deepEqual(paseo.state.row, directoryRow(spec.liveDirectoryPlugin, false));
  assert.deepEqual(readJson(spec.config).plugins[PLUGIN_ID], {
    source: 'directory', path: spec.liveDirectoryPlugin, enabled: false
  });
}

const home = 'D:\\x\\home';
const directory = 'D:\\x\\provider';

test('B1 installDirectory uses the exact argv and install timeout', async () => {
  const calls = [];
  const cli = createPluginCli({home, run: async (...args) => {
    calls.push(args);
    return {code: 0, stdout: '[]'};
  }});
  assert.deepEqual(await cli.installDirectory(directory), []);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].slice(4), ['plugin', 'install', directory, '--id', PLUGIN_ID, '--json', '--home', home]);
  assert.equal(calls[0][2].timeoutMs, 330000);
});

test('B2 installDirectory rejects unsupported paths before running', async () => {
  const cli = createPluginCli({home, run: async () => assert.fail('unexpected CLI execution')});
  for (const input of ['relative', 'D:/x', '\\\\server\\share', directory + '\nother', null]) {
    await assert.rejects(async () => cli.installDirectory(input), {code: 'PASEO_CLI_INVALID_INPUT'});
  }
});

test('B4 removing the installed git plugin removes its registered installation', async t => {
  const w = await setup(t, {cut: 'install-git-plugin'});
  const step = action(undoInstall, w);
  const plan = await planFor(step);
  assert.deepEqual(plan.summary, {plugin: 'remove'});
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), ['remove']);
  assert.deepEqual(await w.paseo.cli.list(), []);
  assert.equal(fs.existsSync(path.join(w.spec.home, 'plugins', PLUGIN_ID)), false);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B5 interrupted install with no plugin makes zero remove calls', async t => {
  const w = await setup(t, {cut: 'install-git-plugin', method: 'apply', when: 'before'});
  const step = action(undoInstall, w);
  const plan = await planFor(step);
  assert.deepEqual(plan.summary, {plugin: 'none'});
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), []);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B6 repeating an already applied git rollback makes zero remove calls', async t => {
  const w = await setup(t, {cut: 'install-git-plugin'});
  const step = action(undoInstall, w);
  const plan = await planFor(step);
  assert.equal((await step.apply(plan)).ok, true);
  w.paseo.state.calls.length = 0;
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), []);
});

test('B7 git outside the managed installation path is refused without mutation', async t => {
  const w = await setup(t, {cut: 'install-git-plugin'});
  w.paseo.state.row.path = w.spec.install;
  const step = action(undoInstall, w);
  assert.deepEqual(await step.plan(), unexpected);
  assert.deepEqual(commands(w.paseo), []);
});

test('B8 installs exactly the original directory reference and disables it', async t => {
  const w = await setup(t);
  await removeGit(w);
  const step = action(reinstall, w);
  const plan = await planFor(step);
  assert.equal(plan.summary.plugin, 'install');
  assert.equal(plan.summary.directory, w.spec.liveDirectoryPlugin);
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), ['installDirectory', 'disable']);
  expectDirectory(w);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B9 restores runtime.json and extra.json byte for byte', async t => {
  const w = await setup(t, {host: true});
  await removeGit(w);
  const step = action(reinstall, w);
  const plan = await planFor(step);
  assert.equal(plan.summary.plugin, 'install');
  assert.equal((await step.apply(plan)).ok, true);
  for (const [name, bytes] of Object.entries(w.originals)) assert.deepEqual(fs.readFileSync(path.join(w.hostRoot, name)), bytes);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B10 runtime-derived settings leave the missing settings directory absent', async t => {
  const w = await setup(t);
  await directoryDisabled(w);
  const step = action(reinstall, w);
  const plan = await planFor(step);
  assert.deepEqual(plan.summary.settings, {});
  assert.equal((await step.apply(plan)).ok, true);
  assert.equal(fs.existsSync(w.hostRoot), false);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B11 snapshot and export digests must name the same runtime.json', async t => {
  const w = await setup(t, {host: true});
  await removeGit(w);
  const tx = structuredClone(w.tx);
  forwardRow(tx, 'export-settings').plan.summary.hostFileSha256 = 'f'.repeat(64);
  assert.deepEqual(await action(reinstall, w, tx).plan(), drift);
});

test('B12 a settings file outside the snapshot is refused', async t => {
  const w = await setup(t);
  await directoryDisabled(w);
  const step = action(reinstall, w);
  const plan = await planFor(step);
  fs.mkdirSync(w.hostRoot);
  const extra = path.join(w.hostRoot, 'unreviewed.json');
  fs.writeFileSync(extra, '{}');
  assert.deepEqual(await step.apply(plan), drift);
  assert.equal(fs.readFileSync(extra, 'utf8'), '{}');
  assert.deepEqual(commands(w.paseo), []);
});

test('B13 missing on-disk directory blocks reinstall without mutation', async t => {
  const w = await setup(t, {cut: 'install-git-plugin'});
  await removeGit(w);
  fs.renameSync(w.spec.liveDirectoryPlugin, w.spec.liveDirectoryPlugin + '.moved');
  assert.deepEqual(await action(reinstall, w).plan(), {ok: false, code: 'ROLLBACK_DIRECTORY_PLUGIN_MISSING'});
  assert.deepEqual(commands(w.paseo), []);
});

test('B14 resuming after install disables once without reinstalling', async t => {
  const w = await setup(t);
  await removeGit(w);
  const step = action(reinstall, w);
  const plan = await planFor(step);
  const paused = Object.assign(new Error('MIGRATION_DAEMON_STATE'), {pause: 'MIGRATION_DAEMON_NOT_RUNNING'});
  w.paseo.state.after = name => { if (name === 'installDirectory') throw paused; };
  await assert.rejects(step.apply(plan), error => error === paused);
  assert.deepEqual(commands(w.paseo), ['installDirectory']);
  w.paseo.state.after = null;
  w.paseo.state.calls.length = 0;
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), ['disable']);
  expectDirectory(w);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B15 a git installation must be removed before directory reinstall', async t => {
  const w = await setup(t, {cut: 'install-git-plugin'});
  assert.deepEqual(await action(reinstall, w).plan(), unexpected);
  assert.deepEqual(commands(w.paseo), []);
});

test('B16 originally enabled directory plugin is re-enabled once', async t => {
  const w = await setup(t, {cut: 'disable-old-plugin'});
  const step = action(undoDisable, w);
  const plan = await planFor(step);
  assert.equal(plan.summary.plugin, 'enable');
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), ['enable']);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B17 originally disabled plugin remains disabled', async t => {
  const w = await setup(t, {cut: 'disable-old-plugin', update: true, enabled: false});
  const step = action(undoDisable, w);
  const plan = await planFor(step);
  assert.equal(plan.summary.plugin, 'keep');
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), []);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
  await w.paseo.cli.enable();
  assert.deepEqual(await step.verify(plan), unexpected);
});

test('B18 already enabled plugin needs no enable command', async t => {
  const w = await setup(t, {cut: 'disable-old-plugin'});
  const step = action(undoDisable, w);
  const plan = await planFor(step);
  await w.paseo.cli.enable();
  w.paseo.state.calls.length = 0;
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), []);
  assert.equal((await planFor(step)).summary.plugin, 'already');
});

test('B19 plugin kind and revision must match the disable step', async t => {
  const w = await setup(t, {cut: 'disable-old-plugin', update: true});
  const step = action(undoDisable, w);
  const original = structuredClone(w.paseo.state.row);
  w.paseo.state.row.installation.currentRevision = 'c'.repeat(40);
  assert.deepEqual(await step.plan(), unexpected);
  w.paseo.state.row = directoryRow(original.path, false);
  assert.deepEqual(await step.plan(), unexpected);
  assert.deepEqual(commands(w.paseo), []);
});

test('B20 update before git switch re-enables original git revision', async t => {
  const w = await setup(t, {cut: 'start-management-daemon', update: true});
  assert.equal(w.paseo.state.row.installation.identity.kind, 'git');
  const step = action(undoDisable, w);
  const plan = await planFor(step);
  assert.equal(plan.summary.plugin, 'enable');
  assert.equal((await step.apply(plan)).ok, true);
  assert.deepEqual(commands(w.paseo), ['enable']);
  assert.deepEqual(await step.verify(plan), {ok: true, code: null});
});

test('B29 the factory routes only its four action IDs', t => {
  const input = fixture(t);
  const rollbackArtifact = {path: path.join(input.rehearsalRoot, 'rollback.bin'), sha256: sha('backup')};
  fs.writeFileSync(rollbackArtifact.path, 'backup');
  const spec = validateMigrationSpec({
    ...input, operation: 'update-plugin', stateRoot: input.state, protectedPaths: [input.registry],
    rollbackArtifact, commit: 'a'.repeat(40), remote: 'https://example.org/plugin.git', pluginPath: 'stage/terminal-chat'
  });
  const {deps} = createFakeDeps(spec, createFakePaseo(spec));
  const pluginIds = [undoInstall, reinstall, undoDisable, 'project-sessions'];
  for (const id of [...Object.keys(ROLLBACK_ACTIONS), 'unknown', 'constructor']) {
    const step = action(id, {spec, deps});
    if (!pluginIds.includes(id)) {
      assert.equal(step, null, id);
      continue;
    }
    assert.equal(step?.id, id);
    for (const method of ['plan', 'apply', 'verify']) assert.equal(typeof step[method], 'function');
  }
});

test('B30 CLI failure is preserved and native filesystem error is wrapped', async t => {
  const w = await setup(t, {cut: 'install-git-plugin'});
  await removeGit(w);
  const step = action(reinstall, w);
  const plan = await planFor(step);
  w.paseo.state.before = name => {
    if (name === 'installDirectory') throw Object.assign(new Error('CLI failed'), {code: 'PASEO_CLI_FAILED'});
  };
  assert.deepEqual(await step.apply(plan), {ok: false, code: 'PASEO_CLI_FAILED'});
  w.paseo.state.before = null;
  await w.paseo.cli.installDirectory(w.spec.liveDirectoryPlugin);
  await w.paseo.cli.disable();
  fs.mkdirSync(path.dirname(w.hostRoot), {recursive: true});
  fs.writeFileSync(w.hostRoot, 'not a directory');
  assert.deepEqual(await step.apply(plan), {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail: 'ENOTDIR'});
});
