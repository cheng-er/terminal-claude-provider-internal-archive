import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {test} from 'node:test';
import {createHash, randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {execFileSync} from 'node:child_process';

const root = 'D:\\CCSwitch\\tmp\\e2e2-6cf0c5fa-1663-47f5-838f-de54b56034fa';
const under = (...parts) => path.win32.join(root, ...parts);

test('E1 reviewed input requires a full revision and a selected description', async () => {
  const {readReviewedArgs, reviewedInput} = await import('./world.mjs');
  assert.throws(() => readReviewedArgs([]), {code: 'NEEDS_CONTEXT'});
  assert.throws(() => reviewedInput(), {code: 'NEEDS_CONTEXT'});
  assert.throws(() => reviewedInput({revision: '1234567', descriptions: []}), {code: 'NEEDS_CONTEXT'});
});

test('E1 reviewed description copies are exclusive and compare all three hashes', async () => {
  const {copyReviewedDescription, reviewedInput} = await import('./world.mjs');
  const folder = path.join('D:/CCSwitch/tmp', 'u5-cli-' + randomUUID());
  fs.mkdirSync(folder);
  const source = path.join(folder, 'source.json');
  const copied = path.join(folder, 'copied.json');
  try {
    fs.writeFileSync(source, '{"admissionPin":{"cliVersion":"0.17.3"}}\r\n');
    const sha256 = createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const selected = reviewedInput({revision: 'a'.repeat(40), cliVersion: '0.17.3', descriptions: [source]});
    assert.deepEqual(selected.pin.descriptions, {'0.17.3': sha256});
    assert.match(selected.copies[0].relative, /reviewed-cli-0173\.json$/);
    const proof = copyReviewedDescription({source, sha256}, copied);
    assert.deepEqual([proof.sourceBeforeSha256, proof.sourceAfterSha256, proof.copySha256], Array(3).fill(sha256));
    assert.throws(() => copyReviewedDescription({source, sha256}, copied), {code: 'BLOCKED'});
    fs.appendFileSync(source, ' ');
    assert.throws(() => copyReviewedDescription({source, sha256}, copied + '.new'), {code: 'BLOCKED'});
    assert.equal(fs.existsSync(copied + '.new'), false);
  } finally {
    if (path.dirname(path.resolve(folder)) === path.resolve('D:/CCSwitch/tmp')) fs.rmSync(folder, {recursive: true});
  }
});

const measureTime = '2026-11-23T10:09:22.0000001Z';
const laterMeasureTime = '2026-11-23T10:09:22.0000002Z';
const measurementIdentity = {pid: 80, createdAt: measureTime};
const consoleIdentity = {pid: 82, createdAt: laterMeasureTime};

test('E1 measurement accepts System32 consoles under the verified measurement or sampler', async () => {
  const {checkMeasurementDescendants, verifyMeasurementConsoles} = await import('./measure-hs.mjs');
  const {powershell, system32} = await import('./windows-runtime.mjs');
  const sampler = {pid: 81, parent: 80, createdAt: measureTime, name: 'powershell.exe', executable: powershell};
  const child = {...consoleIdentity, name: 'conhost.exe', executable: path.join(system32, 'conhost.exe')};
  const processes = [measurementIdentity, sampler, {...child, parent: 80}, {...child, pid: 83, parent: 81}];
  const tracked = new Map();
  checkMeasurementDescendants({processes, samplerPid: 81}, 80, tracked);
  assert.deepEqual([...tracked.values()].map(row => [row.pid, row.parent.pid]), [[82, 80], [83, 81]]);
  assert.deepEqual(verifyMeasurementConsoles([...tracked.values()], {}, () => []), {checked: 2});
});

test('E1 a newer PID reuse confirms the original console has exited', async () => {
  const {verifyMeasurementConsoles} = await import('./measure-hs.mjs');
  assert.deepEqual(verifyMeasurementConsoles([{...consoleIdentity, createdAt: measureTime}], {},
    () => [consoleIdentity]), {checked: 1});
});

test('E1 a still-live console blocks measurement cleanup', async () => {
  const {verifyMeasurementConsoles} = await import('./measure-hs.mjs');
  assert.throws(() => verifyMeasurementConsoles([consoleIdentity], {}, () => [consoleIdentity]), {code: 'BLOCKED'});
});

test('E1 unprovable console or sampler identity blocks measurement', async () => {
  const {checkMeasurementDescendants, verifyMeasurementConsoles} = await import('./measure-hs.mjs');
  const child = {...consoleIdentity, parent: 80, name: 'conhost.exe'};
  for (const row of [child, {...child, createdAt: null}, {...child, executable: 'D:/fake/conhost.exe'}]) {
    assert.throws(() => checkMeasurementDescendants({processes: [measurementIdentity, row]}, 80, new Map()), {code: 'BLOCKED'});
  }
  assert.throws(() => verifyMeasurementConsoles([consoleIdentity], {}, () => [{pid: 82}]), {code: 'BLOCKED'});
});

const oldPin = {revision: 'a'.repeat(40), cliVersion: '0.17.3', descriptions: {'0.17.3': 'b'.repeat(64)}};
const p0 = {label: 'P0', daemon: 'running', config: {value: 1}};

test('E2 each opening accepts an identical P0 from the same reviewed world', async () => {
  const {compareOpening} = await import('./e2e3-run.mjs');
  assert.deepEqual(compareOpening(oldPin, {oldPin, P0: p0}, structuredClone(p0)), {equal: true, diffs: []});
});

test('E2 opening reports a single changed configuration field', async () => {
  const {compareOpening} = await import('./e2e3-run.mjs');
  assert.deepEqual(compareOpening(oldPin, {oldPin, P0: p0}, {...p0, config: {value: 2}}),
    {equal: false, diffs: [{key: '/config/value', a: 1, b: 2, allowed: false}]});
});

test('E2 wrong revision, CLI version or description digest stops before opening', async () => {
  const {compareOpening} = await import('./e2e3-run.mjs');
  for (const changes of [{revision: 'b'.repeat(40)}, {cliVersion: '0.16.2'}, {descriptions: {}}]) {
    assert.throws(() => compareOpening(oldPin, {oldPin: {...oldPin, ...changes}, P0: p0}, p0), {code: 'NEEDS_CONTEXT'});
  }
});

const refusedOpen = {durationMs: 5, reason: '宿主缺少 daemon.read 权限。',
  reply: {error: {data: {code: 'DIRECT_MCP_COORDINATOR_NOT_READY'}}}, exit: {code: 0, signal: null}};

test('E3 ten paired samples retain all permissions rejection reasons', async () => {
  const {measureDgPairs} = await import('./measure-dg.mjs');
  const result = await measureDgPairs(async () => 2, async () => refusedOpen);
  assert.equal(result.status, 0);
  assert.equal(result.samples.length, 10);
  assert.equal(result.samples.every(row => row.pinMs === 2 && row.refused.reason === refusedOpen.reason), true);
});

test('E3 one open without the expected refusal yields product failure 3', async () => {
  const {measureDgPairs} = await import('./measure-dg.mjs');
  const result = await measureDgPairs(async () => 2, async index => index === 4 ?
    {...refusedOpen, reason: null, reply: {result: {sessionId: 'unexpected'}}} : refusedOpen);
  assert.equal(result.status, 3);
  assert.equal(result.samples[4].refused.reason, null);
  assert.equal(result.samples.length, 10);
});

test('E3 mismatched bridge PID identity stops safely before an open', async () => {
  const {proveScopedChild, measureDgPairs} = await import('./measure-dg.mjs');
  const executable = 'C:/Program Files/nodejs/node.exe';
  const entry = under('home', 'plugins', 'checkout', 'bridge.mjs');
  const child = {...consoleIdentity, parent: 80, executable, command: `"${executable}" "${entry}" --token`};
  assert.equal(proveScopedChild([measurementIdentity, child], {parentPid: 80, pid: 82,
    executable, entry, token: '--token', started: Date.parse(measureTime)}).pid, 82);
  const result = await measureDgPairs(async () => 2, async () =>
    proveScopedChild([measurementIdentity, {...child, parent: 79}], {parentPid: 80, pid: 82,
      executable, entry, token: '--token', started: Date.parse(measureTime)}));
  assert.equal(result.status, 2);
  assert.equal(result.error.code, 'BLOCKED');
});

const previewFiles = {preview: under('ev', 'b-second', 'migration-rollback-preview.json'),
  lock: under('ev', 'b-second', 'migration.lock')};
const previewRun = {status: 1, code: 1, json: {ok: false, blockers: [{code: 'ACTIVATION_PERMIT_DRIFT'}]},
  writes: {equal: true, outside: [], outputs: ['ev/b-second/migration-rollback-preview.json', 'ev/b-second/migration.lock']}};

test('E4 rejects the tampered permit with two allowed evidence paths and no apply', async () => {
  const {checkRefusedRollback, withTamperedPermit} = await import('./e2e3-run.mjs');
  const file = path.join('D:/CCSwitch/tmp', 'u5-permit-' + randomUUID() + '.json');
  const initial = '{"v":1}';
  fs.writeFileSync(file, initial, {flag: 'wx'});
  try {
    const outcome = await withTamperedPermit(file, () => {
      assert.equal(fs.readFileSync(file, 'utf8'), initial + '\n');
      return checkRefusedRollback(root, previewFiles, previewRun, {equal: true}, {lock: false, journal: false});
    });
    assert.equal(outcome.ok, true);
    assert.deepEqual(outcome.blockers, ['ACTIVATION_PERMIT_DRIFT']);
    assert.equal(outcome.applied, false);
    assert.notEqual(outcome.fixture.originalSha256, outcome.fixture.tamperedSha256);
    assert.equal(fs.readFileSync(file, 'utf8'), initial);
    await assert.rejects(withTamperedPermit(file, () => { throw Error('preview failure'); }), /preview failure/);
    assert.equal(fs.readFileSync(file, 'utf8'), initial);
  } finally {
    fs.unlinkSync(file);
  }
});

test('E4 historical null or wrong process exit is a product failure', async () => {
  const {checkRefusedRollback} = await import('./e2e3-run.mjs');
  for (const run of [{...previewRun, code: null}, {...previewRun, status: 2}]) {
    assert.equal(checkRefusedRollback(root, previewFiles, run, {equal: true}, {lock: false, journal: false}).ok, false);
  }
});

test('E4 extra writes, changed product bytes, a held lock or a journal fail', async () => {
  const {checkRefusedRollback} = await import('./e2e3-run.mjs');
  const extra = {...previewRun, writes: {...previewRun.writes, outputs: [...previewRun.writes.outputs, 'ev/b-second/extra.json']}};
  for (const [run, compared, ending] of [[extra, {equal: true}, {lock: false, journal: false}],
    [previewRun, {equal: false}, {lock: false, journal: false}],
    [previewRun, {equal: true}, {lock: true, journal: false}],
    [previewRun, {equal: true}, {lock: false, journal: true}]]) {
    assert.equal(checkRefusedRollback(root, previewFiles, run, compared, ending).ok, false);
  }
});

const resumeStop = {id: 'quiesce-writers', state: 'pending', code: 'MIGRATION_WRITERS_ALIVE'};
const resumeHash = 'c'.repeat(64);
const interruptedJournal = {status: 'interrupted', reviewHash: resumeHash, actions: [
  {id: 'quiesce-disable-plugin', state: 'done'}, {id: 'quiesce-stop-daemon', state: 'done'}, resumeStop]};

test('E5 controlled writer refusal needs an interrupted journal with the original reviewHash', async () => {
  const {checkWriterInterruption} = await import('./e2e3-run.mjs');
  const run = {code: resumeStop.code};
  assert.equal(checkWriterInterruption(run, interruptedJournal, resumeHash), true);
  assert.equal(checkWriterInterruption(run, null, resumeHash), false);
  assert.equal(checkWriterInterruption(run, {...interruptedJournal, reviewHash: 'different'}, resumeHash), false);
});

test('E5 journal resume keeps the same stop and reviewHash without writes', async () => {
  const {checkWriterResume} = await import('./e2e3-run.mjs');
  const run = {json: {reviewHash: resumeHash, resume: true, stoppedAt: resumeStop}, writes: {equal: true, outputs: []}};
  assert.equal(checkWriterResume({ok: true, run}, resumeHash), true);
  assert.equal(checkWriterResume({ok: true, run: {...run, writes: {equal: true, outputs: ['extra']}}}, resumeHash), false);
});

test('E5 unavailable preconditions are recorded as uncovered and cannot yield a passing run', async () => {
  const {scenarioVerdict, scenarioExit} = await import('./e2e3-run.mjs');
  assert.equal(scenarioVerdict({uncovered: 'isolated writer not available'}), 'uncovered');
  assert.equal(scenarioExit([{conclusion: 'pass'}, {conclusion: 'uncovered'}]), 3);
  assert.equal(scenarioExit([{conclusion: 'pass'}, {conclusion: 'skipped'}]), 0);
});

test('DS puts archived agents in the Paseo directory for their cwd', async () => {
  const {paseoProjectDir} = await import('./e2e3-fixtures.mjs');
  assert.equal(paseoProjectDir('D:\\CCSwitch\\tmp\\e2e3-fixture\\home'), 'D-CCSwitch-tmp-e2e3-fixture-home');
  assert.equal(paseoProjectDir('D:\\'), 'D');
  assert.equal(paseoProjectDir('\\\\host\\share\\folder\\'), 'host-share-folder');
});

test('DS takes its baseline after daemon serialization and protects both ended run hashes', async () => {
  const {disposeLegacy} = await import('./e2e3-fixtures.mjs');
  const {checkOrdinaryPath, validateRunRoot} = await import('./isolated-env-ext.mjs');
  const scratch = path.join('D:/CCSwitch/tmp', 'e2e3-' + randomUUID());
  const home = path.join(scratch, 'home');
  const registry = path.join(scratch, 'registry');
  const agents = path.join(home, 'agents', home.replace(/^([A-Za-z]):/, '$1').replace(/[/\\]+/g, '-'));
  const spec = {};
  const ended = ['runs/one.json', 'runs/two.json'].map(file => ({file, endReason: 'maintenance-exit',
    sha256: createHash('sha256').update(file).digest('hex')}));
  const ids = ['e2e3-ds-1', 'e2e3-ds-2'];
  const steps = [];
  const records = ids.map(id => ({id, cwd: home, provider: 'terminal-claude', archivedAt: '2026-11-22T00:00:00Z'}));
  let alterSecondRun = false;
  let appendRestartFlag = false;
  const runtime = {
    preProduct: async (_env, checked) => { assert.equal(checked, spec); steps.push('guard'); },
    runChild: async () => {
      for (const {file} of ended) fs.writeFileSync(path.join(registry, file), file);
      for (const record of records) fs.writeFileSync(path.join(agents, record.id + '.json'), JSON.stringify(record));
      steps.push('dispose');
      return {status: 0, json: {ok: true, ended, runFile: ended[0].file, runHash: ended[0].sha256}};
    },
    afterProduct: async () => { steps.push('audit'); return {}; },
    stopDaemon: async () => { steps.push('stop'); },
    startDaemon: async (_env, options) => {
      assert.deepEqual(options, {configure: false});
      steps.push('start');
      for (const record of records) {
        const {archivedAt, ...identity} = record;
        const parsed = {...identity, labels: {}, metadata: {}, lastStatus: 'closed'};
        const persistence = {provider: record.provider, sessionId: 'terminal-' + record.id};
        const serialized = appendRestartFlag ? {...parsed, persistence, archivedAt, resumeOnStartup: false} :
          {...parsed, resumeOnStartup: false, persistence, archivedAt};
        fs.writeFileSync(path.join(agents, record.id + '.json'), JSON.stringify(serialized, null, 2));
      }
      if (alterSecondRun) fs.writeFileSync(path.join(registry, ended[1].file), 'changed');
      return {pid: 12};
    },
    quick: () => ({}),
  };
  validateRunRoot(scratch);
  checkOrdinaryPath(scratch);
  fs.mkdirSync(scratch);
  try {
    for (const dir of [agents, path.join(registry, 'runs'), path.join(scratch, 'specs')]) fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(path.join(registry, 'bindings.json'), '{}');
    const world = {env: {root: scratch, home}, runtime, tools: {tool1: scratch}, paths: {registry}, base: {}, active: {spec}};
    const result = await disposeLegacy(world);
    assert.deepEqual(steps, ['guard', 'dispose', 'audit', 'guard', 'stop', 'start']);
    assert.equal(result.ok, true);
    assert.deepEqual(result.normalization.agents.map(row => path.basename(row.file)), ids.map(id => id + '.json'));
    fs.unlinkSync(path.join(scratch, 'specs/e2e3-dispose.json'));
    alterSecondRun = true;
    const changed = await disposeLegacy(world);
    assert.equal(changed.ok, false);
    assert.equal(changed.code, 'DS_BASELINE_DRIFT');
    assert.deepEqual(changed.normalization.changedRuns, [ended[1].file]);
    fs.unlinkSync(path.join(scratch, 'specs/e2e3-dispose.json'));
    alterSecondRun = false;
    appendRestartFlag = true;
    const unstable = await disposeLegacy(world);
    assert.equal(unstable.ok, false);
    assert.equal(unstable.code, 'DS_BASELINE_DRIFT');
    assert.equal(unstable.normalization.agents.every(agent => !agent.serialized), true);
  } finally {
    validateRunRoot(fs.realpathSync(scratch));
    fs.rmSync(scratch, {recursive: true});
  }
});

test('rollback cuts select the action and interrupt only at the specified boundary', async () => {
  const {wrapActionFactory} = await import('./driver.mjs');
  for (const [at, expected] of [
    ['apply-entry', ['plan', 'cut', 'apply', 'verify']],
    ['apply-exit', ['plan', 'apply', 'cut', 'verify']],
    ['verify-entry', ['plan', 'apply', 'cut', 'verify']],
  ]) {
    const events = [];
    const cut = {kind: 'action', name: 'undo', at, occurrence: 1};
    const factory = wrapActionFactory(() => ({
      id: 'undo',
      plan: () => events.push('plan'),
      apply: () => events.push('apply'),
      verify: () => events.push('verify'),
    }), cut, point => {
      assert.deepEqual(point, cut);
      events.push('cut');
    }, id => assert.equal(id, 'undo'));
    const action = factory('undo', {});
    await action.plan();
    await action.apply();
    await action.verify();
    assert.deepEqual(events, expected);
  }
  assert.throws(() => wrapActionFactory(() => {}, {kind: 'action', name: 'undo', at: 'plan', occurrence: 1}), {code: 'E2E_CUT_INVALID'});
});

test('rollback inventory preserves the synchronous writer guard and rechecks exited identities', async () => {
  const {buildDriverHooks} = await import('./driver-child.mjs');
  const writer = {pid: 101, createdAt: '2026-11-21T00:00:00.0000000Z'};
  const exited = {...writer, pid: 102};
  const hooks = buildDriverHooks({env, inventory: 'narrowed', actionFactory: () => {},
    cli: {createPluginCli: () => ({})},
    wiring: {createMigrationDeps: () => ({inventory: () => ({desktop: [writer, exited]})}), pluginCliOptions: () => ({})},
    inventoryContext: () => ({root, current: [], runIdentities: [], adopted: [], production: [], productionRoots: []}),
    inventoryRecheck: () => [writer], onAudit() {}, onDropped() {},
  });
  assert.deepEqual(hooks.createDeps({}).inventory({}), {desktop: [writer]});
});

test('audited directory reinstallation accepts only the reviewed rollback directory', async () => {
  const {validatePaseoArgs} = await import('./driver.mjs');
  const directory = spec().liveDirectoryPlugin;
  const base = ['--disable-warning=DEP0040', path.win32.join(official, 'resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js'),
    'node-script', path.win32.join(official, 'resources/app.asar/node_modules/@getpaseo/cli/dist/index.js'), 'plugin', 'install'];
  const validate = (target, options) => validatePaseoArgs(path.win32.join(official, 'Paseo.exe'),
    [...base, target, '--id', 'terminal-claude-provider', '--json', '--home', home], env, options);
  assert.deepEqual(validate(directory, {directory}), {mutating: true});
  assert.throws(() => validate(directory), {code: 'E2E_PASEO_ARGV'});
  assert.throws(() => validate(under('other'), {directory}), {code: 'E2E_PASEO_ARGV'});
});

test('rollback comparison permits only new state and explicitly supported daemon and plugin observations', async () => {
  const {compareRollback} = await import('./rollback-snapshot.mjs');
  const plugin = {path: '<ROOT>/tc/install/provider', enabled: true, status: 'running', identity: {kind: 'directory'}};
  const before = {config: {pluginsEnabled: true}, state: {'original': 'a'}, registry: {'old': 'a'},
    daemon: 'running', plugin, maintenance: null, permit: null, projections: null, gitInstall: null};
  const after = {...before, state: {...before.state, 'archive/': 'directory', 'archive/manifest.json': 'b'}, daemon: 'stopped', plugin: null};
  const result = compareRollback(before, after, {daemon: 'stopped'});
  assert.equal(result.equal, true);
  assert.deepEqual(result.addedState, ['archive/manifest.json']);
  assert.equal(compareRollback(before, {...after, state: {...after.state, original: 'changed'}}, {daemon: 'stopped'}).equal, false);
  assert.equal(compareRollback(before, {...after, registry: {old: 'changed'}}, {daemon: 'stopped'}).equal, false);
  assert.equal(compareRollback(before, {...after, config: {pluginsEnabled: false}}, {daemon: 'stopped'}).equal, false);
  assert.equal(compareRollback(before, {...after, daemon: 'running'}, {daemon: 'stopped'}).equal, false);
  assert.equal(compareRollback(before, {...after, plugin}, {daemon: 'stopped'}).equal, false);
  assert.equal(compareRollback(before, {...before, plugin: {...plugin, enabled: false}}, {daemon: 'running'}).equal, false);
  assert.equal(compareRollback(before, {...before, maintenance: {}}, {daemon: 'running'}).equal, false);
  assert.equal(compareRollback(before, before, {daemon: 'running'}).equal, true);
});

test('HS counts one miss per invocation and DG reports nearest-rank timing statistics', async () => {
  const {cacheObservation, hitStatistics} = await import('./measure-hs.mjs');
  const {timingStatistics, openBreakdown} = await import('./measure-dg.mjs');
  const first = new Map([['home', {dev: 1n, ino: 2n, mtimeNs: 3n, ctimeNs: 4n}]]);
  const next = new Map([['home', {dev: 1n, ino: 2n, mtimeNs: 5n, ctimeNs: 6n}]]);
  assert.deepEqual(cacheObservation(first, next), [{path: 'home', changed: ['mtimeNs', 'ctimeNs']}]);
  assert.deepEqual(hitStatistics([{miss: true}, {miss: false}, {miss: false}, {miss: true}]), {calls: 4, misses: 2, hitRate: 0.5});
  assert.deepEqual(timingStatistics([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]), {p50: 5, p95: 10, max: 10});
  assert.deepEqual(openBreakdown([1, 2], [4, 6]), {pin: {p50: 1, p95: 2, max: 2}, refused: {p50: 4, p95: 6, max: 6},
    estimatedHost: {p50: 3, p95: 4, max: 4}, daemonWaitFraction: 0.3, method: 'paired-sample-subtraction'});
});

const home = under('home');
const official = 'C:\\Program Files\\Paseo';
const env = {root, home};

function spec() {
  return {
    home, config: under('home', 'config.json'), paseoInstallRoot: official,
    source: under('tool-1', 'stage', 'terminal-chat'), reviewedCli: under('tool-1', 'reviewed-cli.json'),
    nodePath: 'C:\\Program Files\\nodejs\\node.exe', claudePath: under('no-claude', 'claude.exe'),
    state: under('tc', 'state'), stateRoot: under('tc', 'state'), registry: under('tc', 'registry'),
    install: under('tc', 'install'), privateRoot: under('tc', 'private'),
    oldRuntime: under('tc', 'state', 'terminal-chat-runtime.json'), settings: under('claude', 'settings.json'),
    legacyManifest: under('tc', 'state', 'backup-manifest.json'), evidence: under('ev', 'migrate'),
    backup: under('bk', 'migrate'), rollbackArtifact: {path: under('artifacts', 'r7b-stage.tar')},
    remote: 'file:///' + under('source-repo').replaceAll('\\', '/'), protectedPaths: [under('tc', 'registry')],
    liveDirectoryPlugin: under('tc', 'install', 'provider'), legacyHistory: {
      sourceRoot: under('tc', 'state', 'legacy-snapshot'), archiveParent: under('tc', 'state', 'legacy-archive'),
    },
  };
}

test('sampler accepts an incomplete final frame after our stop and journals its source', async () => {
  const {samplerFrames} = await import('./egress.mjs');
  const partial = '{"processes":[';
  const frames = [];
  for await (const frame of samplerFrames(Readable.from([Buffer.from(partial)]), () => true)) frames.push(frame);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].coverage.kind, 'sampler-stop-tail');
  assert.deepEqual(frames[0].incident, {
    source: 'sampler-stdout', bytes: Buffer.byteLength(partial), head: partial, tail: partial,
    stopping: true, message: 'Unexpected end of JSON input',
  });
});

