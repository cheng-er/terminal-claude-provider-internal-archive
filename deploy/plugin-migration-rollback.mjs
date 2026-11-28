import fs from 'node:fs';
import path from 'node:path';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {noLinks, tree} from './engine.mjs';
import {fail, sha} from './platform.mjs';
import {activationPermitFile, projectionsRecordFile} from './plugin-migration-activation-contract.mjs';
import {maintenanceMarkerFile, requireDaemon} from './plugin-migration-data.mjs';
import {
  checked, checkHostAndVersionGate, claim, migrationReviewHash, owner, projectError, readLock, readRecord,
  record, requireOk, serializablePlan, validateMigrationSpec
} from './plugin-migration.mjs';
import {configRollbackActionFactory, planActivationPermitRestore} from './plugin-migration-rollback-config.mjs';
import {pluginRollbackActionFactory} from './plugin-migration-rollback-plugin.mjs';
import {reviewedHostPreviewDiagnostic} from './reviewed-paseo.mjs';
import {
  ROLLBACK_ACTIONS, ROLLBACK_JOURNAL_KIND, ROLLBACK_PREVIEW_PHASE, forwardRow,
  forwardTransactionFile, migrationAgentsRoot, rollbackActionIds, rollbackActionMeta,
  rollbackDaemonPause, rollbackJournalFile, rollbackPreviewFile
} from './plugin-migration-rollback-contract.mjs';

const ok = () => ({ok:true, code:null});
const actionPlan = summary => ({ok:true, summary, digest:migrationReviewHash(summary)});
const verify = (matches, code) => matches ? ok() : {ok:false, code};
const daemonStatus = async deps => (await deps.pluginCli.daemonStatus()).localDaemon;
const migrationLock = spec => path.join(spec.evidence, 'migration.lock');
const runtimeFile = spec => path.join(spec.registry, 'terminal-chat-runtime.json');
const stopRequestFile = spec => path.join(spec.registry, 'stop-request.json');
const hostSettingsFile = spec => path.join(spec.home, 'plugin-settings', 'terminal-claude-provider', 'runtime.json');

function fileSha(file) {
  noLinks(file);
  const info = fs.statSync(file, {throwIfNoEntry:false});
  if (!info) return null;
  if (!info.isFile()) fail('NON_REGULAR_FILE');
  return sha(fs.readFileSync(file));
}

function readback(id, spec, {summary, restore}) {
  switch (id) {
    case 'undo-publish-projections':
      return fileSha(projectionsRecordFile(spec)) === (restore.record.existed ? restore.record.sha256 : null) &&
        fileSha(runtimeFile(spec)) === restore.runtime.beforeSha256;
    case 'undo-import-settings':
      return fileSha(hostSettingsFile(spec)) === summary.beforeSha256;
    case 'undo-verify-writers-exited':
      return !summary.coordinator || fileSha(stopRequestFile(spec)) === restore.stopRequest.sha256;
  }
}

function guardedAction(action, meta, deps) {
  if (meta.needs === null || meta.sets !== null) return action;
  return {
    ...action,
    async plan() {
      await requireDaemon(deps, meta.needs);
      return action.plan();
    },
    async apply(plan) {
      await requireDaemon(deps, meta.needs);
      return action.apply(plan);
    }
  };
}

