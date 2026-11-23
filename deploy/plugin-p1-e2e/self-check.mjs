import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {spawnSync} from 'node:child_process';
import {childEnv, cleanupRoot, configureDaemon, createIsolatedEnv, spawnedTree, validateRoot} from './isolated-env.mjs';
import {assertEgress, inspectEgress, isLoopback, readEgress, startEgress} from './egress.mjs';
import {git, node, pathNode, powershell, system32, windows} from './windows-runtime.mjs';

assert.deepEqual(['127.0.0.0', '127.1.2.3', '127.255.255.255', '::1'].map(isLoopback), [true, true, true, true]);
for (const address of ['0.0.0.0', '::', '198.18.0.93', '128.0.0.1', 'localhost', '127.0.0.999', '::ffff:127.0.0.1']) {
  assert.equal(isLoopback(address), false, address);
}

const time = '2026-11-21T10:20:30.0000000Z';
const later = '2026-11-21T10:20:31.0000000Z';
const tree = [
  {pid: 3, parent: 2, createdAt: time, executable: 'C:\\Program Files\\Paseo\\Paseo.exe'},
  {pid: 4, parent: 3, createdAt: later, executable: 'C:\\Users\\fixture\\agy.exe'},
  {pid: 5, parent: 4, createdAt: later, executable: node},
];
const tcp = [
  {pid: 3, state: 2, localAddress: '127.0.0.1', localPort: 22000, remoteAddress: null},
  {pid: 3, state: 5, localAddress: '127.0.0.1', remoteAddress: '198.18.0.93', remotePort: 443},
  {pid: 4, state: 2, localAddress: '::', remoteAddress: null},
  {pid: 5, state: 5, localAddress: '::1', remoteAddress: '::1'},
  {pid: 1, state: 5, localAddress: '10.0.0.1', remoteAddress: '198.18.0.93'},
];
const view = inspectEgress({at: 1, tcp}, tree);
assert.deepEqual(view.violations.map(entry => [entry.kind, entry.process.pid]), [['executable', 4], ['remote', 3], ['listener', 4]]);
assert.equal(view.listeners.length, 2);
assert.equal(view.tcp.length, 4);
assert.deepEqual(inspectEgress({at: 1, tcp: [tcp[0]]}, [tree[0]]).violations, []);
assert.deepEqual(spawnedTree({processes: tree}, {pid: 2, spawnedAt: Date.parse(time)}).map(item => item.pid), [3, 4, 5]);
assert.deepEqual(spawnedTree({processes: tree}, {pid: 3, spawnedAt: Date.parse(time)}).map(item => item.pid), [3, 4, 5]);
assert.deepEqual(spawnedTree({processes: tree}, {pid: 2, spawnedAt: Date.parse(later)}), []);
assert.throws(() => spawnedTree({processes: tree}, {pid: 3, spawnedAt: Date.parse(later)}), /identity changed/);

for (const bad of ['', null, 0, '..', 'D:temp', 'C:\\Windows', 'D:\\CCSwitch\\tmp\\e2e4-' + randomUUID()]) {
  assert.throws(() => validateRoot(bad));
}
for (const prefix of ['e2e1', 'e2e2', 'e2e3']) {
  const root = path.join('D:/CCSwitch/tmp', prefix + '-' + randomUUID());
  assert.equal(validateRoot(root), root);
}
console.log('PASS: network, executable, startup lineage and root predicates');

const root = path.join('D:/CCSwitch/tmp', 'e2e1-' + randomUUID());
try {
  const env = createIsolatedEnv({root});
  const child = childEnv(env);
  assert.deepEqual(child.PATH.split(path.delimiter), [system32, windows, path.dirname(powershell), path.dirname(git), path.dirname(pathNode(root))]);
  const allowed = new Set(['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'SystemDrive', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE',
    'PATH', 'USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'PSModuleAnalysisCachePath']);
  assert(Object.keys(child).every(key => allowed.has(key)));
  for (const key of ['HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP']) {
    assert(child[key].startsWith(path.join(root, 'profile')));
    assert(fs.statSync(child[key]).isDirectory());
  }
  const where = spawnSync(path.join(system32, 'where.exe'), ['git', 'node'], {cwd: root, env: child, encoding: 'utf8', windowsHide: true});
  assert.equal(where.status, 0, where.stderr);
  assert.deepEqual(where.stdout.trim().split(/\r?\n/).map(s => s.toLowerCase()), [git.toLowerCase(), pathNode(root).toLowerCase()]);
  for (const name of ['agy', 'claude', 'codex', 'npm', 'npx']) {
    const result = spawnSync(path.join(system32, 'where.exe'), [name], {cwd: root, env: child, encoding: 'utf8', windowsHide: true});
    assert.equal(result.status, 1, name + ' unexpectedly resolved: ' + result.stdout);
  }
  console.log('PASS: exact isolated PATH, profile and provider exclusion');
  await configureDaemon(env);
  assert(!fs.existsSync(path.join(env.home, 'paseo.pid')));
  const gitPolicy = spawnSync(git, ['config', '--get', 'protocol.allow'], {cwd: root, env: child, encoding: 'utf8', windowsHide: true});
  assert.equal(gitPolicy.status, 0, gitPolicy.stderr);
  assert.equal(gitPolicy.stdout.trim(), 'never');
  console.log('PASS: no-daemon CLI configuration readback and local Git protocol policy');
  await startEgress(env, child);
  const ready = JSON.parse(fs.readFileSync(path.join(root, 'egress-ready.json'), 'utf8'));
  const ids = ready.processes.map(item => item.pid);
  const identityProbe = spawnSync(powershell, ['-NonInteractive', '-NoProfile', '-Command',
    '@(Get-CimInstance Win32_Process -Property ProcessId,CreationDate | Where-Object ProcessId -in ' + ids.join(',') +
    " | ForEach-Object { @{pid=$_.ProcessId;createdAt=$_.CreationDate.ToUniversalTime().ToString('o')} }) | ConvertTo-Json -Compress"],
  {encoding: 'utf8', windowsHide: true});
  assert.equal(identityProbe.status, 0, identityProbe.stderr);
  for (const row of JSON.parse(identityProbe.stdout)) {
    assert.equal(row.createdAt, ready.processes.find(item => item.pid === row.pid)?.createdAt);
  }
  await delay(2800);
  assertEgress(env);
  const samples = readEgress(env).samples;
  assert(samples.length > 3);
  const maxInterval = Math.max(...samples.slice(1).map((sample, index) => sample.at - samples[index].at));
  assert(maxInterval <= 10000, 'Sampler interval exceeded ten seconds: ' + maxInterval);
  console.log(JSON.stringify({samples: samples.length, maxInterval, violations: readEgress(env).violations}));
} finally {
  await cleanupRoot(root);
}
await cleanupRoot(root);
assert(!fs.existsSync(root));
console.log('PASS: no-daemon sampler readiness, cadence and repeated cleanup');