test('sampler blocks an incomplete delimited frame even while stopping', async () => {
  const {samplerFrames} = await import('./egress.mjs');
  const next = '{"startedAt":1,"at":2,"processes":[],"tcp":[]}\n';
  for (const [bytes, stopping] of [['{"processes":[\r\n' + next, true], ['{"processes":[', false], ['{"a":0x', true]]) {
    const frames = samplerFrames(Readable.from([Buffer.from(bytes)]), () => stopping);
    await assert.rejects(frames.next(), error => error.incidents.length === 1 &&
      error.incidents[0].source === 'sampler-stdout' && error.incidents[0].stopping === stopping);
  }
});

test('sampler treats CRLF split across chunks as one frame boundary', async () => {
  const {samplerFrames} = await import('./egress.mjs');
  const text = '{"startedAt":1,"at":2,"processes":[],"tcp":[]}';
  const frames = [];
  for await (const frame of samplerFrames(Readable.from([Buffer.from(text + '\r'), Buffer.from('\n')]), () => false)) frames.push(frame);
  assert.deepEqual(frames, [{sample: JSON.parse(text)}]);
});

const reusedParent = {pid: 38840, createdAt: '2026-11-23T00:54:21.2573220Z', executable: 'C:/Git/git.exe'};
const unreadableWidget = {pid: 24708, parent: reusedParent.pid, snapshotName: 'clouddrive_desktop_widget.exe',
  failedQuery: 'OpenProcess', nativeError: 5};
