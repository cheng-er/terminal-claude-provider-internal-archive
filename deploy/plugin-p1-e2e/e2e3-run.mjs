import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {runDeploy, runForward, runRollback, transaction} from './driver.mjs';
import {buildR7bWorld, migrationSpec, prepareTools} from './world.mjs';
import {createRuntime} from './runtime.mjs';
import {blocked, checkOrdinaryPath, readScopedJson} from './isolated-env-ext.mjs';
import {compareSnapshots, snapshotWorld} from './snapshot.mjs';
import {compareRollback, mutationCounts} from './rollback-snapshot.mjs';
import {beforeUpdate, cuts, early, full, partial, pauses, worldA, worldB} from './e2e3-plan.mjs';
import {compareArtifact, disposeLegacy} from './e2e3-fixtures.mjs';
import {checkoutEntry} from './measure-hs.mjs';
import {git, system32} from './windows-runtime.mjs';

const repo = path.resolve(import.meta.dirname, '../..');
const temp = 'D:/CCSwitch/tmp';
const evidenceRoot = path.resolve(repo, '../runs/e2e3');
const migrate = 'migrate-plugin';
const update = 'update-plugin';
const ids = [...worldA, ...worldB];
const isSafety = error => /^(?:BLOCKED|NEEDS_CONTEXT|EGRESS_|E2E_(?:SPEC_|SNAPSHOT_|ISOLATION_|TIMEOUT|WRITE_OBSERVER))/.test(error.code ?? '');
const reportError = error => ({code: error.code, message: error.message, evidence: error.cleanupEvidence ?? error.evidence,
  differences: error.differences, result: error.result});
const save = (dir, name, value) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file + '.pending', JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(file + '.pending', file);
  return file;
};

function readGit(...args) {
  const result = spawnSync(git, args, {cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 15_000});
  if (result.status !== 0) throw new Error(result.stderr || result.error?.message || 'Git failed');
  return result.stdout.trim();
}

function recorder(dir, head) {
  const rows = new Map();
  let current = null;
  const persist = () => save(dir, 'scenarios.json', {head, current, scenarios: ids.map(id => rows.get(id)).filter(Boolean)});
  const record = (id, expected, actual, durationMs, verdict) => {
    if (!ids.includes(id) || rows.has(id)) throw new Error('Unexpected scenario ' + id);
    const conclusion = verdict ?? (actual.skip ? 'skipped' : actual.ok === true ? 'pass' : 'product-failure');
    const evidence = save(dir, id + '.json', actual);
    const observed = actual.summary ?? actual.skip ?? actual.code ?? actual.result?.summary ?? {
      ok: actual.ok === true, equal: actual.comparison?.equal ?? actual.compared?.equal,
      status: actual.run?.status, productCode: actual.run?.code ?? actual.context?.applied?.code,
    };
    rows.set(id, {id, expected, actual: observed, conclusion, evidence, durationMs});
    persist();
  };
  return {
    record, persist,
    async run(id, expected, fn) {
      current = id;
      persist();
      const started = performance.now();
      try {
        const actual = await fn();
        record(id, expected, actual, performance.now() - started);
        return actual;
      } catch (error) {
        record(id, expected, reportError(error), performance.now() - started, isSafety(error) ? 'blocked' : 'runner-error');
        throw error;
      } finally {
        current = null;
        persist();
      }
    },
    omit(selected) {
      for (const id of selected) {
        if (!rows.has(id)) record(id, '完成场景', {summary: '前置场景未完成'}, 0, 'dependency-failed');
      }
    },
    failed: () => [...rows.values()].some(row => ['product-failure', 'dependency-failed'].includes(row.conclusion)),
  };
}

function exclusiveRoot(dir) {
  checkOrdinaryPath(temp);
  const foreign = fs.readdirSync(temp, {withFileTypes: true}).filter(row =>
    /^e2e[^-]*-/i.test(row.name) && (row.isDirectory() || row.isSymbolicLink())).map(row => row.name);
  if (foreign.length) {
    save(dir, 'foreign-roots.json', foreign);
    throw blocked('BLOCKED', 'another E2E isolation root exists');
  }
  return path.join(temp, 'e2e3-' + randomUUID());
}

const invoke = (world, spec, tool, phase, entry = 'ps', options = {}) =>
  runDeploy(world.env, {tool, spec, phase, entry, ...options});