export function engineRollbackActionFactory(id, {spec, deps, tx, stepFactory}) {
  if (!Object.hasOwn(ROLLBACK_ACTIONS, id) || ROLLBACK_ACTIONS[id].owner !== 'engine') return null;
  const meta = ROLLBACK_ACTIONS[id];
  const step = () => stepFactory(meta.step, {spec, deps});
  if (id.startsWith('quiesce-')) {
    return guardedAction({
      id,
      plan: () => step().plan(),
      async apply(plan) {
        const forward = step();
        const result = await forward.apply(plan);
        if (id !== 'quiesce-writers' || result?.ok === false) return result;
        const restored = await forward.rollback(null, plan);
        return restored.ok ? result : restored;
      },
      async verify(plan) {
        const result = await step().verify(plan);
        if (id !== 'quiesce-writers' || !result.ok) return result;
        return verify(fileSha(stopRequestFile(spec)) === plan.restore.stopRequest.sha256, 'ROLLBACK_READBACK_MISMATCH');
      }
    }, meta, deps);
  }
  const row = meta.step === null ? null : forwardRow(tx, meta.step);
  const undo = () => step().rollback(row.journal, row.plan);
  if (meta.sets !== null) {
    const summary = row ? {step:meta.step, target:meta.sets} : {target:meta.sets};
    return {
      id,
      plan: () => actionPlan(summary),
      async apply() {
        if (await daemonStatus(deps) === meta.sets) return ok();
        if (row) return undo();
        if (meta.sets === 'running') await deps.pluginCli.daemonStart();
        else await deps.pluginCli.daemonStop();
        return ok();
      },
      async verify() {
        return verify(await daemonStatus(deps) === meta.sets, 'ROLLBACK_DAEMON_STATE_MISMATCH');
      }
    };
  }
  if (meta.keptCode !== null) {
    return {
      id,
      plan: () => actionPlan({step:meta.step, kept:meta.keptCode}),
      apply: () => ({ok:true, result:{code:meta.keptCode}}),
      verify: ok
    };
  }
  return guardedAction({
    id,
    plan: () => actionPlan({step:meta.step}),
    apply: undo,
    verify: () => verify(readback(id, spec, row.plan), 'ROLLBACK_READBACK_MISMATCH')
  }, meta, deps);
}

export const ROLLBACK_ACTION_FACTORIES = Object.freeze([
  configRollbackActionFactory, pluginRollbackActionFactory, engineRollbackActionFactory
]);

export function createRollbackActionFactory(factories = ROLLBACK_ACTION_FACTORIES) {
  return (id, context) => {
    rollbackActionMeta(id);
    const matches = factories.map(factory => factory(id, context)).filter(action => action != null);
    if (matches.length > 1) fail('ROLLBACK_ACTION_AMBIGUOUS');
    if (matches.length !== 1 || matches[0].id !== id) fail('ROLLBACK_ACTION_NOT_WIRED');
    return matches[0];
  };
}

export const rollbackActionFactory = createRollbackActionFactory();

function forwardTransaction(spec) {
  const file = forwardTransactionFile(spec);
  noLinks(file);
  let bytes, tx;
  try {
    bytes = fs.readFileSync(file);
    tx = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') fail('ROLLBACK_NO_TRANSACTION');
    if (error instanceof SyntaxError) fail('MIGRATION_JOURNAL_INCOMPLETE');
    throw error;
  }
  if (tx?.operation !== spec.operation || tx.version !== 1) fail('MIGRATION_JOURNAL_INCOMPLETE');
  return {tx, transactionSha256:sha(bytes)};
}

function readJournal(spec) {
  const journal = readRecord(rollbackJournalFile(spec));
  if (journal && (journal.kind !== ROLLBACK_JOURNAL_KIND || journal.version !== 1 || journal.operation !== spec.operation ||
      !['running', 'interrupted', 'rolled-back'].includes(journal.status) || !Array.isArray(journal.actions))) {
    fail('MIGRATION_JOURNAL_INCOMPLETE');
  }
  return journal;
}

const stoppedAction = journal => journal.actions.find(row => row.state !== 'done');

const previewHeader = spec => ({version:1, phase:ROLLBACK_PREVIEW_PHASE, dryRun:true, operation:spec.operation});

async function reviewedHostIdentity(spec, deps) {
  if (typeof deps.resolveReviewedHost !== 'function') fail('REVIEWED_HOST_REGISTRY_INVALID');
  const {version, entry:{installIdentity}} = await deps.resolveReviewedHost({
    paseoInstallRoot:spec.paseoInstallRoot, rehearsalRoot:spec.rehearsalRoot
  }, deps.reviewedHostOptions ?? {});
  return {version, paseoExeSha256:installIdentity.paseoExe.sha256, appAsarSha256:installIdentity.appAsar.sha256};
}

function hostMatches(expected, actual) {
  return expected === undefined || (expected?.paseoExeSha256 === actual.paseoExeSha256 &&
    expected?.appAsarSha256 === actual.appAsarSha256);
}