const olderWidget = {pid: unreadableWidget.pid, name: unreadableWidget.snapshotName, createdAt: '2026-11-19T07:30:56.2877870Z'};

async function inspectWidget({baseline = [], cim = []} = {}) {
  const {inspectEgress, keepTree, resolveProcessTimes, settleUnreadable} = await import('./egress.mjs');
  const state = {drivers: [reusedParent], preexistingProcesses: baseline};
  const seen = new Set();
  let priorTimes = new Map();
  let pending = new Map();
  let observed;
  for (const at of [Date.parse(reusedParent.createdAt) + 1000, Date.parse(reusedParent.createdAt) + 1100]) {
    const current = resolveProcessTimes({at, processes: [reusedParent, unreadableWidget], tcp: [], cim}, state, priorTimes);
    priorTimes = current.next;
    const excluded = [];
    const scope = keepTree(current.sample, state, seen, excluded, pending);
    const result = inspectEgress(current.sample, scope, [reusedParent.executable]);
    const settled = settleUnreadable(current.sample, result.unreadable, pending, {excluded});
    pending = settled.pending;
    observed = {scope, settled, excluded};
  }
  return observed;
}

test('a corroborated candidate older than its verified parent is excluded with identity evidence', async () => {
  const {scope, settled, excluded} = await inspectWidget({baseline: [olderWidget], cim: [olderWidget]});
  assert.deepEqual(scope.map(row => row.pid), [reusedParent.pid]);
  assert.deepEqual(settled.violations, []);
  assert.equal(excluded.length, 1);
  assert.equal(excluded[0].source, 'baseline');
  assert.equal(excluded[0].createdAt, olderWidget.createdAt);
  assert.equal(excluded[0].parentPid, reusedParent.pid);
  assert.equal(excluded[0].parentCreatedAt, reusedParent.createdAt);
  assert.ok(excluded[0].differenceMs > 0);
  const withCimOnly = await inspectWidget({cim: [olderWidget]});
  assert.equal(withCimOnly.excluded[0].source, 'cim');
  assert.deepEqual(withCimOnly.settled.violations, []);
});

test('an unreadable candidate with no creation evidence remains a coverage gap', async () => {
  const {settled, excluded} = await inspectWidget();
  assert.deepEqual(excluded, []);
  assert.equal(settled.violations[0].kind, 'coverage-gap');
});

test('a candidate created after the verified parent remains in scope', async () => {
  const younger = {...olderWidget, createdAt: '2026-11-23T00:54:21.4573220Z'};
  const {scope, settled, excluded} = await inspectWidget({cim: [younger]});
  assert.deepEqual(excluded, []);
  assert.equal(scope.find(row => row.pid === unreadableWidget.pid).createdAt, younger.createdAt);
  assert.equal(settled.violations[0].kind, 'coverage-gap');
});

test('conflicting creation times keep an unreadable candidate blocked', async () => {
  const conflict = {...olderWidget, createdAt: '2026-11-23T00:54:21.4573220Z'};
  const {scope, settled, excluded} = await inspectWidget({baseline: [olderWidget], cim: [conflict]});
  assert.deepEqual(excluded, []);
  assert.ok(scope.some(row => row.pid === unreadableWidget.pid));
  assert.equal(settled.violations.find(row => row.process.pid === unreadableWidget.pid)?.reason, 'conflicting-creation-time');
});

test('partial isolation state is retried and the successful reread is counted', async () => {
  const {readMonitorState} = await import('./egress.mjs');
  const reads = ['{"drivers":', '{"drivers":[]}'];
  const result = await readMonitorState(() => reads.shift(), () => false, async () => {});
  assert.deepEqual(result.state, {drivers: []});
  assert.equal(result.retries, 1);
  assert.equal(result.incidents[0].source, 'env-state.json');
  assert.equal(result.incidents[0].bytes, Buffer.byteLength('{"drivers":'));
  assert.equal(result.incidents[0].stopping, false);
});

test('isolation state blocks after all five rereads fail to parse', async () => {
  const {readMonitorState} = await import('./egress.mjs');
  let reads = 0;
  await assert.rejects(readMonitorState(() => {
    reads++;
    return '{"drivers":';
  }, () => false, async () => {}), error => error.retries === 5 &&
    error.incidents.length === 6 && error.incidents.every(row => row.source === 'env-state.json'));
  assert.equal(reads, 6);
});