const snapshot = world => snapshotWorld(world, {label: 'rollback', rollback: true});
const rolledBack = journal => journal?.status === 'rolled-back' && journal.actions.every(row => row.state === 'done');
const zero = (run, outputAllowed = false) => run.writes?.equal === true && (outputAllowed || run.writes.outputs.length === 0);
const rollbackCut = (name, at) => ({kind: 'step', name, at, occurrence: 1});

async function forward(world, run, operation = migrate) {
  const spec = migrationSpec(world, {operation, run});
  const tool = operation === migrate ? world.tools.tool1 : world.tools.tool2;
  const {tx, runs} = await runForward(world, {spec, tool});
  const count = operation === migrate ? 14 : 12;
  const effect = tx?.status === 'applied' && tx.steps.length === count && tx.steps.every(row => row.state === 'verified');
  const ok = effect && runs.at(-1)?.status === 0 && runs.at(-1)?.json?.ok === true;
  return {spec, tool, tx, runs, ok, snapshot: ok ? await snapshot(world) : undefined,
    summary: {transaction: tx?.status, verified: tx?.steps.filter(row => row.state === 'verified').length,
      lastStatus: runs.at(-1)?.status, lastCode: runs.at(-1)?.code}};
}

async function interruptedForward(world, run, operation, point) {
  const spec = migrationSpec(world, {operation, run});
  const tool = operation === migrate ? world.tools.tool1 : world.tools.tool2;
  world.active = {spec: spec.spec, tool};
  const preview = await invoke(world, spec, tool, 'preview');
  const hash = preview.json?.reviewHash;
  const applied = preview.status === 0 && /^[a-f0-9]{64}$/.test(hash ?? '') ?
    await invoke(world, spec, tool, 'apply', 'driver', {apply: true, reviewHash: hash, cut: point}) : null;
  const tx = transaction(world.env, spec.spec);
  const index = tx?.steps.findIndex(row => row.name === point.name) ?? -1;
  const expectedState = point.at === 'plan' ? 'pending' : 'applying';
  const ok = equal(applied?.checkpoint, point) && tx?.status === 'running' && index >= 0 &&
    tx.steps[index].state === expectedState && tx.steps.slice(0, index).every(row => row.state === 'verified');
  return {spec, tool, preview, applied, tx, ok};
}

async function rollbackFiles({world, spec, tool}) {
  const file = path.join(tool, 'deploy/plugin-migration-rollback-contract.mjs');
  checkOrdinaryPath(file);
  const contract = await import(pathToFileURL(file).href);
  return {journal: contract.rollbackJournalFile(spec.spec), preview: contract.rollbackPreviewFile(spec.spec),
    lock: path.join(spec.spec.evidence, 'migration.lock')};
}

async function preview(world, context, actions) {
  const run = await invoke(world, context.spec, context.tool, 'rollback');
  const actual = run.json?.actions;
  return {run, actions, actual, ok: run.status === 0 && run.json?.ok === true && run.json.blockers.length === 0 &&
    equal(actual, actions) && zero(run, true), summary: actual ? actual.join(', ') : run.code};
}

async function rollback(world, context, reviewed, options = {}) {
  const result = await runRollback(world, {spec: context.spec, tool: context.tool, reviewHash: reviewed.run.json.reviewHash, ...options});
  return {...result, ok: rolledBack(result.journal), summary: result.journal?.status ?? result.runs.at(-1)?.code};
}

async function comparison(world, before, daemon) {
  const after = await snapshot(world);
  return {comparison: compareRollback(before, after, {daemon}), after};
}

async function directoryStart(world) {
  await world.runtime.preProduct(world.env, world.active.spec);
  await world.runtime.startDaemon(world.env, {configure: false});
  const observed = await world.runtime.inspectDaemon(world.env);
  const plugin = observed.plugin;
  const ok = observed.state === 'running' && plugin?.enabled === true && plugin.status === 'running' &&
    plugin.installation?.identity?.kind === 'directory' && path.relative(world.paths.liveDirectoryPlugin, plugin.path) === '';
  return {observed, ok, safety: world.runtime.quick(world.env)};
}