function forwardHostMatches(spec, tx, actual) {
  const reviewed = readRecord(path.join(spec.evidence, 'migration-preview.json'));
  if (!reviewed?.inputs?.reviewedHost) fail('REVIEWED_IDENTITY_REQUIRED');
  if (reviewed.reviewHash !== tx.reviewHash || migrationReviewHash(reviewed.inputs) !== tx.reviewHash) fail('MIGRATION_REVIEW_MISMATCH');
  const host = reviewed.inputs.reviewedHost, recorded = tx.reviewedHost;
  if (!host || typeof host.version !== 'string' || !/^[a-f0-9]{64}$/.test(host.paseoExe?.sha256 ?? '') ||
      !/^[a-f0-9]{64}$/.test(host.appAsar?.sha256 ?? '')) fail('MIGRATION_JOURNAL_INCOMPLETE');
  if (recorded !== undefined && (recorded?.version !== host.version || recorded?.paseoExe?.sha256 !== host.paseoExe.sha256 ||
      recorded?.appAsar?.sha256 !== host.appAsar.sha256)) fail('MIGRATION_REVIEW_MISMATCH');
  return host.version === actual.version && host.paseoExe.sha256 === actual.paseoExeSha256 &&
    host.appAsar.sha256 === actual.appAsarSha256;
}

function refusedPreview(spec, code, diagnostic = {}) {
  return {...previewHeader(spec), ok:false, blockers:[{code, detail:null}], ...diagnostic};
}

function journalPreview(spec, journal, reviewedHost) {
  if (!hostMatches(journal.reviewedHost, reviewedHost)) return refusedPreview(spec, 'REVIEWED_HOST_CHANGED');
  const row = stoppedAction(journal);
  const alreadyRolledBack = journal.status === 'rolled-back';
  return {
    ...previewHeader(spec), ok:true, blockers:[], actions:journal.actions.map(action => action.id),
    reviewHash:journal.reviewHash, reviewedHost, alreadyRolledBack, resume:!alreadyRolledBack,
    stoppedAt:row ? {id:row.id, state:row.state, code:row.code} : null
  };
}

function checkActivationPermit(spec, tx) {
  const row = tx.steps.find(step => step.name === 'commit-activation');
  if (!row?.plan?.summary?.permit || !row?.plan?.restore?.permit) return;
  planActivationPermitRestore(spec, row.plan);
}

