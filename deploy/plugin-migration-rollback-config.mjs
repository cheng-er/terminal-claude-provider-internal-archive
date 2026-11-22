import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {encode, inverse} from './engine.mjs';
import {fail, sha} from './platform.mjs';
import {activationPermitFile, maintenanceInProgress} from './plugin-migration-activation-contract.mjs';
import {casWrite, loadObject, maintenanceMarkerFile, readOrdinary, requireDaemon, storeObject} from './plugin-migration-data.mjs';
import {ROLLBACK_ACTIONS, forwardRow} from './plugin-migration-rollback-contract.mjs';
import {migrationReviewHash} from './plugin-migration.mjs';

const configInvalid = 'ROLLBACK_CONFIG_INVALID';
const configDrift = 'ROLLBACK_CONFIG_DRIFT';
const permitDrift = 'ACTIVATION_PERMIT_DRIFT';
const stopDrift = 'STOP_REQUEST_DRIFT';
const markerDrift = 'ROLLBACK_MARKER_DRIFT';
const provider = 'terminal-claude';
const knownCodes = new Set([
  configInvalid, configDrift, permitDrift, stopDrift, markerDrift,
  'OWNED_VALUE_EDITED', 'MAINTENANCE_STILL_IN_PROGRESS', 'BACKUP_CORRUPT',
  'BOM_FORBIDDEN', 'NON_REGULAR_FILE', 'LINK_FORBIDDEN', 'MIGRATION_JOURNAL_INCOMPLETE'
]);
const daemonPauses = new Set(['MIGRATION_DAEMON_RUNNING', 'MIGRATION_DAEMON_NOT_RUNNING']);

const digest = bytes => bytes === null ? null : sha(bytes);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function parseConfig(bytes) {
  let value;
  try {
    value = JSON.parse(bytes);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    fail(configInvalid);
  }
  if (!isObject(value)) fail(configInvalid);
  return value;
}

export function mergeOwnedConfig({beforeBytes, afterJson, currentBytes}) {
  const beforeJson = parseConfig(beforeBytes);
  const currentJson = parseConfig(currentBytes);
  const merged = inverse(beforeJson, afterJson, currentJson);
  let mode = 'merge';
  let targetBytes;
  if (equal(merged, currentJson)) {
    mode = 'already';
    targetBytes = currentBytes;
  } else if (equal(merged, beforeJson)) {
    mode = 'exact';
    targetBytes = beforeBytes;
  } else {
    targetBytes = encode(merged);
  }
  if (!equal(parseConfig(targetBytes), merged)) fail(configInvalid);
  return {mode, targetBytes};
}

function planRestore(currentSha256, writtenSha256, targetSha256, code) {
  if (currentSha256 === targetSha256) return {mode: 'already', currentSha256, targetSha256};
  if (currentSha256 !== writtenSha256) fail(code);
  return {mode: 'restore', currentSha256, targetSha256};
}

export function planActivationPermitRestore(spec, plan) {
  const permitTarget = plan.restore.permit.existed ? plan.restore.permit.sha256 : null;
  const entry = planRestore(
    digest(readOrdinary(activationPermitFile(spec))),
    plan.summary.permit.afterSha256,
    permitTarget,
    permitDrift
  );
  if (entry.mode === 'restore' && permitTarget !== null) loadObject(spec, permitTarget);
  return entry;
}

function inspectChange(file, entry, code) {
  const current = readOrdinary(file);
  const currentSha256 = digest(current);
  if (currentSha256 === entry.targetSha256) return {current, needed: false};
  if (currentSha256 !== entry.currentSha256) fail(code);
  return {current, needed: true};
}

function prepareChange(file, entry, code, bytesForTarget) {
  const {current, needed} = inspectChange(file, entry, code);
  const target = needed ? bytesForTarget(entry.targetSha256, current) : current;
  if (digest(target) !== entry.targetSha256) fail(code);
  return {file, entry, code, target};
}

function writeChanges(spec, changes) {
  const checked = changes.map(change => ({...change, ...inspectChange(change.file, change.entry, change.code)}));
  for (const {file, entry, code, target, current, needed} of checked) {
    if (!needed) continue;
    if (current !== null) storeObject(spec, current);
    casWrite(file, target, {before: entry.currentSha256, after: entry.targetSha256, code});
  }
}

function verifyChange(file, entry, code) {
  if (digest(readOrdinary(file)) !== entry.targetSha256) fail(code);
}

function configChange(spec, definition) {
  function targetFor(current) {
    if (current === null) fail(configInvalid);
    const {beforeSha256, afterOf, check} = definition();
    if (sha(current) === beforeSha256) return {mode: 'already', targetBytes: current};
    const beforeBytes = loadObject(spec, beforeSha256);
    const afterJson = afterOf(structuredClone(parseConfig(beforeBytes)));
    if (!check(afterJson)) fail(configInvalid);
    return mergeOwnedConfig({beforeBytes, afterJson, currentBytes: current});
  }
  return {
    plan() {
      const current = readOrdinary(spec.config);
      const {mode, targetBytes} = targetFor(current);
      return {mode, currentSha256: sha(current), targetSha256: sha(targetBytes)};
    },
    prepare(entry) {
      return prepareChange(spec.config, entry, configDrift, (_, current) => targetFor(current).targetBytes);
    },
    verify(entry) {
      verifyChange(spec.config, entry, configDrift);
    }
  };
}