async function measure(world, baseline, kind) {
  const checkout = (await world.runtime.inspectDaemon(world.env)).plugin?.path;
  if (typeof checkout !== 'string') throw blocked('E2E_ISOLATION_NOT_READY', 'measurement checkout missing');
  const hs = kind === 'hs';
  const entry = path.join(import.meta.dirname, hs ? 'measure-hs.mjs' : 'measure-dg.mjs');
  const source = checkoutEntry(world.env, checkout, hs ? 'server/trusted-path.mjs' : 'server/transport.mjs');
  const hasFeature = fs.readFileSync(source, 'utf8').includes(hs ? 'export function resetTrustedPathCache' : 'isCapabilityProbe');
  if (!hasFeature) return {skip: (hs ? 'HS' : 'DG') + ' 未合入'};
  await world.runtime.preProduct(world.env, baseline.spec.spec);
  const since = Date.now();
  let run;
  let safety;
  try {
    run = await world.runtime.runChild(world.env, baseline.spec.spec.nodePath, [entry, world.env.root, checkout]);
  } finally {
    safety = await world.runtime.afterProduct(world.env, since);
  }
  if (run.json?.error?.code === 'BLOCKED') throw blocked('BLOCKED', run.json.error.message);
  if (run.json?.code === 'NEEDS_CONTEXT') {
    throw Object.assign(blocked('NEEDS_CONTEXT', run.json.reason), {result: {run, safety}});
  }
  return {...run.json, run, safety, ok: run.status === 0 && run.json?.ok === true};
}