async function preview(spec, deps, actionFactory, {tx, transactionSha256}, reviewedHost) {
  const daemon = await daemonStatus(deps);
  const actions = rollbackActionIds(tx, daemon);
  for (const id of actions) actionFactory(id, {spec, deps, tx, stepFactory:null});
  const blockers = [];
  async function observe(probe) {
    try {
      return await probe();
    } catch (error) {
      if (projectError(error)) blockers.push({code:error.code, detail:null});
      else blockers.push({code:'ROLLBACK_PREVIEW_IO_ERROR', detail:error?.code ?? null});
      return null;
    }
  }
  const row = tx.steps.find(step => step.state !== 'verified');
  const forward = {
    operation:tx.operation, status:tx.status, reviewHash:tx.reviewHash,
    stoppedAt:row ? {name:row.name, state:row.state, code:row.code} : null
  };
  const plugin = daemon === 'running' ? await observe(async () => deps.pluginRevision(await deps.pluginCli.list())) : null;
  const files = {};
  for (const [key, file] of Object.entries({
    config:spec.config, runtime:runtimeFile(spec), marker:maintenanceMarkerFile(spec), permit:activationPermitFile(spec),
    projections:projectionsRecordFile(spec), stopRequest:stopRequestFile(spec),
    coordinatorLock:path.join(spec.registry, 'coordinator.lock'), hostSettings:hostSettingsFile(spec)
  })) files[key] = await observe(() => fileSha(file));
  try {
    checkActivationPermit(spec, tx);
  } catch (error) {
    const blocker = projectError(error)
      ? {code:error.code, detail:null}
      : {code:'ROLLBACK_PREVIEW_IO_ERROR', detail:error?.code ?? null};
    if (!blockers.some(item => item.code === blocker.code && item.detail === blocker.detail)) blockers.push(blocker);
  }
  const install = await observe(() => migrationReviewHash(tree(spec.install)));
  const artifactValid = await observe(() => {
    const {path:artifact, sha256} = spec.rollbackArtifact;
    noLinks(artifact);
    return fs.statSync(artifact, {throwIfNoEntry:false})?.isFile() === true && sha(fs.readFileSync(artifact)) === sha256;
  });
  const directoryPresent = spec.operation === 'migrate-plugin' ? await observe(() => {
    noLinks(spec.liveDirectoryPlugin);
    return fs.statSync(spec.liveDirectoryPlugin, {throwIfNoEntry:false})?.isDirectory() === true;
  }) : null;
  const rollbackArtifact = artifactValid === true;
  const liveDirectoryPlugin = spec.operation === 'migrate-plugin' ? directoryPresent === true : null;
  const registry = await observe(async () => {
    const gate = await deps.registryGate(spec);
    return {safe:gate.safe, active:gate.active.length};
  });
  const classify = await observe(async () => {
    const result = await deps.classify({registry:spec.registry, agentsRoot:migrationAgentsRoot(spec)});
    return {blocking:result.blocking, counts:result.counts};
  });
  for (const [code, blocked] of Object.entries({
    ROLLBACK_GATE_BLOCKED: registry && (registry.safe !== true || registry.active > 0),
    MAINTENANCE_DATA_BLOCKING: classify && classify.blocking !== false,
    ROLLBACK_ARTIFACT_INVALID: artifactValid === false,
    ROLLBACK_DIRECTORY_PLUGIN_MISSING: actions.includes('reinstall-directory-plugin') && directoryPresent === false
  })) {
    if (blocked) blockers.push({code, detail:null});
  }
  blockers.sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
  const inputs = {
    spec:migrationReviewHash(spec), transactionSha256, forward, daemon, plugin, files, install, rollbackArtifact,
    liveDirectoryPlugin, gates:{registry, classify}, actions, reviewedHost
  };
  return {...previewHeader(spec), ok:blockers.length === 0, blockers, actions, inputs, reviewHash:migrationReviewHash(inputs)};
}

export async function migrationRollbackPreview(input, deps, {actionFactory = rollbackActionFactory} = {}) {
  const spec = validateMigrationSpec(input);
  let reviewedHost;
  try {
    reviewedHost = await reviewedHostIdentity(spec, deps);
  } catch (error) {
    if (!['REVIEWED_HOST_UNKNOWN', 'REVIEWED_HOST_REGISTRY_INVALID', 'REVIEWED_HOST_BUILD_MISMATCH'].includes(error?.code)) throw error;
    return refusedPreview(spec, error.code, reviewedHostPreviewDiagnostic(error));
  }
  const lock = migrationLock(spec);
  readLock(lock);
  let held = false, stale;
  try {
    const completed = readJournal(spec)?.status === 'rolled-back';
    if (!completed) {
      stale = claim(lock, owner());
      held = true;
    }
    let current = await reviewedHostIdentity(spec, deps);
    if (!hostMatches(reviewedHost, current)) return refusedPreview(spec, 'REVIEWED_HOST_CHANGED');
    const forward = forwardTransaction(spec);
    try {
      if (!forwardHostMatches(spec, forward.tx, current)) return refusedPreview(spec, 'REVIEWED_HOST_CHANGED');
    } catch (error) {
      if (['REVIEWED_IDENTITY_REQUIRED', 'MIGRATION_REVIEW_MISMATCH', 'MIGRATION_JOURNAL_INCOMPLETE'].includes(error?.code)) return refusedPreview(spec, error.code);
      throw error;
    }
    try{checkHostAndVersionGate(spec, forward.tx, deps);}
    catch(error){if(projectError(error))return refusedPreview(spec,error.code,reviewedHostPreviewDiagnostic(error));throw error;}
    const journal = readJournal(spec);
    if (completed) {
      readLock(lock);
      if (journal?.status !== 'rolled-back') fail('STALE_ROLLBACK_PREVIEW');
      if (journal.transactionSha256 !== forward.transactionSha256) fail('ROLLBACK_TRANSACTION_CHANGED');
    }
    if (journal) return journalPreview(spec, journal, current);
    const report = await preview(spec, deps, actionFactory, forward, current);
    current = await reviewedHostIdentity(spec, deps);
    if (!hostMatches(reviewedHost, current)) return refusedPreview(spec, 'REVIEWED_HOST_CHANGED');
    const {transactionSha256} = forwardTransaction(spec);
    if (readJournal(spec)) fail('STALE_ROLLBACK_PREVIEW');
    requirePreviewTransaction(report, transactionSha256);
    return record(spec, report);
  } catch (error) {
    const diagnostic = reviewedHostPreviewDiagnostic(error);
    if (diagnostic.next) return refusedPreview(spec, error.code, diagnostic);
    throw error;
  } finally {
    if (held) {
      if (stale) await atomicJson(lock, stale);
      else fs.unlinkSync(lock);
    }
  }
}

