import fs from 'node:fs';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {isDeepStrictEqual} from 'node:util';
import {buildR7bWorld, migrationSpec, prepareTools, readReviewedArgs} from './world.mjs';
import {dailyStart, runDeploy, runForward, transaction} from './driver.mjs';
import {captureWorldEntries, compareRunWrites, compareSnapshots, compareTerminalSnapshots, normalizeTerminalMaintenance, snapshotWorld} from './snapshot.mjs';
import {blocked, checkOrdinaryPath, readScopedJson, requireIsolatedProfile, validateRunRoot} from './isolated-env-ext.mjs';
import {createRuntime} from './runtime.mjs';
import {psModuleCachePath} from './windows-runtime.mjs';

const boundaries = {C0: 'plan', C1: 'apply-entry', C2: 'apply-exit', C3: 'verify-entry'};
const matrix = [
  ['export-settings', 'C3', 'C2'],
  ['disable-old-plugin', 'C2', 'C3'],
  ['stop-daemon', 'C2', 'C1'],
  ['verify-writers-exited', 'C1', 'C3'],
  ['snapshot-and-mark-maintenance', 'C2', 'C1'],
  ['clear-provider-override', 'C1', null],
  ['start-management-daemon', 'C2', 'C1'],
  ['remove-directory-plugin', 'C2', null],
  ['install-git-plugin', 'C2', null],
  ['update-git-plugin', null, 'C2'],
  ['verify-revision', 'C3', 'C1'],
  ['import-settings', 'C2', 'C3'],
  ['publish-projections', 'C2', 'C1'],
  ['stop-management-daemon', 'C2', 'C3'],
  ['commit-activation', 'C3', 'C2'],
];
const cut = (name, boundary) => ({kind: 'step', name, at: boundaries[boundary], occurrence: 1});

function cuts(column, prefix) {
  return matrix.filter(row => row[column]).map((row, index) => ({
    id: `${prefix}-${String(index + 1).padStart(2, '0')}`, boundary: row[column], cut: cut(row[0], row[column]),
  }));
}

export const migrationCuts = cuts(1, 'M');
export const updateCuts = cuts(2, 'U');

export const pauses = [
  {id: 'P-1', operation: 'migrate-plugin', cut: cut('publish-projections', 'C1'), daemon: 'stopped', code: 'MIGRATION_DAEMON_NOT_RUNNING'},
  {id: 'P-2', operation: 'migrate-plugin', cut: cut('commit-activation', 'C1'), daemon: 'running', code: 'MIGRATION_DAEMON_RUNNING'},
  {id: 'P-3', operation: 'update-plugin', cut: cut('snapshot-and-mark-maintenance', 'C1'), daemon: 'running', code: 'MIGRATION_DAEMON_RUNNING'},
];

export const scenarioIds = [
  ...Array.from({length: 15}, (_, index) => `W0-${index}`), 'W1-0', 'O-1',
  ...migrationCuts.flatMap(row => [...pauses.filter(pause => pause.operation === 'migrate-plugin' && pause.cut.name === row.cut.name).map(pause => pause.id), row.id]),
  ...updateCuts.flatMap(row => [...pauses.filter(pause => pause.operation === 'update-plugin' && pause.cut.name === row.cut.name).map(pause => pause.id), row.id]),
  'W1-a/b/c', 'W1-z',
];