test('spec paths stay within this root and retain the isolated endpoint and official install', async () => {
  const {validateSpecPaths} = await import('./isolated-env-ext.mjs');
  assert.doesNotThrow(() => validateSpecPaths(env, spec()));
  assert.doesNotThrow(() => validateSpecPaths(env, {...spec(), paseoInstallRoot: 'c:/program files/paseo/'}));
  for (const change of [
    {settings: 'C:\\Users\\other\\.claude\\settings.json'}, {state: under('..', 'other')},
    {stateRoot: root}, {home: under('different-home')}, {paseoInstallRoot: under('Paseo')},
    {config: under('home', 'config.json:other')}, {config: under('home', 'alt.json')},
    {remote: 'https://example.invalid/source-repo'}, {remote: 'file:///C:/elsewhere/repo'},
    {legacyHistory: {...spec().legacyHistory, archiveParent: 'D:\\CCSwitch\\RemoteAgent'}},
    {protectedPaths: ['D:\\CCSwitch']}, {claudePath: under('bin', 'claude.exe')},
  ]) {
    assert.throws(() => validateSpecPaths(env, {...spec(), ...change}), {code: 'E2E_SPEC_PATH'});
  }
});

test('inventory keeps this run before considering production and retains unknown identities', async () => {
  const {narrowInventory} = await import('./driver.mjs');
  const createdAt = '2026-11-21T00:00:01.0000000Z';
  const row = (pid, parent, extra = {}) => ({pid, createdAt, parent, exe: 'C:\\Program Files\\Paseo\\Paseo.exe', ...extra});
  const desktop = row(1, 0);
  const runner = row(2, 1);
  const rows = [row(3, 2), row(4, 1, {exe: under('bin', 'node.exe')}), row(5, 1, {command: 'private text'}),
    row(6, 0), row(7, 0), row(8, 1), row(9, 1, {command: `node "${under('driver.mjs')}"`}),
    row(10, 1, {command: `node "${root}-other\\driver.mjs"`})];
  const result = narrowInventory({desktop: rows}, {
    root, current: [desktop, runner, ...rows], runIdentities: [runner], adopted: [row(8, 0)],
    production: [row(3, 0), row(6, 0), row(7, 0, {createdAt: '2026-11-20T00:00:00Z'})], productionRoots: [desktop],
  });
  assert.deepEqual(result.inventory.desktop.map(item => item.pid), [3, 4, 7, 8, 9]);
  assert.deepEqual(result.dropped.map(item => item.pid), [5, 6, 10]);
  assert.deepEqual(result.retainedUnknown, {desktop: 1});
  assert.deepEqual(result.retainedUnknownRows.map(item => item.pid), [7]);
  assert.match(result.retainedUnknownRows[0].commandSha256, /^[a-f0-9]{64}$/);
  assert.deepEqual(Object.keys(result.dropped[0]).sort(), ['bucket', 'commandSha256', 'createdAt', 'exe', 'pid']);
  assert.match(result.dropped[0].commandSha256, /^[0-9a-f]{64}$/);
});

test('new Paseo writers require all four exclusion proofs', async () => {
  const {narrowInventory} = await import('./driver.mjs');
  const old = '2026-11-21T00:00:00.0000000Z';
  const after = '2026-11-21T00:00:02.0000000Z';
  const exe = official + '\\Paseo.exe';
  const shell = {pid: 100, parent: 0, createdAt: old, executable: 'C:\\Windows\\System32\\cmd.exe'};
  const run = {pid: 101, parent: 100, createdAt: after};
  const row = (pid, parent, options = {}) => ({pid, parent, createdAt: after, exe, command: 'paseo worker', ...options});
  const rows = [row(102, 100), row(103, 0, {createdAt: old}), row(104, 100),
    row(105, 100, {command: 'paseo --home file:///' + home.replaceAll('\\', '/')}), row(106, 101),
    row(107, 0), row(108, 100, {command: null}), row(109, 101, {createdAt: old})];
  const common = {root, current: [shell, run, ...rows], runIdentities: [run], adopted: [], production: [], productionRoots: [],
    runStartedAt: Date.parse('2026-11-21T00:00:01Z'), ports: [23456, 23457, 23458]};
  const result = narrowInventory({desktop: rows}, {...common, portOwners: [104]});
  assert.deepEqual(result.dropped.map(item => [item.pid, item.basis]), [[102, [1, 2, 3, 4]], [103, [1, 2, 3, 4]], [109, [1, 2, 3, 4]]]);
  assert.deepEqual(result.inventory.desktop.map(item => item.pid), [104, 105, 106, 107, 108]);
  assert.deepEqual(result.retainedUnknownRows.find(item => item.pid === 107).checked, [1, 2, 3]);
  assert.ok(!JSON.stringify(result.dropped).includes('paseo worker'));
  assert.deepEqual(narrowInventory({desktop: [rows[0]]}, common).dropped, []);
});

test('inventory rechecks unknown rows and drops only identities proved to have exited', async () => {
  const {recheckUnknownInventory} = await import('./driver.mjs');
  const createdAt = '2026-11-21T00:00:02.0000002Z';
  const exe = official + '\\Paseo.exe';
  const row = pid => ({pid, createdAt, exe});
  const desktop = [10, 11, 12, 13, 14, 15].map(row);
  const unknown = desktop.slice(0, -1).map(item => ({...item, bucket: 'desktop', commandSha256: 'a'.repeat(64), checked: [1]}));
  const filtered = {inventory: {desktop}, dropped: [], retainedUnknownRows: unknown, retainedUnknown: {desktop: 5}};
  const result = await recheckUnknownInventory(filtered, pids => {
    assert.deepEqual(pids, [10, 11, 12, 13, 14]);
    return [{...row(11), createdAt: '2026-11-21T00:00:02.0000003Z'}, row(12),
      {...row(13), createdAt: null}, {...row(14), createdAt: '2026-11-21T00:00:02.0000001Z'}];
  });
  assert.deepEqual(result.inventory.desktop.map(item => item.pid), [12, 13, 14, 15]);
  assert.deepEqual(result.retainedUnknown, {desktop: 3});
  assert.deepEqual(result.dropped.map(item => [item.pid, item.reason]), [[10, 'exited-at-inventory'], [11, 'exited-at-inventory']]);
  assert.deepEqual(Object.keys(result.dropped[0]).sort(), ['bucket', 'commandSha256', 'createdAt', 'exe', 'pid', 'reason']);
  await assert.rejects(recheckUnknownInventory(filtered, () => { throw new Error('CIM unavailable'); }), /CIM unavailable/);
});

test('the original product inventory does not invoke narrowing or the exit recheck', async () => {
  const {buildDriverHooks} = await import('./driver-child.mjs');
  const original = {desktop: [{pid: 42}]};
  const unexpected = () => assert.fail('unexpected narrowing callback');
  const hooks = buildDriverHooks({env, inventory: 'product', inventoryContext: unexpected, inventoryRecheck: unexpected,
    onAudit: unexpected, onDropped: unexpected, onInventory: unexpected, cli: {createPluginCli: () => ({})},
    wiring: {createMigrationDeps: () => ({inventory: () => original}), pluginCliOptions: () => ({})}});
  assert.equal(await hooks.createDeps(spec()).inventory({}), original);
});

test('audit rejects forbidden commands before the runner and records a scoped mutation', async () => {
  const {auditRunner, validatePaseoArgs} = await import('./driver.mjs');
  const exe = path.win32.join(official, 'Paseo.exe');
  const prefix = ['--disable-warning=DEP0040',
    path.win32.join(official, 'resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js'), 'node-script',
    path.win32.join(official, 'resources/app.asar/node_modules/@getpaseo/cli/dist/index.js')];
  const scoped = ['--json', '--home', home];
  const args = [...prefix, 'plugin', 'disable', 'terminal-claude-provider', ...scoped];
  assert.equal(validatePaseoArgs(exe, args, env).mutating, true);
  assert.equal(validatePaseoArgs(exe, [...prefix, 'daemon', 'status', ...scoped], env).mutating, false);
  const audit = [];
  let calls = 0;
  const run = auditRunner(env, async () => { calls++; return {code: 0}; }, entry => audit.push(entry));
  for (const rejected of [args.slice(0, -2), [...args, '--host=bad'], [...args, '--yes'],
    [...args, '--force'], [...args, '--keep-terminals'], [...args, '--home=' + home],
    [...args, '--home', home], [...args.slice(0, -1), under('not-home')],
    [...prefix, 'daemon', 'config', 'get', 'daemon.listen', ...scoped],
    [...prefix, 'daemon', 'config', 'set', 'agents.providers', '{}', ...scoped],
    [...prefix, 'plugin', 'install', 'https://example.invalid/repo', ...scoped],
    [...prefix, 'agent', 'create', ...scoped]]) {
    await assert.rejects(run(exe, rejected, {timeoutMs: 90_000}), {code: 'E2E_PASEO_ARGV'});
  }
  await assert.rejects(run('paseo', args, {timeoutMs: 90_000}), {code: 'E2E_PASEO_ARGV'});
  assert.equal(calls, 0);
  await run(exe, args, {timeoutMs: 90_000});
  await run(exe, [...prefix, 'daemon', 'config', 'get', 'agents.providers', ...scoped], {timeoutMs: 90_000});
  assert.equal(calls, 2);
  assert.deepEqual(audit.map(({code, mutating}) => [code, mutating]), [[0, true], [0, false]]);
});

test('C0 through C3 wrap the corresponding boundary and action cuts fail closed', async () => {
  const {wrapStepFactory} = await import('./driver.mjs');
  const point = occurrence => ({kind: 'step', name: 'target', occurrence});
  for (const [at, output] of Object.entries({
    plan: ['cut', 'plan', 'apply', 'verify'], 'apply-entry': ['plan', 'cut', 'apply', 'verify'],
    'apply-exit': ['plan', 'apply', 'cut', 'verify'], 'verify-entry': ['plan', 'apply', 'cut', 'verify'],
  })) {
    const events = [];
    const base = () => ({plan: () => events.push('plan'), apply: () => events.push('apply'),
      verify: () => events.push('verify'), final: () => 'untouched'});
    const factory = wrapStepFactory(base, {...point(1), at}, () => events.push('cut'));
    const step = factory('target', {});
    await step.plan();
    await step.apply();
    await step.verify();
    assert.deepEqual(events, output, at);
    assert.equal(step.final(), 'untouched');
    if (at === 'verify-entry') {
      events.length = 0;
      const resumed = factory('target', {});
      await resumed.verify();
      assert.deepEqual(events, ['verify']);
    }
  }
  assert.throws(() => wrapStepFactory(() => {}, {...point(1), kind: 'action', at: 'plan'}, () => {}),
    {code: 'E2E_CUT_KIND_UNSUPPORTED'});
});