function checkJournal(journal, reviewHash, transactionSha256, reviewedHost) {
  if (!hostMatches(journal.reviewedHost, reviewedHost)) fail('REVIEWED_HOST_CHANGED');
  if (journal.reviewHash !== reviewHash) fail('MIGRATION_ROLLBACK_REVIEW_MISMATCH');
  if (journal.transactionSha256 !== transactionSha256) fail('ROLLBACK_TRANSACTION_CHANGED');
}

function requirePreviewTransaction(reviewed, transactionSha256) {
  if (reviewed?.inputs?.transactionSha256 !== transactionSha256) fail('STALE_ROLLBACK_PREVIEW');
}

function checkPreview(reviewed, reviewHash) {
  if (!reviewed.ok) {
    throw Object.assign(new Error('ROLLBACK_PREVIEW_BLOCKED'), {
      code:'ROLLBACK_PREVIEW_BLOCKED', detail:reviewed.blockers.map(blocker => blocker.code)
    });
  }
  if (reviewed.reviewHash !== reviewHash) fail('STALE_ROLLBACK_PREVIEW');
}

async function checkDaemon(deps, meta, state) {
  if (meta.needs === null && meta.sets === null) return;
  const current = await daemonStatus(deps);
  const targetReached = state === 'applying' && meta.sets !== null && current === meta.sets;
  const needsMet = meta.needs === null ? current === 'running' || current === 'stopped' : current === meta.needs;
  if (!needsMet && !targetReached) {
    throw rollbackDaemonPause(meta.needs ?? (meta.sets === 'running' ? 'stopped' : 'running'));
  }
}

async function runAction(row, {spec, deps, tx, stepFactory, actionFactory}, readPlan, save, beforeApply) {
  const meta = rollbackActionMeta(row.id);
  const action = actionFactory(row.id, {spec, deps, tx, stepFactory});
  if (row.state === 'pending') {
    await checkDaemon(deps, meta, 'pending');
    row.plan = serializablePlan(checked(await action.plan()));
    row.code = null;
    row.state = 'applying';
    await save();
  }
  if (row.state !== 'applying' || !row.plan) fail('MIGRATION_JOURNAL_INCOMPLETE');
  await checkDaemon(deps, meta, 'applying');
  const plan = readPlan();
  try { beforeApply(); }
  catch (error) { return {error}; }
  const result = checked(await action.apply(plan));
  row.result = result?.result ?? null;
  await save();
  requireOk(await action.verify(readPlan()));
  row.state = 'done';
  await save();
}