const repo = path.resolve(import.meta.dirname, '../..');
const evidenceDir = path.resolve(repo, '../runs/e2e2');
const tmp = 'D:/CCSwitch/tmp';
const readmeAppend = '\nIsolated plugin update smoke fixture.\n';
const migration = 'migrate-plugin';
const update = 'update-plugin';
const scenarioEvidence = {
  'W0-7': 'daily-start.json',
  'O-1': 'o1-path-variants.json',
  'W1-z': 'w1z-cleanup.json',
};
const stopped = error => ['BLOCKED', 'EGRESS_BLOCKED', 'NEEDS_CONTEXT', 'E2E_ISOLATION_NOT_READY', 'E2E_SPEC_PATH', 'E2E_TIMEOUT'].includes(error.code);
function detail(error) {
  const differences = error.differences && {
    listeners: error.differences.listeners, protectedProcesses: error.differences.protectedProcesses,
  };
  return {code: error.code ?? 'E2E_ERROR', message: error.message,
    evidence: error.evidence ?? differences, result: error.result};
}
const applied = (tx, count) => tx?.status === 'applied' && tx.steps.length === count && tx.steps.every(row => row.state === 'verified');
const codes = result => [result.code, ...(result.json?.blockers ?? []).map(row => row.code)].filter(Boolean);