test('normalized snapshots preserve semantic differences and report allowed differences', async () => {
  const {normalizeSnapshot, compareSnapshots} = await import('./snapshot.mjs');
  const sha1 = 'a'.repeat(40);
  const uuid = 'a219076f-c0e1-430b-aec1-76790829e49e';
  const context = {root, ports: {daemon: 23456, hook: 23457, https: 23458}, revisions: [sha1, 'b'.repeat(40)]};
  const raw = {url: 'ws://127.0.0.1:23456/ws', port: 23457, sha: sha1,
    path: under('home', 'plugins', 'terminal-claude-provider', uuid, 'checkout'), other: uuid};
  const value = normalizeSnapshot(raw, context);
  assert.deepEqual(value, {url: 'ws://127.0.0.1:<PORT:daemon>/ws', port: '<PORT:hook>', sha: '<SHA1>',
    path: '<ROOT>/home/plugins/terminal-claude-provider/<UUID>/checkout', other: uuid});
  assert.deepEqual(compareSnapshots(value, {...value, extra: true}, {allow: ['/extra']}),
    {equal: true, diffs: [{key: '/extra', a: undefined, b: true, allowed: true}]});
  assert.equal(compareSnapshots(value, {...value, port: 0}).equal, false);
});

test('generated receipt fields normalize only when their proofs match', async () => {
  const {normalizeReceiptFields} = await import('./snapshot.mjs');
  const s = spec();
  const id = 'a219076f-c0e1-430b-aec1-76790829e49e';
  const file = name => path.join(s.privateRoot, id, name);
  const digest = 'a'.repeat(64);
  const other = 'b'.repeat(64);
  const files = Object.fromEntries(['record.json', 'key.pem', 'cert.pem', 'ca.pem'].map(name => [file(name), digest]));
  const ref = {version: 1, kind: 'registry-tls', id, sha256: digest};
  const value = {runtime: {nativeMcpTlsRef: ref}, state: {'backup-manifest.json': {v: 2, predecessorSha256: other}}};
  const proofs = {privateRoot: s.privateRoot, legacyManifest: 'backup-manifest.json', legacyManifestBefore: other, rawDigest: file => files[file]};
  const normalized = normalizeReceiptFields(value, proofs);
  assert.equal(normalized.runtime.nativeMcpTlsRef.id, '<TLS_ID>');
  assert.equal(normalized.state['backup-manifest.json'].predecessorSha256, '<R7B_PREDECESSOR_SHA256>');
  delete files[file('key.pem')];
  assert.deepEqual(normalizeReceiptFields(value, {...proofs, legacyManifestBefore: digest}), value);
});

test('PowerShell cache path is inherited from the isolated harness directory', async () => {
  const {childEnv, validateRoot} = await import('./isolated-env.mjs');
  const temporary = validateRoot(path.join('D:/CCSwitch/tmp', 'e2e2-' + randomUUID()));
  fs.mkdirSync(temporary);
  try {
    const child = childEnv({root: temporary});
    const expected = path.join(temporary, 'profile', 'harness', 'ps-cache', 'ModuleAnalysisCache');
    assert.equal(child.PSModuleAnalysisCachePath, expected);
    assert.ok(fs.statSync(path.dirname(expected)).isDirectory());
    const received = execFileSync(process.execPath, ['-p', 'process.env.PSModuleAnalysisCachePath'],
      {cwd: temporary, env: child, encoding: 'utf8', windowsHide: true});
    assert.equal(received.trim(), expected);
  } finally {
    fs.rmSync(validateRoot(temporary), {recursive: true});
  }
});

test('terminal maintenance time normalizes only against the verified plan and records the original first', async () => {
  const {normalizeTerminalMaintenance, compareTerminalSnapshots} = await import('./snapshot.mjs');
  const view = time => ({maintenance: {startedAt: time, operation: 'migrate-plugin'}, distinct: true});
  const tx = (time, state = 'verified') => ({status: 'applied', steps: [
    {name: 'snapshot-and-mark-maintenance', state, plan: {summary: {startedAt: time}}},
  ]});
  const recorded = [];
  const persist = value => recorded.push(value);
  const left = normalizeTerminalMaintenance(view(100), tx(100), persist);
  const right = normalizeTerminalMaintenance(view(200), tx(200), persist);
  assert.deepEqual(recorded, [view(100), view(200)]);
  assert.equal(compareTerminalSnapshots(left, right).equal, true);
  assert.equal(left.evidence.startedAt, 100);
  assert.equal(right.evidence.planStartedAt, 200);
  assert.notEqual(left.evidence.beforeSha256, left.evidence.afterSha256);
  assert.equal(left.evidence.afterSha256, right.evidence.afterSha256);
  for (const invalid of [tx(101), tx(100, 'applied')]) {
    const mismatched = normalizeTerminalMaintenance(view(100), invalid, persist);
    assert.deepEqual(mismatched.snapshot, view(100));
    assert.equal(compareTerminalSnapshots(mismatched, mismatched).equal, false);
  }
  const other = normalizeTerminalMaintenance({...view(200), distinct: false}, tx(200), persist);
  assert.equal(compareTerminalSnapshots(left, other).equal, false);
});

const cleanupSample = at => ({at, processes: [], tcp: [], violations: [], coverage: []});
const cleanupPrefix = {samples: [cleanupSample(100)], violations: [], coverage: []};
const cleanupWindow = {requestedAt: 110, finishedAt: 220};
const sealCleanupFixture = archive => ({...archive, sampleCount: archive.egress.samples.length,
  sha256: createHash('sha256').update(JSON.stringify(archive.egress)).digest('hex')});
const archivedCleanup = sealCleanupFixture({version: 1, root, startedAt: 120, stopRequestedAt: 180, stoppedAt: 201, archivedAt: 210,
  egress: {...cleanupPrefix, samples: [...cleanupPrefix.samples, cleanupSample(200)]}});

test('cleanup handoff extends the checked prefix through sampler shutdown', async () => {
  const {mergeCleanupEgress} = await import('./cleanup-handoff.mjs');
  const out = mergeCleanupEgress(root, cleanupPrefix, archivedCleanup, cleanupWindow);
  assert.deepEqual(out.samples.map(row => row.at), [100, 200]);
  assert.deepEqual(out.coverage, []);
  const gap = {kind: 'sample-gap', at: 177};
  const withGap = sealCleanupFixture({...archivedCleanup, egress: {...archivedCleanup.egress, coverage: [gap]}});
  assert.deepEqual(mergeCleanupEgress(root, cleanupPrefix, withGap, cleanupWindow).coverage, [gap]);
});

test('missing, truncated and short cleanup handoffs fail closed with sample-gap', async () => {
  const {mergeCleanupEgress, readCleanupHandoff} = await import('./cleanup-handoff.mjs');
  const missing = readCleanupHandoff(under('missing-' + randomUUID() + '.json'));
  const stale = sealCleanupFixture({...archivedCleanup, egress: {...cleanupPrefix, samples: [...cleanupPrefix.samples, cleanupSample(170)]}});
  for (const bad of [missing, {...archivedCleanup, egress: {}}, stale, {...archivedCleanup, root: under('wrong')}]) {
    const out = mergeCleanupEgress(root, cleanupPrefix, bad, cleanupWindow);
    assert.equal(out.coverage.at(-1).kind, 'sample-gap');
    assert.deepEqual(out.samples, cleanupPrefix.samples);
  }
});

test('zero-write comparison uses raw digests and only the selected exclusions', async () => {
  const {hashWorldEntries, compareRunWrites} = await import('./snapshot.mjs');
  const before = {'home/config.json': 'a', 'ev/a/migration-preview.json': 'b', 'tc/install/': 'directory'};
  const after = {...before, 'ev/a/migration-preview.json': 'c'};
  assert.notEqual(hashWorldEntries(before), hashWorldEntries(after));
  const exclude = ['ev/a/migration-preview.json'];
  assert.equal(hashWorldEntries(before, {exclude}), hashWorldEntries(after, {exclude}));
  assert.notEqual(hashWorldEntries(before, {exclude}), hashWorldEntries({...after, 'home/config.json': 'z'}, {exclude}));
  const run = spec();
  const allowed = {...before, 'ev/migrate/preflight.json': 'c', 'bk/migrate/object': 'd'};
  const outside = {...allowed, 'ev/migrate-other/preflight.json': 'x', 'tc/state/unexpected.json': 'y'};
  assert.deepEqual(compareRunWrites(env, run, before, allowed), {
    equal: true, outputs: ['bk/migrate/object', 'ev/migrate/preflight.json'], outside: [],
  });
  assert.deepEqual(compareRunWrites(env, run, before, outside).outside, ['ev/migrate-other/preflight.json', 'tc/state/unexpected.json']);
  assert.deepEqual(compareRunWrites(env, run, before, allowed, ['tc/state/transient.json']).outside, ['tc/state/transient.json']);
  const sampled = {...env, volatileFiles: ['home/paseo.pid']};
  const changed = {...allowed, 'home/daemon.log': 'appended', 'home/paseo.pid': 'updated', 'profile/Temp/probe.ps1': 'temp'};
  assert.equal(compareRunWrites(sampled, run, before, changed, ['profile/Temp/ephemeral.psm1']).equal, true);
  assert.deepEqual(compareRunWrites(sampled, run, before, {...changed, 'profile-other/unsafe': 'x'},
    ['home/paseo.pid-copy']).outside, ['home/paseo.pid-copy', 'profile-other/unsafe']);
});