async function operateA(world, log, initial) {
  const {env, tools, runtime, paths} = world;
  const baseline = await log.run('A1', '迁移 14 步、日常启动与 PS verify 通过', () => forward(world, 'a-migrate'));
  if (!baseline.ok) return {};
  await log.run('M1', '两个 60 秒窗口的 HS 缓存命中率', () => measure(world, baseline, 'hs'));
  await log.run('M2', 'DG pin 和真实拒绝 open 各 10 次', () => measure(world, baseline, 'dg'));
  await log.run('R7', '损坏的工件哈希被阻止，apply 不留 journal 或锁', async () => {
    const file = path.join(env.root, 'specs/r7-artifact.json');
    const spec = {file, spec: {...baseline.spec.spec,
      rollbackArtifact: {...baseline.spec.spec.rollbackArtifact, sha256: '0'.repeat(64)},
    }};
    checkOrdinaryPath(file);
    fs.writeFileSync(file, JSON.stringify(spec.spec) + '\n', {flag: 'wx'});
    const info = {...baseline, spec};
    const files = await rollbackFiles({world, ...info});
    const bad = await invoke(world, spec, info.tool, 'rollback');
    const hash = bad.json?.reviewHash;
    const result = hash && await invoke(world, spec, info.tool, 'rollback', 'driver', {apply: true, reviewHash: hash, observeWrites: true});
    return {bad, result, ok: bad.json?.ok === false && equal(bad.json.blockers.map(item => item.code), ['ROLLBACK_ARTIFACT_INVALID']) &&
      zero(bad, true) && result?.code === 'ROLLBACK_PREVIEW_BLOCKED' && zero(result) &&
      !fs.existsSync(files.journal) && !fs.existsSync(files.lock)};
  });
  const reviewed = await log.run('R0a', '预览按序列出 20 个动作', () => preview(world, baseline, full));
  if (!reviewed.ok) return {};
  const probe = await log.run('R0b', '在真实清单的 quiesce-writers 停下', async () => {
    if (!runtime.baseline(env).listeners.some(row => row.port === 6767)) return {skip: '现网 6767 无监听者'};
    const run = await invoke(world, baseline.spec, baseline.tool, 'rollback', 'ps', {apply: true,
      reviewHash: reviewed.run.json.reviewHash, inventory: 'product'});
    const files = await rollbackFiles({world, ...baseline});
    const journal = fs.existsSync(files.journal) ? readScopedJson(env, files.journal) : null;
    const row = journal?.actions[2];
    return {run, journal, ok: journal?.status === 'interrupted' && journal.actions.slice(0, 2).every(item => item.state === 'done') &&
      row?.id === 'quiesce-writers' && row.state === 'pending' && row.code === 'MIGRATION_WRITERS_ALIVE'};
  });
  if (!probe.ok && !probe.skip) return {};
  await log.run('R0c', '同一 reviewHash 续跑，停在 quiesce-writers，零写入', async () => {
    if (probe.skip) return {skip: 'R0b 未创建续跑 journal'};
    const resumed = await preview(world, baseline, full);
    const {run} = resumed;
    return {...resumed, ok: resumed.ok && run.json.resume === true && run.json.reviewHash === reviewed.run.json.reviewHash &&
      equal(run.json.stoppedAt, {id: 'quiesce-writers', state: 'pending', code: 'MIGRATION_WRITERS_ALIVE'}) && zero(run)};
  });
  const done = await log.run('R0d', '审计驱动完成整链回退', () => rollback(world, baseline, reviewed));
  if (!done.ok) return {};
  const result = {counts: mutationCounts(done.runs), unmeasured: probe.skip ? [] : full.slice(0, 2)};
  await log.run('R0e', '回退后的文件和配置满足 5.3', async () => {
    const compared = await comparison(world, initial, 'stopped');
    result.diffs = compared.comparison.diffs.map(row => row.key);
    return {...compared, ok: compared.comparison.equal};
  });
  await log.run('R2', '重复 apply 原样返回且无调用无写入，预览 alreadyRolledBack', async () => {
    const run = await invoke(world, baseline.spec, baseline.tool, 'rollback', 'driver', {apply: true,
      reviewHash: reviewed.run.json.reviewHash, observeWrites: true});
    const again = await preview(world, baseline, full);
    return {run, again, ok: run.status === 0 && equal(run.json, done.journal) && run.audit.length === 0 &&
      zero(run) && again.ok && zero(again.run) && again.run.json.alreadyRolledBack === true};
  });
  const ready = await log.run('R6-start', 'r7b 日常启动后目录插件运行，核对 P0', async () => {
    const start = await directoryStart(world);
    const observed = await comparison(world, initial, 'running');
    return {start, ...observed, ok: start.ok && observed.comparison.equal};
  });
  if (!ready.start?.ok) return result;
  const halfway = await log.run('R3b', '在 install-git-plugin C2 中断，预览 12 个动作并回退到 P0', async () => {
    const context = await interruptedForward(world, 'a-half', migrate, rollbackCut('install-git-plugin', 'apply-exit'));
    if (!context.ok) return {context, ok: false};
    const view = await preview(world, context, partial);
    if (!view.ok) return {context, view, ok: false};
    const result = await rollback(world, context, view);
    if (!result.ok) return {context, view, result, ok: false};
    const compared = await comparison(world, initial, 'stopped');
    return {context, view, result, ...compared, ok: compared.comparison.equal};
  });
  await log.run('ART', '对照 r7b tar 中每个文件并列出安装树额外项', () => compareArtifact(world, tools.artifacts.r7b, paths.install, system32));
  if (halfway.result?.ok) {
    await log.run('R6', '真实 DS 处置后迁移并回退，回到 P0′ 且 run 字节不变', async () => {
      const start = await directoryStart(world);
      if (!start.ok) return {start, ok: false};
      const ds = await disposeLegacy(world);
      if (!ds.ok) return {start, ds, ok: false};
      const before = await snapshot(world);
      const fresh = await forward(world, 'a-ds');
      if (!fresh.ok) return {start, ds, before, fresh, ok: false};
      const view = await preview(world, fresh, full);
      if (!view.ok) return {start, ds, before, fresh, view, ok: false};
      const result = await rollback(world, fresh, view);
      if (!result.ok) return {start, ds, before, fresh, view, result, ok: false};
      const compared = await comparison(world, before, 'stopped');
      const immutableRun = ds.runHash === compared.after.registryBytes[ds.runFile];
      const counts = mutationCounts(result.runs);
      return {start, ds, before, fresh, view, result, ...compared, counts, immutableRun, ok: immutableRun && compared.comparison.equal};
    });
  }
  return result;
}