function save(name, value) {
  const file = path.join(evidenceDir, name);
  const pending = file + '.pending';
  fs.writeFileSync(pending, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(pending, file);
  return file;
}

function exclusiveRoot() {
  checkOrdinaryPath(tmp);
  if (fs.readdirSync(tmp, {withFileTypes: true}).some(row => /^e2e[^-]*-/i.test(row.name) && (row.isDirectory() || row.isSymbolicLink()))) {
    throw blocked('BLOCKED', 'another E2E directory exists');
  }
  return path.join(tmp, 'e2e2-' + randomUUID());
}

function git(args) {
  const result = spawnSync('git', args, {cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 15_000});
  if (result.status !== 0) throw blocked('E2E_GIT', result.stderr || result.error?.message);
  return result.stdout.trim();
}

function recorder(head) {
  const rows = new Map();
  const monitors = {};
  let current = null;
  const persist = () => save('scenarios.json', {version: 1, head, current, scenarios: scenarioIds.map(id => rows.get(id)).filter(Boolean)});
  function monitor(name, egress) {
    if (name) monitors[name] = {sampleCount: egress?.samples?.length, incidents: egress?.incidents ?? []};
    save('monitor-incident.json', {head, worlds: monitors});
  }
  function record(id, expected, actual, conclusion, durationMs = 0) {
    if (rows.has(id) || !scenarioIds.includes(id)) throw blocked('E2E_SCENARIO', id);
    const evidence = save(scenarioEvidence[id] ?? `${id.replaceAll('/', '-')}.json`, actual);
    rows.set(id, {id, expected, actual: actual.summary ?? actual.code ?? conclusion, conclusion, evidence, durationMs});
    persist();
  }
  monitor();
  return {
    record, persist, monitor,
    async run(id, expected, fn) {
      current = id;
      persist();
      const start = performance.now();
      try {
        const actual = await fn();
        if (id === 'W1-z') monitor(id, actual.cleanup?.egress);
        record(id, expected, actual, actual.skip ? 'skipped' : actual.ok ? 'pass' : 'product-failure', performance.now() - start);
        return actual;
      } catch (error) {
        if (id === 'W1-z') monitor(id, (error.cleanupEvidence ?? error.evidence)?.egress);
        if (error.code?.startsWith('E2E_DAILY_START_')) {
          const actual = {ok: false, ...detail(error)};
          record(id, expected, actual, 'product-failure', performance.now() - start);
          return actual;
        }
        record(id, expected, detail(error), stopped(error) ? 'blocked' : 'runner-error', performance.now() - start);
        throw error;
      } finally {
        current = null;
        persist();
      }
    },
    omit(ids, reason) {
      for (const id of ids) if (!rows.has(id)) record(id, '完成场景', {summary: reason}, 'dependency-failed');
    },
    hasFailure: () => [...rows.values()].some(row => ['product-failure', 'dependency-failed'].includes(row.conclusion)),
  };
}

async function zeroWorld(world, spec, invoke) {
  const before = captureWorldEntries(world);
  const result = await invoke();
  const writes = compareRunWrites(world.env, spec.spec, before, captureWorldEntries(world));
  return {result, writes, equal: writes.equal && result.writes?.equal !== false};
}

function phase(world, spec, tool) {
  return (phase, entry = 'ps', options = {}) => runDeploy(world.env, {tool, entry, phase, spec, ...options});
}

async function terminalSnapshot(world, name, label, tx) {
  const original = await snapshotWorld(world, {label});
  return normalizeTerminalMaintenance(original, tx, (snapshot, proof) =>
    save(`${name}-${label}-original.json`, {snapshot, ...proof}));
}

function cacheDigest(root) {
  const file = psModuleCachePath(root);
  try {
    checkOrdinaryPath(file);
    return {sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
  } catch (error) {
    return error.code === 'ENOENT' ? {sha256: null} : {sha256: null, readError: error.code ?? error.name};
  }
}

async function W0(world, log, through) {
  const {env, tools, runtime} = world;
  const record = log.run;
  const spec = migrationSpec(world, {operation: migration, run: 'migrate'});
  const invoke = phase(world, spec, tools.tool1);
  const check = (which, entry, opts) => zeroWorld(world, spec, () => invoke(which, entry, opts));
  await record('W0-1', 'preflight 通过且世界零写入', async () => {
    const result = await check('preflight');
    return {...result, ok: result.equal && result.result.status === 0 && result.result.json?.ok === true};
  });
  const reviewed = await record('W0-2', '两种预览的 reviewHash 相同且世界零写入', async () => {
    const preview = await check('preview');
    const alias = await check('apply');
    const reviewHash = preview.result.json?.reviewHash;
    return {preview, alias, reviewHash, ok: preview.equal && alias.equal && preview.result.status === 0 &&
      alias.result.status === 0 && /^[a-f0-9]{64}$/.test(reviewHash) && alias.result.json?.reviewHash === reviewHash};
  });
  if (!reviewed.reviewHash) return null;
  const reviewHash = reviewed.reviewHash;
  const apply = {apply: true, reviewHash};
  await record('W0-3', '拒绝错 hash，无事务或锁且世界零写入', async () => {
    const result = await check('apply', 'driver', {...apply, reviewHash: '0'.repeat(64)});
    const tx = transaction(env, spec.spec);
    const lockPresent = fs.existsSync(path.join(spec.spec.evidence, 'migration.lock'));
    return {...result, tx, lockPresent, ok: result.equal && result.result.code === 'STALE_MIGRATION_PREVIEW' &&
      tx === null && !lockPresent};
  });
  const g1 = await record('W0-4', '真实清单在 verify-writers-exited 拦截', async () => {
    if (!runtime.baseline(env).listeners.some(row => row.port === 6767)) return {skip: true, summary: '6767 没有监听者'};
    const result = await invoke('apply', 'ps', apply);
    const tx = transaction(env, spec.spec);
    const daemon = await runtime.inspectDaemon(env);
    return {result, tx, daemon, ok: result.code === 'MIGRATION_WRITERS_ALIVE' && tx?.status === 'interrupted' &&
      tx.steps.slice(0, 3).every(row => row.state === 'verified') && tx.steps[3]?.name === 'verify-writers-exited' &&
      tx.steps[3]?.state === 'pending' && tx.steps[3]?.code === 'MIGRATION_WRITERS_ALIVE' && daemon.state === 'stopped'};
  });
  const migrated = await record('W0-5', '迁移 14 步 verified', async () => {
    const result = await invoke('apply', 'driver', apply);
    save('inventory-dropped.json', {rows: result.dropped, scans: result.inventorySummary});
    const tx = transaction(env, spec.spec);
    return {result, tx, ok: result.status === 0 && applied(tx, 14)};
  });
  if (through) return {migrateRuns: [migrated.result], steps: migrated.tx?.steps, g1};
  if (!migrated.ok) return null;
  world.active = {spec: spec.spec, tool: tools.tool1};
  await record('W0-6', 'daemon 停止时 verify 拒绝且世界零写入', async () => {
    const result = await check('verify');
    return {...result, ok: result.equal && result.result.status !== 0 && Boolean(result.result.code)};
  });
  const daily = await record('W0-7', '日常启动且 git 插件运行', async () => ({...await dailyStart(world, spec.spec), ok: true}));
  const verified = await record('W0-8', 'PS verify 通过', async () => {
    const result = await invoke('verify');
    return {result, ok: result.status === 0 && result.json?.ok === true};
  });
  if (!daily.ok || !verified.ok) return {migrateRuns: [migrated.result], steps: migrated.tx.steps, g1};
  const terminalMigrated = await terminalSnapshot(world, 'W0', 'S_migrated', migrated.tx);
  const S_migrated = terminalMigrated.snapshot;
  const previousInstall = daily.plugin.path;
  await record('W0-9', '同 hash 原样返回 txn，世界零写入且无变更调用', async () => {
    const result = await check('apply', 'driver', apply);
    return {...result, ok: result.equal && result.result.status === 0 && isDeepStrictEqual(result.result.json, migrated.tx) &&
      result.result.audit.every(row => !row.mutating)};
  });
  await record('W0-10', '已迁移世界拒绝 migrate preflight，世界零写入', async () => {
    const same = migrationSpec(world, {operation: migration, run: 'repeat-migrate'});
    const result = await zeroWorld(world, same, () => phase(world, same, tools.tool1)('preflight'));
    return {...result, ok: result.equal && result.result.status !== 0 && codes(result.result).includes('PLUGIN_STATE_UNEXPECTED')};
  });
  await record('W0-11', '拒绝 update 到同一 commit，世界零写入', async () => {
    const same = migrationSpec(world, {operation: update, run: 'no-update', overrides: {
      commit: tools.source.revisions[0], source: spec.spec.source, reviewedCli: spec.spec.reviewedCli,
    }});
    const result = await zeroWorld(world, same, () => phase(world, same, tools.tool1)('preflight'));
    return {...result, ok: result.equal && codes(result.result).includes('PLUGIN_ALREADY_AT_COMMIT')};
  });
  const next = migrationSpec(world, {operation: update, run: 'update'});
  world.active = {spec: next.spec, tool: tools.tool2};
  const invokeUpdate = phase(world, next, tools.tool2);
  const updated = await record('W0-12', '更新 12 步 verified，旧安装目录删除', async () => {
    const preflight = await invokeUpdate('preflight');
    if (preflight.status !== 0) return {preflight, ok: false};
    const preview = await invokeUpdate('preview');
    if (!preview.json?.reviewHash) return {preflight, preview, ok: false};
    const result = await invokeUpdate('apply', 'driver', {apply: true, reviewHash: preview.json.reviewHash});
    const tx = transaction(env, next.spec);
    const install = readScopedJson(env, next.spec.config).plugins?.['terminal-claude-provider']?.path;
    return {preflight, preview, result, tx, install, previousInstall, ok: preflight.writes?.equal === true &&
      preview.writes?.equal === true && result.status === 0 && applied(tx, 12) &&
      Boolean(install) && path.relative(previousInstall, install) !== '' && !fs.existsSync(previousInstall)};
  });
  if (!updated.ok) return {S_migrated, migrateRuns: [migrated.result], steps: migrated.tx.steps, g1};
  const updateVerified = await record('W0-13', '更新后日常启动，PS verify 通过', async () => {
    const daily = await dailyStart(world, next.spec);
    const result = await invokeUpdate('verify');
    return {daily, result, ok: result.status === 0 && result.json?.ok === true};
  });
  const terminalUpdated = updateVerified.ok ? await terminalSnapshot(world, 'W0', 'S_updated', updated.tx) : null;
  return {S_migrated, S_updated: terminalUpdated?.snapshot ?? null,
    maintenanceEvidence: {migrated: terminalMigrated.evidence, updated: terminalUpdated?.evidence},
    migrateRuns: [migrated.result], updateRuns: [updated.result], steps: migrated.tx.steps, g1};
}

function mutationCounts(runs, steps) {
  const counts = Object.fromEntries(steps.map(name => [name, 0]));
  for (const run of runs) for (const row of run.audit ?? []) {
    if (row.mutating && Object.hasOwn(counts, row.step)) counts[row.step]++;
  }
  return counts;
}

export function compareMutationCounts(baseline, interrupted, steps) {
  const w0 = mutationCounts(baseline, steps);
  const w1 = mutationCounts(interrupted, steps);
  return {equal: isDeepStrictEqual(w0, w1), w0, w1};
}

async function W1(world, log, baseline, matrix) {
  const {tools} = world;
  await log.run('O-1', '记录四种路径写法的 preflight 和 preview 结果', async () => {
    const before = cacheDigest(world.env.root);
    const originals = {claudePath: world.paths.claudePath, paseoInstallRoot: world.base.paseoInstallRoot};
    const variants = {slash: value => value.replaceAll('\\', '/'), lower: value => value.toLowerCase(),
      trailing: value => value + '\\', mixed: value => value.toLowerCase().replaceAll('\\', '/') + '/'};
    const observations = {};
    for (const [name, transform] of Object.entries(variants)) {
      const overrides = Object.fromEntries(Object.entries(originals).map(([key, value]) => [key, transform(value)]));
      const spec = migrationSpec(world, {operation: migration, run: 'o1-' + name, overrides});
      const invoke = phase(world, spec, tools.tool1);
      observations[name] = {overrides, preflight: await invoke('preflight'), preview: await invoke('preview')};
    }
    return {observations, cache: {before, after: cacheDigest(world.env.root)},
      ok: Object.values(observations).every(row => row.preflight.writes?.equal && row.preview.writes?.equal)};
  });
  const record = (id, value) => log.record(id, '在指定边界切断并验证落盘状态', value,
    value.ok ? 'pass' : 'product-failure', value.run?.durationMs ??
    ((value.paused?.durationMs ?? 0) + (value.refused?.durationMs ?? 0)));
  const spec = migrationSpec(world, {operation: migration, run: 'migrate'});
  const migrated = await runForward(world, {spec, tool: tools.tool1, cuts: matrix.migrate,
    pauses: pauses.filter(row => row.operation === migration), record});
  const migrateVerify = migrated.runs.at(-1);
  const migrateApplied = applied(migrated.tx, 14);
  const terminalMigrated = migrateApplied && migrateVerify?.status === 0 && migrateVerify.json?.ok === true ?
    await terminalSnapshot(world, 'W1', 'S_migrated', migrated.tx) : null;
  let updated;
  let terminalUpdated;
  if (migrateApplied && migrateVerify?.json?.ok === true) {
    const next = migrationSpec(world, {operation: update, run: 'update'});
    updated = await runForward(world, {spec: next, tool: tools.tool2, cuts: matrix.update,
      pauses: pauses.filter(row => row.operation === update), record});
    if (applied(updated.tx, 12) && updated.runs.at(-1)?.status === 0 && updated.runs.at(-1).json?.ok === true) {
      terminalUpdated = await terminalSnapshot(world, 'W1', 'S_updated', updated.tx);
    }
  }
  await log.run('W1-a/b/c', '两条链终态、每步变更计数和回收锁与基线一致', async () => {
    const steps = migrationCuts.slice(baseline?.g1.skip ? 0 : 3).map(row => row.cut.name);
    const updateSteps = updateCuts.map(row => row.cut.name);
    const migratedState = compareTerminalSnapshots({snapshot: baseline?.S_migrated, evidence: baseline?.maintenanceEvidence?.migrated}, terminalMigrated);
    const updatedState = compareTerminalSnapshots({snapshot: baseline?.S_updated, evidence: baseline?.maintenanceEvidence?.updated}, terminalUpdated);
    const migrateAudit = compareMutationCounts(baseline?.migrateRuns ?? [], migrated.runs, steps);
    const updateAudit = compareMutationCounts(baseline?.updateRuns ?? [], updated?.runs ?? [], updateSteps);
    const mine = [migrated.tx?.recoveredLocks?.length ?? 0, updated?.tx?.recoveredLocks?.length ?? 0];
    const locks = [matrix.migrate.length + 2, matrix.update.length + 1];
    const ok = migrateApplied && applied(updated?.tx, 12) &&
      migrateVerify?.status === 0 && migrateVerify.json?.ok === true && updated.runs.at(-1)?.status === 0 &&
      updated.runs.at(-1).json?.ok === true && migratedState.equal && updatedState.equal && migrateAudit.equal &&
      updateAudit.equal && migrated.runs[0]?.writes?.equal === true && updated.runs[0]?.writes?.equal === true && isDeepStrictEqual(mine, locks);
    return {migratedState, updatedState, migrateAudit, updateAudit,
      phases: {migration: migrated.runs, update: updated?.runs},
      recoveredLocks: mine, expectedLocks: locks, ok};
  });
  return {S_migrated: terminalMigrated?.snapshot ?? null, S_updated: terminalUpdated?.snapshot ?? null,
    maintenanceEvidence: {migrated: terminalMigrated?.evidence, updated: terminalUpdated?.evidence}};
}

async function runWorld(name, runtime, head, old, log, beforeCleanup, baselineP0, trial = false) {
  const root = exclusiveRoot();
  const started = performance.now();
  let env;
  let world;
  let output;
  let cleanup;
  let specs;
  let p0Comparison;
  try {
    await log.run(`${name}-0`, 'r7b apply 通过，目录插件运行并取得 P0', async () => {
      env = await runtime.create(root);
      const tools = prepareTools({root, fromRepo: repo, head, readmeAppend, old});
      world = await buildR7bWorld({env, tools});
      if (name === 'W1') p0Comparison = compareSnapshots(baselineP0, world.p0);
      return {tools, base: world.base, P0: world.p0, volatile: world.volatile, pinnedOpenSsl: env.pinnedOpenSsl,
        r7b: world.fixtureEvidence, privateFileHashes: world.privateFiles, p0Comparison, ok: p0Comparison?.equal ?? true};
    });
    output = await beforeCleanup(world);
  } finally {
    const persistWorld = () => {
      save(`${name.toLowerCase()}-world.json`, {root, P0: world?.p0, volatile: world?.volatile,
        r7b: env?.r7bEvidence, specs, cleanup, durationMs: performance.now() - started});
      log.monitor(name, cleanup?.egress);
    };
    if (env) {
      const dir = path.join(root, 'specs');
      checkOrdinaryPath(dir);
      if (fs.existsSync(dir)) specs = Object.fromEntries(fs.readdirSync(dir).map(name => [name, readScopedJson(env, path.join(dir, name))]));
      const clean = async () => {
        try {
          cleanup = await runtime.destroy(env, file => fs.copyFileSync(file, path.join(evidenceDir, `${name}-daemon.log`)));
          if (fs.existsSync(root)) throw blocked('BLOCKED', 'isolated root remains after cleanup');
          return {cleanup, snapshots: output && {S_migrated: output.S_migrated, S_updated: output.S_updated},
            ok: name !== 'W0' || Boolean(output?.S_migrated && output?.S_updated)};
        } catch (error) {
          cleanup = error.cleanupEvidence ?? error.evidence ?? detail(error);
          throw error;
        } finally {
          persistWorld();
        }
      };
      if (name === 'W0' && !trial) await log.run('W0-14', '保存两个终态并清场，现网完整对照一致', clean);
      else await clean();
    } else persistWorld();
  }
  return {...output, P0: world?.p0, volatile: world?.volatile, cleanup};
}

async function runDrill(runtime, head, old) {
  const root = exclusiveRoot();
  function saveExits(first, second) {
    save('w1z-exits.json', {head, root, first: first?.status ?? null, second: second?.status ?? null,
      firstError: first?.stderr || null, secondError: second?.stderr || null, rootExists: fs.existsSync(root)});
  }
  saveExits();
  const env = await runtime.create(root);
  const node = fs.realpathSync(process.execPath);
  const input = path.join(root, 'drill.json');
  fs.writeFileSync(input, JSON.stringify({head, old, baseline: runtime.baseline(env)}), {flag: 'wx'});
  let first;
  let second;
  let cleanup;
  let identities;
  let checkpoint;
  let handoff;
  let absentAfterSecond = false;
  try {
    const childEnv = runtime.childEnv(env);
    const result = await runtime.runChild(env, node, [import.meta.filename, `--drill=${root}`], {drill: true,
      onCheckpoint(point, runner) {
        if (point.kind !== 'drill' || point.root !== root || point.cut?.name !== 'start-management-daemon') {
          throw blocked('BLOCKED', 'invalid drill checkpoint');
        }
        checkpoint = point;
        const state = runtime.state(env);
        if (!state?.drivers?.some(row => row.pid === point.driver?.pid && row.createdAt === point.driver.createdAt) ||
          !state.pid || !state.createdAt || state.pid === runner.pid || point.driver.pid === runner.pid) {
          throw blocked('BLOCKED', 'unregistered drill identities');
        }
        identities = {runner: {pid: runner.pid, createdAt: runner.createdAt}, drivers: state.drivers,
          daemon: {pid: state.pid, createdAt: state.createdAt}};
      },
    });
    if (!result.checkpoint) return {result, ok: false};
    const entry = path.join(import.meta.dirname, 'cleanup.mjs');
    const daemonLog = path.join(env.home, 'daemon.log');
    checkOrdinaryPath(daemonLog);
    if (fs.existsSync(daemonLog)) fs.copyFileSync(daemonLog, path.join(evidenceDir, 'w1z-daemon.log'));
    const args = [entry, root, '--egress-handoff'];
    handoff = {...runtime.beginCleanupHandoff(env), identities: [identities.runner, identities.daemon, ...identities.drivers]};
    first = await runtime.runChild(env, node, args, {cwd: repo, childEnv, track: false});
    handoff.finishedAt = Date.now();
    saveExits(first);
    if (first.status === 0 && !fs.existsSync(root)) {
      second = await runtime.runChild(env, node, args, {cwd: repo, childEnv, track: false});
      absentAfterSecond = !fs.existsSync(root);
      saveExits(first, second);
    }
  } finally {
    cleanup = fs.existsSync(root) ? await runtime.destroy(env, () => {}) :
      await runtime.finish(env, handoff && {...handoff, finishedAt: handoff.finishedAt ?? Date.now()});
  }
  return {identities, checkpoint, first, second, cleanup, root, ok: first?.status === 0 && second?.status === 0 && absentAfterSecond && !fs.existsSync(root)};
}

async function drillChild(runtime, root) {
  validateRunRoot(root);
  requireIsolatedProfile({root});
  const input = readScopedJson({root}, path.join(root, 'drill.json'));
  const env = await runtime.attach(root, input.baseline);
  const tools = prepareTools({root, fromRepo: repo, head: input.head, readmeAppend, old: input.old});
  const world = await buildR7bWorld({env, tools});
  const spec = migrationSpec(world, {operation: migration, run: 'migrate'});
  const invoke = phase(world, spec, tools.tool1);
  const preview = await invoke('preview');
  if (preview.status !== 0 || !preview.json?.reviewHash) throw blocked('E2E_DRILL_PREVIEW');
  const result = await invoke('apply', 'driver', {apply: true, reviewHash: preview.json.reviewHash,
    cut: cut('start-management-daemon', 'C2'), atCheckpoint: async (cut, driver, since, audit) => {
      await runtime.afterProduct(env, since, audit);
      process.stdout.write(JSON.stringify({checkpoint: {kind: 'drill', root, cut, driver}}) + '\n');
      await new Promise(() => setInterval(() => {}, 60_000));
    }});
  throw blocked('E2E_DRILL_NO_CHECKPOINT', result.code);
}

async function main(args) {
  const started = Date.now();
  const runtime = createRuntime({deadline: started + 60 * 60_000});
  if (process.platform !== 'win32' || !process.versions.node.startsWith('24.')) throw blocked('NEEDS_CONTEXT', 'E2E requires Windows and Node 24');
  if (args.length === 1 && args[0].startsWith('--drill=')) return drillChild(runtime, args[0].slice('--drill='.length));
  const {args: argv, old} = readReviewedArgs(args);
  const only = argv[0]?.match(/^--only=(W0|W1|W1-z)$/)?.[1];
  const trial = argv.length === 1 && argv[0] === '--through=W0-5';
  if (argv.length > 1 || (argv.length === 1 && !only && !trial)) throw blocked('E2E_ARGS');
  if (git(['status', '--short']) !== '') throw blocked('E2E_DIRTY_WORKTREE');
  const head = git(['rev-parse', 'HEAD']);
  fs.mkdirSync(evidenceDir, {recursive: true});
  const log = recorder(head);
  let w0;
  let w1;
  let matrix = {migrate: migrationCuts, update: updateCuts};
  try {
    if (trial) {
      await runWorld('W0', runtime, head, old, log, world => W0(world, log, true), undefined, true);
      log.omit(scenarioIds.slice(0, 6), '试跑前置步骤未完成');
      return log.hasFailure() ? 3 : 0;
    }
    if (!only || only === 'W0' || only === 'W1') {
      const w0Started = performance.now();
      w0 = await runWorld('W0', runtime, head, old, log, world => W0(world, log));
      log.omit(scenarioIds.filter(id => id.startsWith('W0-')), '迁移或更新前置步骤未完成');
      if (performance.now() - w0Started > 15 * 60_000) {
        matrix = {migrate: migrationCuts.filter(row => row.boundary === 'C2' || pauses.some(p => p.operation === migration && p.cut.name === row.cut.name)),
          update: updateCuts.filter(row => row.boundary === 'C2' || pauses.some(p => p.operation === update && p.cut.name === row.cut.name))};
        save('matrix-deferred.json', {reason: 'W0 超过 15 分钟', retained: matrix});
      }
    }
    if (!only || only === 'W1') {
      w1 = await runWorld('W1', runtime, head, old, log, world => W1(world, log, w0, matrix), w0?.P0);
      log.omit(scenarioIds.filter(id => !id.startsWith('W0-') && id !== 'W1-z'), '切点已延期或前置步骤未完成');
    }
    if (w0) save('terminal-snapshots.json', {version: 1, head, oldPin: old.pin, P0: w0.P0, S_migrated: w0.S_migrated,
      S_updated: w0.S_updated, volatile: {W0: w0.volatile, W1: w1?.volatile}, world: {W0: w0, W1: w1 ?? null}});
    if (!only || only === 'W1-z') await log.run('W1-z', '只结束子运行脚本，cleanup 两次退出 0', () => runDrill(runtime, head, old));
    if (git(['status', '--short']) !== '') throw blocked('E2E_DIRTY_WORKTREE', 'after scenarios');
    return log.hasFailure() ? 3 : 0;
  } finally {
    save('duration.json', {head, elapsedMs: Date.now() - started});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(JSON.stringify(detail(error)) + '\n');
    process.exitCode = stopped(error) ? 2 : 1;
  }
}