test('fixture and migration specs use the pinned sources, revisions and rollback artifacts', async () => {
  const {r7bFixture, specForRun} = await import('./world.mjs');
  const {hookSettings} = await import('../../stage/terminal-chat/hook-settings.mjs');
  const ports = {port: 23456, reserved: [23457, 23458]};
  const fixtureEnv = {...env, ...ports};
  const nodePath = spec().nodePath;
  const source = {url: spec().remote, pluginPath: 'stage/terminal-chat', revisions: ['1'.repeat(40), '2'.repeat(40)]};
  const artifact = name => ({path: under('artifacts', name + '.tar'), sha256: 'a'.repeat(64)});
  const tools = {r7bTool: under('r7b-tool'), r7bReviewedCli: under('r7b-tool', 'artifacts/m6/integrated-ebb9/reviewed-cli-0173.json'),
    tool1: under('tool-1'), tool2: under('tool-2'), source,
    artifacts: {r7b: artifact('r7b-stage'), sha1: artifact('sha1-stage')}};
  const config = {daemon: {listen: '127.0.0.1:23456', relay: {enabled: false}}, plugins: {builtin: {enabled: false}}};
  const fixture = r7bFixture(fixtureEnv, tools, {nodePath, config, hookSettings});
  assert.equal(fixture.spec.rehearsalRoot, root);
  assert.equal(fixture.spec.reviewedCli, tools.r7bReviewedCli);
  assert.equal(fixture.spec.httpsPort, 23458);
  assert.equal(JSON.parse(fixture.files[fixture.spec.oldRuntime]).hookPort, 23457);
  const hooks = JSON.parse(fixture.files[fixture.spec.settings]).hooks;
  const generated = hookSettings({port: 23457, node: nodePath, runtimeFile: fixture.spec.oldRuntime}).hooks;
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'UserPromptSubmit', 'SessionEnd', 'MessageDisplay', 'Stop', 'StopFailure']);
  for (const [name, groups] of Object.entries(hooks)) assert.deepEqual(groups, generated[name]);
  assert.equal(JSON.parse(fixture.files[fixture.spec.legacyManifest]).owned.command, generated.SessionStart[0].hooks[0].command);
  assert.deepEqual(JSON.parse(fixture.files[fixture.spec.config]).plugins, config.plugins);
  assert.equal(JSON.parse(fixture.files[fixture.spec.config]).agents.providers['e2e-bystander'].label, 'E2E bystander');
  const world = {env: fixtureEnv, tools, base: {nodePath}};
  const migrate = specForRun(world, {operation: 'migrate-plugin', run: 'm1'});
  const update = specForRun(world, {operation: 'update-plugin', run: 'u1'});
  assert.equal(migrate.spec.source, under('tool-1', 'stage', 'terminal-chat'));
  assert.equal(update.spec.source, under('tool-2', 'stage', 'terminal-chat'));
  assert.deepEqual([migrate.spec.commit, update.spec.commit], source.revisions);
  assert.deepEqual([migrate.spec.rollbackArtifact, update.spec.rollbackArtifact], [tools.artifacts.r7b, tools.artifacts.sha1]);
  assert.equal(Object.hasOwn(update.spec, 'legacyHistory'), false);
  assert.throws(() => specForRun(world, {operation: 'migrate-plugin', run: '..'}), {code: 'E2E_SPEC_RUN'});
});

test('occupied ports and unowned live PID locks stay outside the permitted set', async () => {
  const {availablePorts, validateDaemonPidLock} = await import('./isolated-env-ext.mjs');
  const ports = availablePorts([{port: 20_000}], [23_456, 29_999]);
  assert.equal(ports.length, 9997);
  assert.equal(ports[0], 20_001);
  assert.equal(ports.at(-1), 29_998);
  assert.equal(ports.includes(23_456), false);
  const daemonEnv = {...env, port: 23_456};
  const lock = {pid: 91, listen: '127.0.0.1:23456'};
  const original = {pid: 91, createdAt: '2026-11-21T00:00:00Z'};
  assert.doesNotThrow(() => validateDaemonPidLock(daemonEnv, lock, [], []));
  assert.doesNotThrow(() => validateDaemonPidLock(daemonEnv, lock, [original], [original]));
  assert.throws(() => validateDaemonPidLock(daemonEnv, lock, [{...original, createdAt: '2026-11-21T00:00:01Z'}], [original]),
    {code: 'E2E_DAEMON_PID_LOCK'});
});

test('adoption verifies start evidence, loopback, protected identities and parent ancestry', async () => {
  const {proveDaemonAdoption} = await import('./isolated-env-ext.mjs');
  const base = {...env, port: 23456};
  const fork = (pid, parent, second) => ({pid, parent, createdAt: `2026-11-21T00:00:0${second}.0000000Z`});
  const launcher = fork(8, 0, 1);
  const daemon = fork(9, 8, 2);
  const worker = fork(10, 9, 3);
  const endpoint = '127.0.0.1:23456';
  const lock = {pid: daemon.pid, listen: endpoint};
  const status = {...lock, home, localDaemon: 'running', connectedDaemon: 'reachable', desktopManaged: false};
  const start = {...lock, home, action: 'started'};
  const snapshot = {processes: [launcher, daemon, worker], listeners: [{address: '127.0.0.1', port: 23456, pid: worker.pid}]};
  const input = {lock, status, start, snapshot, since: Date.parse(daemon.createdAt) - 1, protectedProcessIds: new Set(), owners: [launcher]};
  assert.equal(proveDaemonAdoption(base, input).ancestry, 'matched');
  assert.throws(() => proveDaemonAdoption(base, {...input, start: {...start, pid: 11}}), {code: 'BLOCKED'});
  assert.throws(() => proveDaemonAdoption(base, {...input, protectedProcessIds: new Set([`${worker.pid}@${worker.createdAt}`])}), {code: 'BLOCKED'});
  assert.throws(() => proveDaemonAdoption(base, {...input, owners: []}), {code: 'BLOCKED'});
});

test('PS output parser extracts the final product JSON and audit counts only mutations', async () => {
  const {lastJson} = await import('./runtime.mjs');
  const {compareMutationCounts} = await import('./e2e2-run.mjs');
  assert.deepEqual(lastJson('preview: completed\r\n{\r\n  "ok": true\r\n}\r\n'), {ok: true});
  assert.deepEqual(lastJson('apply: denied\n{"ok":false,"code":"DENIED"}\n'), {ok: false, code: 'DENIED'});
  const runs = (mutating, step = 'switch') => [{audit: [{mutating, step}]}];
  assert.equal(compareMutationCounts(runs(true), [...runs(true), ...runs(false)], ['switch']).equal, true);
  assert.equal(compareMutationCounts(runs(true), [...runs(true), ...runs(true)], ['switch']).equal, false);
});

test('production comparison protects listener owners and desktop processes through unrelated exits', async () => {
  const {compareProduction, selectProduction} = await import('./isolated-env.mjs');
  const createdAt = '2026-11-21T00:00:00.0000000Z';
  const exe = official + '\\Paseo.exe';
  const row = (pid, port) => ({address: '127.0.0.1', port, pid});
  const proc = (pid, fields) => ({pid, createdAt, ...fields});
  const tray = proc(12, {parent: 11, executable: exe});
  const supervisor = proc(13, {parent: 12, executable: exe});
  const worker = proc(14, {parent: 13, executable: exe});
  const renderer = proc(15, {parent: 12, executable: exe, command: '"Paseo.exe" --type=renderer'});
  const guard = proc(16, {executable: 'C:\\Apps\\Other.exe'});
  const cli = proc(17, {executable: exe, command: '"Paseo.exe" "C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd" daemon status'});
  const testProcess = proc(18, {executable: exe, command: '"Paseo.exe" --test "fixture"'});
  const dispatch = proc(20, {parent: 21, executable: exe, command: '"Paseo.exe" node-script "C:\\Tools\\dispatch.mjs"'});
  const dispatchParent = proc(21, {name: 'node.exe'});
  const esbuild = proc(22, {parent: 20, executable: official + '\\resources\\esbuild.exe'});
  const nested = proc(23, {parent: 15, executable: exe, command: '"Paseo.exe" --type=nested'});
  const current = {listeners: [row(14, 7957), row(14, 16868), row(16, 55869)], processes: [
    proc(10, {name: 'some.exe'}), proc(11, {name: 'explorer.exe', parent: 10}), tray, supervisor, worker, renderer, guard, cli, testProcess,
    dispatch, dispatchParent, esbuild, nested,
  ]};
  const before = selectProduction(current);
  assert.deepEqual(before.protectedProcesses.map(item => item.pid), [11, 12, 13, 14, 15]);
  const groups = Object.fromEntries(before.protectedProcesses.map(item => [item.pid, item.protection]));
  assert.ok(groups[12].includes('desktop-main'));
  assert.ok(groups[13].includes('ancestor'));
  assert.ok(groups[14].includes('listener-owner'));
  assert.ok(groups[15].includes('desktop-child'));
  const replacement = proc(19, {executable: guard.executable});
  const restarted = {listeners: [row(14, 7957), row(14, 16868), row(19, 55070), row(19, 6767), row(99, 55999)], processes: [
    ...current.processes.filter(item => ![16, 17, 18, 20, 21, 22, 23].includes(item.pid)), replacement,
  ]};
  const after = selectProduction(restarted, [], before.protectedProcesses);
  assert.deepEqual(compareProduction(before, after).listeners.removed.map(item => item.port), [55869]);
  assert.ok(compareProduction(before, after).observedProcesses.removed.some(item => item.pid === 22));
  const listeningCli = selectProduction({...current, listeners: [...current.listeners, row(17, 4455)]});
  assert.throws(() => compareProduction(listeningCli, after), error =>
    error.code === 'BLOCKED' && error.differences.listeners.blockingRemoved.some(item => item.port === 4455));
  assert.throws(() => compareProduction(before, {...after, listeners: after.listeners.filter(item => item.port !== 7957)}),
    {code: 'BLOCKED'});
  assert.throws(() => compareProduction(before, selectProduction({...restarted, processes: restarted.processes.filter(item => item.pid !== 15)},
    [], before.protectedProcesses)), {code: 'BLOCKED'});
  assert.throws(() => compareProduction(selectProduction({...current, listeners: [...current.listeners, row(16, 6767)]}), after),
    {code: 'BLOCKED'});
  assert.throws(() => compareProduction(before, selectProduction(restarted, [replacement], before.protectedProcesses)), {code: 'BLOCKED'});
});