async function operateB(world, log, initial, reference) {
  const first = await log.run('R3a', '只做前两步后中断，预览 3 个动作，回退后 daemon 在跑', async () => {
    const context = await interruptedForward(world, 'b-early', migrate, rollbackCut('stop-daemon', 'plan'));
    if (!context.ok) return {context, ok: false};
    await world.runtime.stopDaemon(world.env);
    const view = await preview(world, context, early);
    if (!view.ok) return {context, view, ok: false};
    const result = await rollback(world, context, view);
    if (!result.ok) return {context, view, result, ok: false};
    const compared = await comparison(world, initial, 'running');
    return {context, view, result, ...compared, ok: compared.comparison.equal && result.journal.recoveredLocks?.length === 1};
  });
  if (!first.result?.ok) return;
  const base = await log.run('B1', '迁移、日常启动及 verify', () => forward(world, 'b-first'));
  if (!base.ok) return;
  const view = await preview(world, base, full);
  save(world.evidence, 'r1-preview.json', view);
  if (!view.ok) return;
  const interrupted = [];
  const result = await rollback(world, base, view, {cuts, pauses, record(id, actual) {
    interrupted.push([id, actual]);
    save(world.evidence, 'r1-progress.json', Object.fromEntries(interrupted));
  }});
  const counts = mutationCounts(result.runs);
  const lockCount = result.journal?.recoveredLocks?.length ?? 0;
  const baselineCounts = reference?.counts;
  const unmeasured = Object.fromEntries((reference?.unmeasured ?? []).map(id =>
    [id, '不可比较：R0b 走原样 PS 入口，没有审计']));
  const countMatch = id => baselineCounts && !Object.hasOwn(unmeasured, id) ? (counts[id] ?? 0) === (baselineCounts[id] ?? 0) : null;
  const countsOk = Boolean(baselineCounts) && full.every(id => Object.hasOwn(unmeasured, id) || countMatch(id) === true);
  save(world.evidence, 'r1-audit-summary.json', {counts, baselineCounts, unmeasured, countsOk, lockCount});
  for (const [id, actual] of interrupted) {
    const action = cuts.find(row => row.id === id)?.cut.name;
    const matches = action ? countMatch(action) : true;
    const auditNote = unmeasured[action];
    const durationMs = (actual.run?.durationMs ?? 0) + (actual.paused?.durationMs ?? 0) + (actual.refused?.durationMs ?? 0);
    log.record(id, '切点或停顿符合预期，续跑完成且动作变更次数一致', {
      ...actual, action, counts: action && !auditNote && [baselineCounts?.[action] ?? 0, counts[action] ?? 0], matches, lockCount,
      summary: {action, checkpoint: actual.run?.checkpoint ?? actual.paused?.checkpoint, refusal: actual.refused?.code, matches, auditNote},
      ok: actual.ok && result.ok && lockCount === cuts.length + pauses.length && (matches === true || Boolean(auditNote)),
    }, durationMs);
  }
  save(world.evidence, 'r1-complete.json', result);
  if (!result.ok) return;
  await log.run('R1e', '满足 5.3 且和 R0e 差异键集合相同', async () => {
    const compared = await comparison(world, initial, 'stopped');
    const keys = compared.comparison.diffs.map(row => row.key);
    return {...compared, baseline: reference?.diffs, keys, ok: compared.comparison.equal && equal(keys, reference?.diffs)};
  });
  const second = await log.run('B2', 'r7b 日常启动后再次迁移，重复归档分支和 verify 通过', async () => {
    const start = await directoryStart(world);
    return start.ok ? {start, ...await forward(world, 'b-second')} : {start, ok: false};
  });
  if (!second.ok) return;
  const unswitched = await log.run('R4', 'update 换版前回退，8 个动作，B2 的 migrate verify 通过', async () => {
    const context = await interruptedForward(world, 'b-update-partial', update, rollbackCut('start-management-daemon', 'apply-exit'));
    if (!context.ok) return {context, ok: false};
    const view = await preview(world, context, beforeUpdate);
    if (!view.ok) return {context, view, ok: false};
    const result = await rollback(world, context, view);
    if (!result.ok) return {context, view, result, ok: false};
    world.active = {spec: second.spec.spec, tool: second.tool};
    await world.runtime.preProduct(world.env, second.spec.spec);
    await world.runtime.startDaemon(world.env, {configure: false});
    const verify = await invoke(world, second.spec, second.tool, 'verify', 'ps', {observeWrites: true});
    const after = await snapshot(world);
    const compared = compareSnapshots(second.snapshot, after);
    return {context, view, result, verify, compared, ok: verify.status === 0 && verify.json?.ok === true && zero(verify, true) && compared.equal};
  });
  if (!unswitched.result?.ok) return;
  const switched = await log.run('R5a', 'update 换版后预览拒绝，退出 2，无预览文件且零写入', async () => {
    const context = await forward(world, 'b-updated', update);
    if (!context.ok) return {context, ok: false};
    const files = await rollbackFiles({world, ...context});
    const run = await invoke(world, context.spec, context.tool, 'rollback');
    return {context, run, ok: run.status === 2 && run.code === 'ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED' &&
      zero(run) && !fs.existsSync(files.preview)};
  });
  if (!switched.context?.ok) return;
  await log.run('R5b', '观察旧 migrate spec 被拒或完整回到 P0', async () => {
    const run = await invoke(world, second.spec, second.tool, 'rollback');
    if (run.json?.ok !== true || run.status !== 0) {
      return {run, ok: Boolean(run.code) && zero(run), summary: run.code ?? '预览返回 blockers'};
    }
    world.active = {spec: second.spec.spec, tool: second.tool};
    const result = await rollback(world, second, {run});
    if (!result.ok) return {run, result, ok: false};
    const compared = await comparison(world, initial, 'stopped');
    return {run, result, ...compared, ok: compared.comparison.equal};
  });
}