async function interrupt(journal, row, error, save, forceSave = true) {
  if (error?.code === 'MIGRATION_PLAN_NOT_SERIALIZABLE') throw error;
  const hasCode = projectError(error);
  const changed = hasCode || row.code !== null || journal.status !== 'interrupted';
  row.code = null;
  if (hasCode) {
    row.state = 'pending';
    row.plan = null;
    row.result = null;
    row.code = error.code;
  }
  journal.status = 'interrupted';
  if (changed || forceSave) await save();
  throw error;
}
export async function migrationRollbackApply(input, deps, {reviewHash, actionFactory = rollbackActionFactory, stepFactory} = {}) {
  const spec = validateMigrationSpec(input);
  if (typeof stepFactory !== 'function') fail('MIGRATION_NOT_WIRED');
  const reviewedHost = await reviewedHostIdentity(spec, deps);
  let {tx, transactionSha256} = forwardTransaction(spec);
  if (!forwardHostMatches(spec, tx, reviewedHost)) fail('REVIEWED_HOST_CHANGED');
  checkHostAndVersionGate(spec, tx, deps);
  let journal = readJournal(spec);
  let reviewed;
  const lock = migrationLock(spec), file = rollbackJournalFile(spec);
  if (journal) {
    checkJournal(journal, reviewHash, transactionSha256, reviewedHost);
    if (journal.status === 'rolled-back') {
      readLock(lock);
      return journal;
    }
  } else {
    readLock(lock);
    const saved = readRecord(rollbackPreviewFile(spec), 'STALE_ROLLBACK_PREVIEW');
    if (saved?.reviewHash === reviewHash && saved?.inputs &&
        migrationReviewHash(saved.inputs) === reviewHash &&
        !hostMatches(saved.inputs.reviewedHost, reviewedHost)) fail('REVIEWED_HOST_CHANGED');
    reviewed = await preview(spec, deps, actionFactory, {tx, transactionSha256}, reviewedHost);
    checkPreview(reviewed, reviewHash);
  }
  const stale = claim(lock, owner());
  try {
    const lockedHost = await reviewedHostIdentity(spec, deps);
    if (!hostMatches(reviewedHost, lockedHost)) fail('REVIEWED_HOST_CHANGED');
    ({tx, transactionSha256} = forwardTransaction(spec));
    if (!forwardHostMatches(spec, tx, lockedHost)) fail('REVIEWED_HOST_CHANGED');
    checkHostAndVersionGate(spec, tx, deps);
    journal = readJournal(spec);
    if (journal) {
      checkJournal(journal, reviewHash, transactionSha256, reviewedHost);
      if (journal.status === 'rolled-back') return journal;
    } else {
      requirePreviewTransaction(reviewed, transactionSha256);
      checkPreview(reviewed, reviewHash);
      journal = {
        version:1, kind:ROLLBACK_JOURNAL_KIND, operation:spec.operation, forwardReviewHash:tx.reviewHash,
        transactionSha256, reviewHash, reviewedHost, status:'running',
        actions:reviewed.actions.map(id => ({id, state:'pending', plan:null, result:null, code:null}))
      };
    }
    checkActivationPermit(spec, tx);
    journal.reviewedHost ??= reviewedHost;
    if (stale) (journal.recoveredLocks ??= []).push({pid:stale.pid, createdAt:stale.createdAt});
    const save = () => atomicJson(file, journal);
    const first = stoppedAction(journal);
    if (first?.state === 'applying') {
      const meta = rollbackActionMeta(first.id);
      if (meta.sets !== null) {
        try {
          await checkDaemon(deps, meta, first.state);
        } catch (error) {
          await interrupt(journal, first, error, save, stale !== null);
        }
      }
    }
    journal.status = 'running';
    await save();
    for (const [index, row] of journal.actions.entries()) {
      if (row.state === 'done') continue;
      if (!hostMatches(reviewedHost, await reviewedHostIdentity(spec, deps))) fail('REVIEWED_HOST_CHANGED');
      const guard = () => checkHostAndVersionGate(spec, tx, deps);
      guard();
      const readPlan = () => readRecord(file).actions[index].plan;
      const previousState = row.state;
      let rejected;
      try {
        rejected = await runAction(row, {spec, deps, tx, stepFactory, actionFactory}, readPlan, save, guard);
      } catch (error) {
        await interrupt(journal, row, error, save);
      }
      if (rejected) {
        const {error} = rejected;
        row.state = previousState;
        if (previousState === 'pending') row.plan = null;
        row.code = projectError(error) ? error.code : null;
        journal.status = 'interrupted';
        await save();
        throw error;
      }
    }
    journal.status = 'rolled-back';
    await save();
    return journal;
  } finally {
    fs.unlinkSync(lock);
  }
}