test('additional loopback listeners require a verified owner and reserved ports require the planned identity', async () => {
  const {classifyDaemonListeners} = await import('./isolated-env-ext.mjs');
  const createdAt = '2026-11-21T00:00:00.0000000Z';
  const supervisor = {pid: 51, createdAt, executable: official + '\\Paseo.exe'};
  const worker = {...supervisor, pid: 52, parent: 51};
  const scope = {port: 23456, reserved: [23457, 23458]};
  const row = (port, address = '127.0.0.1', pid = 52) => ({port, address, pid});
  const tree = [supervisor, worker];
  const allowed = classifyDaemonListeners([row(23456), row(4000), row(4001, '::1')], tree, scope);
  assert.deepEqual(allowed.violations, []);
  assert.deepEqual(allowed.additional.map(item => [item.port, item.pid, item.exe]),
    [[4000, 52, worker.executable], [4001, 52, worker.executable]]);
  const denied = classifyDaemonListeners([row(6767), row(4000, '127.0.0.2'), row(4001, '::'),
    row(23457), row(23458, '::1', 75), row(23456, '127.0.0.1', 75)], tree, scope);
  assert.equal(denied.violations.length, 6);
  assert.equal(classifyDaemonListeners([row(4002, '::1', 77)], tree, scope, {candidatePids: [77]}).violations.length, 1);
  const plan = [{port: 23457, pid: worker.pid, createdAt}];
  assert.deepEqual(classifyDaemonListeners([row(23457)], tree, scope, {expectedReserved: plan}).violations, []);
  assert.equal(classifyDaemonListeners([row(23457, '::1', 51)], tree, scope, {expectedReserved: plan}).violations.length, 1);
  assert.equal(classifyDaemonListeners([], tree, scope, {expectedReserved: plan}).violations.length, 1);
});