function clearProvider(spec, readPlan) {
  const config = configChange(spec, () => {
    const {summary, restore} = readPlan();
    return {
      beforeSha256: restore.configBeforeSha256,
      afterOf(next) {
        const providers = next.agents?.providers;
        if (!isObject(providers) || !Object.hasOwn(providers, provider)) fail(configInvalid);
        delete providers[provider];
        return next;
      },
      check: after => migrationReviewHash(after.agents.providers) === summary.remaining
    };
  });
  return {
    plan: () => ({config: config.plan()}),
    apply: summary => writeChanges(spec, [config.prepare(summary.config)]),
    verify: summary => config.verify(summary.config)
  };
}

function undoCommit(spec, readPlan) {
  const permitPath = activationPermitFile(spec);
  const stopPath = path.join(spec.registry, 'stop-request.json');
  const restoreObject = target => target === null ? null : loadObject(spec, target);
  const config = configChange(spec, () => {
    const {summary, restore} = readPlan();
    return {
      beforeSha256: restore.configBeforeSha256,
      afterOf(next) {
        next.agents ??= {};
        if (!isObject(next.agents)) fail(configInvalid);
        next.agents.providers ??= {};
        if (!isObject(next.agents.providers)) fail(configInvalid);
        next.agents.providers[provider] = summary.provider;
        return next;
      },
      check: after => sha(encode(after)) === summary.config.afterSha256
    };
  });

  function planObjectRestore(current, written, target, code) {
    const entry = planRestore(current, written, target, code);
    if (entry.mode === 'restore') restoreObject(target);
    return entry;
  }

  return {
    plan() {
      const plan = readPlan();
      const {summary, restore} = plan;
      const permit = planActivationPermitRestore(spec, plan);
      const stopCurrent = digest(readOrdinary(stopPath));
      const stopRequest = summary.stopRequest.action === 'delete'
        ? planObjectRestore(stopCurrent, null, restore.stopRequest.sha256, stopDrift)
        : {mode: 'untouched', currentSha256: stopCurrent, targetSha256: restore.stopRequest.sha256};
      return {permit, stopRequest, config: config.plan()};
    },
    apply(summary) {
      const permit = prepareChange(permitPath, summary.permit, permitDrift, restoreObject);
      const changes = [permit];
      if (summary.stopRequest.mode !== 'untouched') {
        changes.push(prepareChange(stopPath, summary.stopRequest, stopDrift, restoreObject));
      }
      changes.push(config.prepare(summary.config));
      writeChanges(spec, changes);
    },
    verify(summary) {
      verifyChange(permitPath, summary.permit, permitDrift);
      if (summary.stopRequest.mode !== 'untouched') verifyChange(stopPath, summary.stopRequest, stopDrift);
      config.verify(summary.config);
    }
  };
}

function clearMaintenance(spec, readPlan) {
  const markerPath = maintenanceMarkerFile(spec);
  function markerTarget() {
    const {restore: {marker}} = readPlan();
    return marker.existed ? Buffer.from(marker.base64, 'base64') : null;
  }
  function planMarker() {
    const current = digest(readOrdinary(markerPath));
    const target = digest(markerTarget());
    const {summary: {markerSha256}} = readPlan();
    return planRestore(current, markerSha256, target, markerDrift);
  }
  return {
    plan: () => ({marker: planMarker()}),
    apply: summary => writeChanges(spec, [prepareChange(markerPath, summary.marker, markerDrift, markerTarget)]),
    verify(summary) {
      verifyChange(markerPath, summary.marker, markerDrift);
      if (maintenanceInProgress(spec)) fail('MAINTENANCE_STILL_IN_PROGRESS');
    }
  };
}

const actions = {
  'undo-commit-activation': undoCommit,
  'undo-clear-provider-override': clearProvider,
  'clear-maintenance': clearMaintenance
};

export function configRollbackActionFactory(id, {spec, deps, tx}) {
  if (typeof id !== 'string' || !Object.hasOwn(ROLLBACK_ACTIONS, id) || ROLLBACK_ACTIONS[id].owner !== 'config') return null;
  const {step, needs} = ROLLBACK_ACTIONS[id];
  const action = actions[id](spec, () => forwardRow(tx, step).plan);
  const checked = run => async (...args) => {
    try {
      if (needs !== null) await requireDaemon(deps, needs);
      return run(...args);
    } catch (error) {
      if (error?.message === 'MIGRATION_DAEMON_STATE' && daemonPauses.has(error.pause)) throw error;
      if (knownCodes.has(error?.code) && typeof error.errno !== 'number' && typeof error.syscall !== 'string') {
        return {ok: false, code: error.code};
      }
      return {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail: typeof error?.code === 'string' ? error.code : null};
    }
  };
  return {
    id,
    plan: checked(() => {
      const summary = action.plan();
      return {ok: true, summary, digest: migrationReviewHash(summary)};
    }),
    apply: checked(({summary}) => {
      action.apply(summary);
      return {ok: true};
    }),
    verify: checked(({summary}) => {
      action.verify(summary);
      return {ok: true, code: null};
    })
  };
}
