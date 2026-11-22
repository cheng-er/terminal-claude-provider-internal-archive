import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {createIsolatedEnv, startDaemon, stopDaemon, destroyIsolatedEnv, productionSnapshot, compareProduction} from './isolated-env.mjs';
import {extractPluginTree} from './local-git-source.mjs';
import {openEvidence} from './run-evidence.mjs';

const id = 'terminal-claude-provider';
const {repo, run, save, usedPorts} = openEvidence('dir-install-evidence.json');
const ownership = [];
let step = 1;
let before;
let env;
let failure;

function note(event) {
  if (event.egress) {
    run.egress = event.egress;
    run.daemonLog = event.daemonLog;
    save();
    return;
  }
  if (event.ownership) ownership.push(...event.ownership.tree);
  run.steps.push({step, ...event});
  save();
}

function fileHashes(directory) {
  const stat = fs.lstatSync(directory, {throwIfNoEntry: false});
  if (!stat) return null;
  assert(stat.isDirectory() && !stat.isSymbolicLink(), directory);
  const files = {};
  function walk(relative) {
    for (const entry of fs.readdirSync(path.join(directory, relative), {withFileTypes: true})) {
      const name = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        walk(name);
      } else {
        assert(entry.isFile(), name);
        files[name] = createHash('sha256').update(fs.readFileSync(path.join(directory, name))).digest('hex');
      }
    }
  }
  walk('');
  return files;
}

try {
  before = productionSnapshot();
  note({production: before});
  env = createIsolatedEnv({root: run.root, excludePorts: usedPorts, production: before});
  run.port = env.port;
  env.observe = note;

  const source = extractPluginTree({root: env.root, fromRepo: repo, revision: '87f3411'});
  const pluginDir = path.join(env.root, 'dir-plugin', 'terminal-chat');
  fs.mkdirSync(path.dirname(pluginDir));
  fs.renameSync(source, pluginDir);
  assert.match(pluginDir, /^[A-Za-z]:\\/);
  const settingsDir = path.join(env.home, 'plugin-settings', id);
  const install = ['plugin', 'install', pluginDir, '--id', id, '--json'];

  async function command(args) {
    const result = await env.cli([...args, '--json']);
    assert.equal(result.status, 0, result.stderr);
    assert(result.json !== null, 'Expected JSON from ' + args.join(' '));
    return result.json;
  }

  async function plugin() {
    const result = await command(['plugin', 'ls']);
    assert(Array.isArray(result));
    return result.find(row => row.id === id) ?? null;
  }

  step = 2;
  note({source: {revision: '87f3411', path: pluginDir}, daemon: await startDaemon(env)});

  step = 3;
  const installed = await env.cli(install, {timeoutMs: 310000});
  assert.equal(installed.status, 0, installed.stderr);
  assert(installed.json);

  step = 4;
  const record = await plugin();
  const settingsFiles = fileHashes(settingsDir);
  note({installed: record, settings: {exists: settingsFiles !== null, files: settingsFiles}});
  assert.equal(record?.installation?.identity?.kind, 'directory');
  assert.equal(path.normalize(record.path).toLowerCase(), pluginDir.toLowerCase());
  assert.equal(record.enabled, true);
  assert.equal(record.status, 'running');
  assert.equal(settingsFiles, null);

  step = 5;
  await command(['plugin', 'disable', id]);
  const disabled = await plugin();
  note({disabled});
  assert.equal(disabled?.enabled, false);
  assert.equal(disabled.status, 'disabled');

  step = 6;
  await command(['plugin', 'enable', id]);
  const enabled = await plugin();
  note({enabled});
  assert.equal(enabled?.enabled, true);
  assert.equal(enabled.status, 'running');

  step = 7;
  await command(['plugin', 'remove', id]);
  const remaining = await plugin();
  note({remaining, sourceExists: fs.existsSync(pluginDir), settingsExists: fs.existsSync(settingsDir)});
  assert.equal(remaining, null);
  assert(fs.existsSync(pluginDir), 'Directory plugin source was removed');

  step = 8;
  await stopDaemon(env);
  assert(!fs.existsSync(path.join(env.home, 'paseo.pid')), 'Daemon lock remains');
  const offline = await env.cli(install, {timeoutMs: 310000});
  const errorAt = offline.stderr.search(/^\s*\{/m);
  const stderrJson = errorAt === -1 ? null : JSON.parse(offline.stderr.slice(errorAt));
  note({offlineInstall: {status: offline.status, json: offline.json, stderrJson}});
  assert.equal(offline.status, 1);
  assert.equal(stderrJson?.error?.code, 'DAEMON_NOT_RUNNING');

  step = 9;
  note({daemon: await startDaemon(env)});
  const afterRestart = await plugin();
  note({afterRestart});
  assert.equal(afterRestart, null);

  step = 10;
  await stopDaemon(env);
} catch (error) {
  failure = {step, code: error.code ?? (before ? null : 'BLOCKED'), message: error.message};
} finally {
  step = 11;
  try {
    if (env && failure?.code !== 'BLOCKED') await destroyIsolatedEnv(env);
  } catch (error) {
    run.cleanupFailure = error.message;
    failure = {step, code: error.code ?? null, message: error.message};
  }
  try {
    if (before) {
      const after = productionSnapshot(ownership, before.protectedProcesses);
      const differences = compareProduction(before, after);
      note({production: after, differences, rootExists: fs.existsSync(run.root)});
    }
  } catch (error) {
    if (error.differences) note({production: error.after, differences: error.differences});
    run.snapshotFailure = error.message;
    failure = {step, code: error.code ?? 'BLOCKED', message: error.message};
  }
  run.failure = failure ?? null;
  run.exitCode = run.egress?.violations.length || failure?.code === 'EGRESS_BLOCKED' ? 2 : failure ? 1 : 0;
  save();
  if (failure) console.error(JSON.stringify(failure));
  process.exitCode = run.exitCode;
}