test('egress separates interval warnings from candidate gaps and enforces Git directories', async () => {
  const {inspectEgress, keepTree, sampleCoverage} = await import('./egress.mjs');
  const createdAt = '2026-11-21T00:00:00.0000000Z';
  const state = {requestedAt: Date.parse(createdAt), port: 22001, launcherPid: 8, launcherCreatedAt: createdAt};
  const launcher = {pid: 8, parent: 1, createdAt, executable: official + '\\Paseo.exe'};
  const inaccessible = {pid: 9, parent: 8, createdAt: null, executable: null,
    failedQuery: 'OpenProcess', nativeError: 5, snapshotName: 'example.exe'};
  const unrelated = {pid: 10, parent: 1, createdAt: null, executable: null};
  const unexpected = {pid: 11, parent: 8, createdAt, executable: 'C:\\Program Files\\Git\\usr\\bin\\sh.exe'};
  const expected = {pid: 12, parent: 8, createdAt, executable: 'C:\\Program Files\\Git\\mingw64\\bin\\git.exe'};
  const pinnedOpenSsl = {pid: 13, parent: 8, createdAt, executable: 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe'};
  const sh = {...unexpected, pid: 14, parent: 12};
  const sed = {pid: 15, parent: 14, createdAt, executable: 'C:\\Program Files\\Git\\usr\\bin\\sed.exe'};
  const outsideGit = {...expected, pid: 16, parent: 1};
  const outsideChild = {...sed, pid: 17, parent: 16};
  const sample = {at: 0, tcp: [{pid: sed.pid, state: 5, localAddress: '127.0.0.1', remoteAddress: '192.0.2.1'}],
    processes: [launcher, inaccessible, unrelated, unexpected, expected, pinnedOpenSsl, sh, sed, outsideGit, outsideChild]};
  assert.deepEqual(sampleCoverage(3000, 1), []);
  assert.equal(sampleCoverage(3001, 1)[0].kind, 'coverage-warning');
  assert.equal(sampleCoverage(10000, 1)[0].kind, 'coverage-warning');
  assert.equal(sampleCoverage(10001, 1)[0].kind, 'sample-gap');
  const tree = keepTree(sample, state, new Set());
  const checked = inspectEgress(sample, [...tree, outsideChild]);
  assert.deepEqual(checked.violations.map(row => [row.kind, row.process.pid]),
    [['executable', 11], ['executable', 17], ['remote', 15]]);
  assert.equal(checked.violations[0].parent.executable, launcher.executable);
  assert.equal(checked.unreadable[0].parent.executable, launcher.executable);
  assert.equal(checked.unreadable[0].process.nativeError, 5);
  assert.deepEqual(checked.gitHelpers.map(row => [row.process.pid, row.parent.pid]), [[14, 12], [15, 14]]);
});

test('an unreadable candidate is still subject to the immediate TCP and listener checks', async () => {
  const {inspectEgress} = await import('./egress.mjs');
  const process = {pid: 41, parent: 40, nativeError: 87, failedQuery: 'OpenProcess'};
  const sample = {at: 1, tcp: [{pid: 41, state: 5, remoteAddress: '192.0.2.1'},
    {pid: 41, state: 2, localAddress: '0.0.0.0'}, {pid: 42, state: 2, localAddress: '0.0.0.0'}]};
  const result = inspectEgress(sample, [process]);
  assert.deepEqual(result.violations.map(row => row.kind), ['remote', 'listener']);
  assert.equal(result.unreadable.length, 1);
});

test('an unregistered launcher and supervisor cannot seed the isolation tree', async () => {
  const {keepTree} = await import('./egress.mjs');
  const createdAt = '2026-11-21T00:00:02.0000000Z';
  const supervisor = {pid: 51, parent: 42, createdAt};
  const worker = {pid: 52, parent: 51, createdAt};
  const recycled = {pid: 42, parent: 8, nativeError: 5};
  const sample = {processes: [supervisor, worker, recycled]};
  const state = {requestedAt: Date.parse(createdAt), launcherPid: 42, port: 23000};
  assert.deepEqual(keepTree(sample, state, new Set()), []);
  assert.deepEqual(keepTree(sample, {...state, pid: 51, createdAt}, new Set()), [supervisor, worker]);
});

test('PID reuse and known exit times break isolation and inventory parent chains', async () => {
  const {keepTree} = await import('./egress.mjs');
  const {isChildProcess, processParents} = await import('./process-tree.mjs');
  const newParent = {pid: 31, createdAt: '2026-11-21T00:00:02.0000003Z'};
  const child = {pid: 32, parent: 31, createdAt: '2026-11-21T00:00:02.0000002Z'};
  const oldParent = {...newParent, createdAt: '2026-11-21T00:00:00.0000000Z', exitedAt: '2026-11-21T00:00:01.0000000Z'};
  const system = {pid: 33, parent: 31, snapshotName: 'winlogon.exe', nativeError: 5};
  const inaccessibleGrandchild = {pid: 34, parent: 33, snapshotName: 'dwm.exe', nativeError: 5};
  assert.equal(isChildProcess(child, newParent), false);
  assert.equal(isChildProcess(child, oldParent), false);
  assert.deepEqual(processParents(child, new Map([[31, newParent]])), [child]);
  assert.deepEqual(keepTree({processes: [newParent, child, system, inaccessibleGrandchild]}, {drivers: [newParent]}, new Set()), [newParent]);
  const present = {...child, createdAt: newParent.createdAt, name: 'candidate.exe'};
  const state = {drivers: [newParent], preexistingProcesses: [{...present, name: 'other.exe'}]};
  const sample = {processes: [newParent, present]};
  assert.deepEqual(keepTree(sample, state, new Set()), [newParent, present]);
  assert.deepEqual(keepTree(sample, state, new Set(), [], new Map(), {rollback: true}), [newParent]);
});

test('a management daemon lock selects a supervisor only inside the proved run tree', async () => {
  const {scopedSupervisor} = await import('./egress.mjs');
  const supervisor = {pid: 71, createdAt: '2026-11-21T00:00:03.0000000Z', executable: official + '\\Paseo.exe'};
  const scope = {port: 23000, pid: 70, createdAt: '2026-11-21T00:00:00.0000000Z'};
  const lock = {pid: supervisor.pid, listen: '127.0.0.1:23000'};
  assert.equal(scopedSupervisor([supervisor], scope, lock), supervisor);
  assert.equal(scopedSupervisor([], scope, lock), null);
  assert.equal(scopedSupervisor([supervisor], scope, {...lock, listen: '127.0.0.1:23001'}), null);
});

test('two matching CIM frames prove an unreadable child predates the reused parent PID', async () => {
  const {resolveProcessTimes, keepTree, inspectEgress, settleUnreadable} = await import('./egress.mjs');
  const parent = {pid: 38840, createdAt: '2026-11-22T13:50:48.3517370Z', executable: 'C:\\Windows\\System32\\conhost.exe'};
  const child = {pid: 24708, parent: parent.pid, snapshotName: 'clouddrive_desktop_widget.exe',
    createdAt: null, failedQuery: 'OpenProcess', nativeError: 5};
  const observed = {pid: child.pid, snapshotName: child.snapshotName, createdAt: '2026-11-19T07:30:56.2877870Z'};
  const state = {node: parent, preexistingProcesses: []};
  const sample = {at: Date.parse(parent.createdAt), processes: [parent, child], cim: [observed], tcp: []};
  const seen = new Set();
  const rollback = {rollback: true};
  const first = resolveProcessTimes(sample, state, new Map(), rollback);
  const initial = inspectEgress(first.sample, keepTree(first.sample, state, seen));
  assert.equal(initial.unreadable.length, 1);
  const pending = settleUnreadable(first.sample, initial.unreadable, new Map()).pending;
  const second = resolveProcessTimes(sample, state, first.next, rollback);
  const excluded = [];
  assert.deepEqual(keepTree(second.sample, state, seen, excluded, pending, rollback), [parent]);
  assert.deepEqual(excluded.map(({pid, createdAt, source, sourceNumber, parentPid, exe, reason}) =>
    ({pid, createdAt, source, sourceNumber, parentPid, exe, reason})),
  [{pid: child.pid, createdAt: observed.createdAt, source: 'cim', sourceNumber: 2, parentPid: parent.pid,
    exe: child.snapshotName, reason: 'parent-created-later'}]);
  assert.ok(excluded[0].differenceMs > 0);
  const allProofs = {...sample, processes: [parent, {...child, createdAt: observed.createdAt}]};
  const corroborated = {...state, preexistingProcesses: [observed]};
  assert.equal(resolveProcessTimes(allProofs, corroborated, new Map(), rollback).sample.processes[1].creationSource, 'open-process');
  assert.equal(resolveProcessTimes(allProofs, corroborated, new Map()).sample.processes[1].creationSource, 'baseline');
  assert.deepEqual(settleUnreadable(second.sample, [], pending, {excluded}).violations, []);
  const baselineState = {...state, preexistingProcesses: [{...observed, createdAt: parent.createdAt}]};
  const later = {...sample, cim: []};
  const one = resolveProcessTimes(later, baselineState, new Map(), rollback);
  const two = resolveProcessTimes(later, baselineState, one.next, rollback);
  const baselineExclusions = [];
  assert.deepEqual(keepTree(two.sample, baselineState, seen, baselineExclusions, new Map(), rollback), [parent]);
  assert.equal(baselineExclusions[0].source, 'baseline');
  assert.equal(baselineExclusions[0].sourceNumber, 3);
  assert.equal(baselineExclusions[0].reason, 'preexisting');
});

test('three unavailable creation-time sources still block a persistent unreadable candidate', async () => {
  const {resolveProcessTimes, keepTree, inspectEgress, settleUnreadable} = await import('./egress.mjs');
  const parent = {pid: 51, createdAt: '2026-11-22T13:50:48.3517370Z', executable: 'C:\\Windows\\System32\\conhost.exe'};
  const child = {pid: 52, parent: 51, snapshotName: 'unreadable.exe', createdAt: null, failedQuery: 'OpenProcess', nativeError: 5};
  const sample = {at: Date.parse(parent.createdAt), processes: [parent, child], cim: [], tcp: []};
  const state = {node: parent, preexistingProcesses: []};
  const rollback = {rollback: true};
  const first = resolveProcessTimes(sample, state, new Map(), rollback);
  const next = resolveProcessTimes(sample, state, first.next, rollback);
  assert.equal(next.sample.processes[1].createdAt, null);
  const seen = new Set();
  const initial = inspectEgress(first.sample, keepTree(first.sample, state, seen));
  const {pending} = settleUnreadable(first.sample, initial.unreadable, new Map());
  const second = inspectEgress(next.sample, keepTree(next.sample, state, seen));
  const {violations} = settleUnreadable(next.sample, second.unreadable, pending);
  assert.deepEqual(violations.map(row => [row.process.pid, row.kind, row.reason]), [[52, 'coverage-gap', 'still-present']]);
});

test('measurement accepts the installed stage plugin path and rejects paths outside that checkout', async () => {
  const {checkoutEntry} = await import('./measure-hs.mjs');
  const checkout = path.join(home, 'plugins/terminal-claude-provider', randomUUID(), 'checkout');
  const plugin = path.join(checkout, 'stage/terminal-chat');
  const file = 'server/trusted-path.mjs';
  assert.equal(checkoutEntry(env, plugin, file), path.join(plugin, file));
  assert.throws(() => checkoutEntry(env, checkout, file), {code: 'BLOCKED'});
  assert.throws(() => checkoutEntry(env, plugin, '../../outside.mjs'), {code: 'BLOCKED'});
});

test('candidate exit uses the native code or next identity, and a live or unresolved candidate blocks', async () => {
  const {settleUnreadable} = await import('./egress.mjs');
  const candidate = (pid, nativeError, createdAt) => ({process: {pid, parent: 8, nativeError, createdAt,
    failedQuery: 'OpenProcess'}, parent: {pid: 8}, lastSeenAt: Date.parse('2026-11-21T00:00:10Z')});
  const exited = candidate(11, 87);
  const missing = candidate(12, 5);
  const persisted = candidate(13, 5);
  const reused = candidate(14, 5, '2026-11-21T00:00:01.0000000Z');
  const ambiguous = candidate(15, 5);
  const fresh = candidate(16, 5);
  const pending = new Map([missing, persisted, reused, ambiguous].map(row => [row.process.pid, row]));
  const sample = {processes: [persisted.process, {...reused.process, createdAt: '2026-11-21T00:00:02.0000000Z'},
    {...ambiguous.process, createdAt: '2026-11-21T00:00:01.0000000Z'}]};
  const result = settleUnreadable(sample, [exited, fresh], pending);
  assert.deepEqual(result.exited.map(row => [row.process.pid, row.reason]), [[12, 'absent-in-next-snapshot'],
    [14, 'pid-reused'], [11, 'process-not-found']]);
  assert.deepEqual(result.violations.map(row => [row.process.pid, row.kind]), [[13, 'coverage-gap'], [15, 'coverage-gap']]);
  assert.deepEqual([...result.pending.keys()], [16]);
  assert.equal(settleUnreadable(null, [], result.pending).violations[0].reason, 'next-snapshot-missing');
});

test('only the pinned OpenSSL path with its fixed r7b digest passes the startup check', async () => {
  const {isAllowedExecutable} = await import('./egress.mjs');
  const {openssl, opensslSha256, verifyPinnedOpenSsl} = await import('./windows-runtime.mjs');
  assert.equal(isAllowedExecutable(openssl), true);
  assert.equal(isAllowedExecutable('D:\\tmp\\openssl.exe'), false);
  assert.throws(() => verifyPinnedOpenSsl({read: () => Buffer.from('different')}), {code: 'EGRESS_BLOCKED'});
  assert.deepEqual(verifyPinnedOpenSsl(), {executable: openssl, sha256: opensslSha256});
});

test('the 48 scenario IDs include all 26 distinct step cuts and three pauses', async () => {
  const {migrationCuts, updateCuts, pauses, scenarioIds} = await import('./e2e2-run.mjs');
  assert.equal(migrationCuts.length, 14);
  assert.equal(updateCuts.length, 12);
  assert.equal(pauses.length, 3);
  assert.equal(scenarioIds.length, 48);
  assert.equal(new Set(scenarioIds).size, 48);
  for (const rows of [migrationCuts, updateCuts]) {
    assert.equal(new Set(rows.map(row => row.cut.name)).size, rows.length);
  }
  assert.equal(migrationCuts.find(row => row.cut.name === 'install-git-plugin').boundary, 'C2');
  assert.equal(updateCuts.find(row => row.cut.name === 'update-git-plugin').boundary, 'C2');
});

test('snapshot fallback paths agree with the actual settings and coordinator-request writers', async () => {
  const {checkOrdinaryPath} = await import('./isolated-env-ext.mjs');
  const {captureWorldEntries, resolveSnapshotPaths} = await import('./snapshot.mjs');
  const tool = path.resolve(import.meta.dirname, '../..');
  const scratch = path.join('D:/CCSwitch/tmp', 'e2e2-' + randomUUID());
  const previous = process.env.M6_D1_TEST_SCRATCH;
  checkOrdinaryPath(scratch);
  fs.mkdirSync(scratch);
  process.env.M6_D1_TEST_SCRATCH = scratch;
  let cleanup;
  try {
    const {fixture} = await import('../../deploy/test-support.mjs');
    const s = fixture({after: run => { cleanup = run; }});
    const hardlink = path.join(s.rehearsalRoot, 'settings-link.json');
    fs.linkSync(s.settings, hardlink);
    try {
      assert.throws(() => checkOrdinaryPath(hardlink), {code: 'E2E_SPEC_PATH'});
      assert.doesNotThrow(() => checkOrdinaryPath(hardlink, {allowHardlinks: true}));
    } finally {
      fs.unlinkSync(hardlink);
    }
    const {pathNode, windowsEnv, git} = await import('./windows-runtime.mjs');
    const isolated = windowsEnv(s.rehearsalRoot);
    const search = isolated.PATH.split(path.delimiter);
    assert.equal(search.at(-1), path.dirname(pathNode(s.rehearsalRoot)));
    assert.equal(search.at(-2), path.dirname(git));
    assert.equal(fs.existsSync(pathNode(s.rehearsalRoot)), true);
    const suffixes = ['', ...(isolated.PATHEXT ?? '.EXE;.COM;.BAT;.CMD').split(';')];
    for (const name of ['npm', 'npx']) {
      assert.equal(search.some(dir => suffixes.some(ext => fs.existsSync(path.join(dir, name + ext)))), false);
    }
    const {settingsStepFactory} = await import('../../deploy/plugin-migration-settings-steps.mjs');
    const {quiesceStepFactory} = await import('../../deploy/plugin-migration-quiesce-steps.mjs');
    const {sha} = await import('../../deploy/platform.mjs');
    const found = await resolveSnapshotPaths(tool, {...s, stateRoot: s.state});
    const readTree = () => captureWorldEntries({env: {root: scratch}});
    const addedFiles = (before, after) => Object.keys(after).filter(key => !key.endsWith('/') && !Object.hasOwn(before, key));
    const relative = file => path.relative(scratch, file).replaceAll('\\', '/');
    s.operation = 'migrate-plugin';
    fs.renameSync(s.oldRuntime, found.runtime);
    const deps = {pluginCli: {daemonStatus: () => ({localDaemon: 'running'})}};
    const exportStep = settingsStepFactory('export-settings', {spec: s, deps});
    const importStep = settingsStepFactory('import-settings', {spec: s, deps});
    await exportStep.apply(await exportStep.plan());
    const beforeHost = readTree();
    const imported = await importStep.apply(await importStep.plan());
    assert.deepEqual(addedFiles(beforeHost, readTree()), [relative(found.hostSettings)]);
    assert.equal(sha(fs.readFileSync(found.hostSettings)), imported.journal.sha256);

    const coordinator = {pid: 31001, createdAt: '2026-11-21T00:00:00Z', command: 'node coordinator.mjs'};
    const lease = path.join(s.registry, 'coordinator.lock');
    const token = randomUUID();
    fs.writeFileSync(lease, JSON.stringify({pid: coordinator.pid, token, startedAt: new Date().toISOString()}));
    let live = true;
    const stop = quiesceStepFactory('verify-writers-exited', {spec: s, deps: {
      pluginCli: {daemonStatus: () => ({localDaemon: 'stopped'})},
      inventory: () => ({bridge: [], claude: [], desktop: [], unexpected: [], coordinator: live ? [coordinator] : []}),
      now: () => 0,
      sleep: () => { live = false; fs.unlinkSync(lease); },
    }});
    const beforeRequest = readTree();
    const planned = await stop.plan();
    assert.equal(planned.ok, true, JSON.stringify(planned));
    const stopped = await stop.apply(planned);
    assert.equal(stopped.ok, true, JSON.stringify(stopped));
    assert.deepEqual(addedFiles(beforeRequest, readTree()), [relative(found.stopRequest)]);
    assert.equal(JSON.parse(fs.readFileSync(found.stopRequest, 'utf8')).token, token);
  } finally {
    cleanup?.();
    fs.rmdirSync(scratch);
    if (previous === undefined) delete process.env.M6_D1_TEST_SCRATCH;
    else process.env.M6_D1_TEST_SCRATCH = previous;
  }
});