async function runWorld(name, runtime, head, log, dir, referenceP0, operate) {
  const root = exclusiveRoot(dir);
  const started = performance.now();
  let env;
  let world;
  let cleanup;
  let specs;
  try {
    const opening = await log.run(name + '0', 'r7b 世界与 E2E-2 的 P0 一致', async () => {
      env = await runtime.create(root);
      const tools = prepareTools({root, fromRepo: repo, head, readmeAppend: '\nIsolated plugin update smoke fixture.\n'});
      world = await buildR7bWorld({env, tools});
      world.evidence = dir;
      const compared = compareSnapshots(referenceP0, world.p0);
      return {base: world.base, tools, p0: world.p0, compared, volatile: world.volatile, pinnedOpenSsl: env.pinnedOpenSsl,
        fixture: world.fixtureEvidence, privateFileHashes: world.privateFiles, ok: compared.equal};
    });
    if (world) return await operate(world, log, await snapshot(world), opening);
  } finally {
    if (env) {
      try {
        const folder = path.join(root, 'specs');
        checkOrdinaryPath(folder);
        if (fs.existsSync(folder)) specs = Object.fromEntries(fs.readdirSync(folder).map(file => [file, readScopedJson(env, path.join(folder, file))]));
      } finally {
        try {
          cleanup = await runtime.destroy(env, file => fs.copyFileSync(file, path.join(dir, name + '-daemon.log')));
          if (fs.existsSync(root)) throw blocked('BLOCKED', 'isolated root remains after cleanup');
        } catch (error) {
          cleanup = reportError(error);
          throw error;
        } finally {
          save(dir, name + '-world.json', {root, cleanup, specs, durationMs: performance.now() - started});
        }
      }
    }
  }
}

async function main(args) {
  const started = Date.now();
  if (process.platform !== 'win32' || !process.versions.node.startsWith('24.')) throw blocked('NEEDS_CONTEXT', 'Windows Node 24 required');
  if (args.length > 1 || (args.length && args[0] !== '--trial')) throw new Error('Expected --trial or no arguments');
  const trial = args[0] === '--trial';
  const head = readGit('rev-parse', 'HEAD');
  const branch = readGit('branch', '--show-current');
  if (!trial && branch.endsWith('-tmp')) throw blocked('NEEDS_CONTEXT', 'formal starting point required');
  if (readGit('status', '--short') !== '') throw new Error('Clean worktree required');
  const evidence = trial ? path.join(evidenceRoot, 'trial-' + new Date().toISOString().replaceAll(':', '-')) : evidenceRoot;
  fs.mkdirSync(evidence, {recursive: true});
  const log = recorder(evidence, head);
  const runtime = createRuntime({deadline: started + 60 * 60_000});
  let status;
  try {
    const {P0} = JSON.parse(fs.readFileSync(path.resolve(repo, '../runs/e2e2/terminal-snapshots.json'), 'utf8'));
    const reference = await runWorld('A', runtime, head, log, evidence, P0, operateA);
    log.omit(worldA);
    await runWorld('B', runtime, head, log, evidence, P0, (world, log, initial) => operateB(world, log, initial, reference));
    log.omit(worldB);
    if (readGit('status', '--short') !== '') throw new Error('Worktree changed during E2E-3');
    status = log.failed() ? 3 : 0;
    return status;
  } catch (error) {
    status = isSafety(error) ? 2 : 1;
    save(evidence, 'error.json', reportError(error));
    throw error;
  } finally {
    save(evidence, 'duration.json', {head, branch, trial, status, elapsedMs: Date.now() - started});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(JSON.stringify(reportError(error)) + '\n');
    process.exitCode = isSafety(error) ? 2 : 1;
  }
}
