import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {setInterval} from 'node:timers';
import {createIsolatedEnv, startDaemon, stopDaemon, destroyIsolatedEnv, productionSnapshot, compareProduction} from './isolated-env.mjs';
import {makeLocalSource} from './local-git-source.mjs';
import {openEvidence} from './run-evidence.mjs';
import {assertEgress} from './egress.mjs';

const id = 'terminal-claude-provider';
const pause = process.argv[2] === '--pause-after=4';
assert(process.argv.length === (pause ? 3 : 2), 'Usage: node smoke.mjs [--pause-after=4]');
const {repo, run, save, usedPorts} = openEvidence('smoke-evidence.json', {pause});
const ownership = [];

function note(data) {
  if (data.egress) {
    run.egress = data.egress;
    run.daemonLog = data.daemonLog;
    save();
    return;
  }
  if (data.ownership) ownership.push(...data.ownership.tree);
  run.steps.push({step, ...data});
  save();
}

function files(dir, relative = '') {
  const output = {};
  for (const entry of fs.readdirSync(path.join(dir, relative), {withFileTypes: true})) {
    const name = relative ? relative + '/' + entry.name : entry.name;
    if (entry.isDirectory()) {
      Object.assign(output, files(dir, name));
    } else {
      assert(entry.isFile(), 'Expected a regular plugin file: ' + name);
      output[name] = createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
    }
  }
  return output;
}

function versionRoot(env, plugin) {
  const relative = path.relative(env.home, plugin.path).split(path.sep);
  assert.equal(relative.length, 6, plugin.path);
  assert.deepEqual(relative.slice(0, 2), ['plugins', id]);
  assert.match(relative[2], /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i);
  assert.deepEqual(relative.slice(3), ['checkout', 'stage', 'terminal-chat']);
  return path.join(env.home, ...relative.slice(0, 3));
}

let step = 1;
let env;
let before;
try {
  before = productionSnapshot();
  note({production: before});

  step = 2;
  env = createIsolatedEnv({root: run.root, excludePorts: usedPorts, production: before});
  env.observe = note;
  run.port = env.port;
  run.pinnedOpenSsl = env.pinnedOpenSsl;
  async function command(args, timeoutMs) {
    const result = await env.cli([...args, '--json'], {timeoutMs});
    assert.equal(result.status, 0, result.stderr || args.join(' '));
    assert.notEqual(result.json, null, 'Expected JSON from ' + args.join(' '));
    return result.json;
  }
  async function plugin() {
    const listed = await command(['plugin', 'ls']);
    assert(Array.isArray(listed), 'Expected a plugin list');
    return listed.find(item => item.id === id);
  }
  const source = makeLocalSource({root: env.root, fromRepo: repo, commits: ['87f3411', {readmeAppend: '\nIsolated plugin update smoke fixture.\n'}]});
  note({source});
  const daemon = await startDaemon(env);
  note({daemon});

  step = 3;
  const [sha1, sha2] = source.revisions;
  await command(['plugin', 'install', source.url, '--path', source.pluginPath, '--ref', sha1], 310000);

  step = 4;
  const installed = await plugin();
  assert.equal(installed?.installation?.identity?.kind, 'git');
  assert.equal(installed.installation.currentRevision, sha1);
  const oldRoot = versionRoot(env, installed);
  note({installedPath: installed.path, oldRoot, checkpoint: 'step-4-complete'});
  if (pause) {
    console.log(JSON.stringify({checkpoint: 'step-4-complete', root: env.root, pid: process.pid}));
    await new Promise((_, reject) => {
      const timer = setInterval(() => {
        try {
          assertEgress(env);
        } catch (error) {
          clearInterval(timer);
          reject(error);
        }
      }, 100);
    });
  }

  step = 5;
  const sourceFiles = files(path.join(env.root, 'source-tree', source.pluginPath));
  const installedFiles = files(installed.path);
  const added = Object.keys(installedFiles).filter(name => !Object.hasOwn(sourceFiles, name)).sort();
  const missing = Object.keys(sourceFiles).filter(name => !Object.hasOwn(installedFiles, name)).sort();
  const changed = Object.keys(sourceFiles).filter(name => Object.hasOwn(installedFiles, name) && sourceFiles[name] !== installedFiles[name]).sort();
  note({sourceFiles, installedFiles, added, missing, changed});

  step = 6;
  await command(['plugin', 'disable', id]);
  const disabled = await plugin();
  assert.equal(disabled?.enabled, false);
  await command(['plugin', 'enable', id]);
  const enabled = await plugin();
  assert.equal(enabled?.enabled, true);
  note({disabled: {enabled: disabled.enabled, status: disabled.status}, enabled: {enabled: enabled.enabled, status: enabled.status}});

  step = 7;
  await command(['plugin', 'update', id, '--ref', sha2], 310000);
  const updated = await plugin();
  assert.equal(updated?.installation?.currentRevision, sha2);
  const newRoot = versionRoot(env, updated);
  note({updatedPath: updated.path, uuidChanged: oldRoot !== newRoot, oldRootExists: fs.existsSync(oldRoot)});

  step = 8;
  const settings = path.join(env.home, 'plugin-settings', id);
  fs.mkdirSync(settings, {recursive: true});
  fs.writeFileSync(path.join(settings, 'e2e1-probe.txt'), 'E2E1\n', {flag: 'wx'});
  await command(['plugin', 'remove', id]);
  assert.equal(await plugin(), undefined);
  note({settings, settingsExists: fs.existsSync(settings)});

  step = 9;
  await stopDaemon(env);

  step = 10;
  await destroyIsolatedEnv(env);
  const after = productionSnapshot(ownership, before.protectedProcesses);
  note({production: after, differences: compareProduction(before, after), rootExists: fs.existsSync(run.root)});
  run.exitCode = 0;
  save();
} catch (error) {
  run.failure = {step, message: error.message, code: error.code ?? (step === 1 ? 'BLOCKED' : null)};
  try {
    if (env && fs.existsSync(env.root) && error.code !== 'BLOCKED') await destroyIsolatedEnv(env);
  } catch (cleanupError) {
    run.cleanupFailure = cleanupError.message;
    if (cleanupError.code === 'EGRESS_BLOCKED') run.failure.code = cleanupError.code;
  }
  try {
    if (error.differences) {
      note({production: error.after, differences: error.differences, rootExists: fs.existsSync(run.root)});
    } else if (before) {
      const after = productionSnapshot(ownership, before.protectedProcesses);
      note({afterFailure: after, differences: compareProduction(before, after), rootExists: fs.existsSync(run.root)});
    }
  } catch (snapshotError) {
    if (snapshotError.differences) note({production: snapshotError.after, differences: snapshotError.differences});
    run.snapshotFailure = snapshotError.message;
    run.failure.code = 'BLOCKED';
  }
  run.exitCode = run.egress?.violations.length || run.failure.code === 'EGRESS_BLOCKED' ? 2 : 1;
  save();
  console.error(error);
  process.exitCode = run.exitCode;
}
