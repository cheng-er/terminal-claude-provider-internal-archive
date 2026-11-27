import path from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {cliCheck, encode, tree, withRegistryLock} from './engine.mjs';
import {fail, sha} from './platform.mjs';
import {PLUGIN_ID} from './paseo-plugin-cli.mjs';
import {migrationReviewHash} from './plugin-migration.mjs';
import {createTrustedLocatorStep} from './plugin-migration-steps.mjs';
import {
  casWrite, loadObject, maintenanceMarkerFile, MAINTENANCE_MARKER_KIND,
  readOrdinary, requireDaemon, reviewedInputs, storeObject,
} from './plugin-migration-data.mjs';
import {readSettingsExport} from './plugin-migration-settings-steps.mjs';
import {
  ACTIVATION_PERMIT_KIND, LOCATOR_RELATIVE, PROJECTIONS_RECORD_KIND, RETIRED_RUNTIME_KEYS,
  activationPermitFile, pluginInstallPath, pluginProvider, projectionsRecordFile,
} from './plugin-migration-activation-contract.mjs';

export const ACTIVATION_STEP_NAMES = Object.freeze(['publish-projections', 'commit-activation']);

const HEX64 = /^[0-9a-f]{64}$/;
const DAEMON_PAUSES = new Set(['MIGRATION_DAEMON_RUNNING', 'MIGRATION_DAEMON_NOT_RUNNING']);
const KNOWN_CODES = new Set([
  'MIGRATION_REVIEWED_INPUTS_MISSING',
  'MIGRATION_JOURNAL_INCOMPLETE',
  'BACKUP_CORRUPT',
  'LINK_FORBIDDEN',
  'BOM_FORBIDDEN',
  'NON_REGULAR_FILE',
  'INSTALL_TREE_MISMATCH',
  'PLUGIN_INSTALL_PATH_INVALID',
  'PROCESS_IDENTITY_INCOMPLETE',
  'PLUGIN_STATE_UNEXPECTED',
  'MIGRATION_REVISION_MISMATCH',
  'PLUGIN_INSTALL_PATH_CHANGED',
  'RUNTIME_PROJECTION_INVALID',
  'RUNTIME_PROJECTION_DRIFT',
  'RUNTIME_SETTINGS_CONFLICT',
  'REVIEWED_CLI_CHANGED',
  'PLUGIN_ENABLE_FAILED',
  'PROJECTIONS_RECORD_DRIFT',
  'SETTINGS_EXPORT_CORRUPT',
  'TRUSTED_ROOTS_PATH',
  'TRUSTED_ROOTS_LINK',
  'TRUSTED_ROOTS_OS_PATH',
  'TRUSTED_LOCATOR_DRIFT',
  'TRUSTED_LOCATOR_MISMATCH',
  'TRUSTED_LOCATOR_ROLLBACK_MISMATCH',
  'TRUSTED_LOCATOR_INVALID_PLAN',
  'TRUSTED_LOCATOR_INVALID_JOURNAL',
  'TRUSTED_LOCATOR_INVALID_RUNTIME',
  'TRUSTED_LOCATOR_IO_ERROR',
  'PASEO_CLI_FAILED',
  'PASEO_CLI_TIMEOUT',
  'PASEO_CLI_BAD_JSON',
  'PASEO_CLI_INVALID_INPUT',
  'ACTIVATION_PROJECTION_DRIFT',
  'PROVIDER_ACTIVATION_DRIFT',
  'PLUGINS_NOT_ENABLED',
  'ACTIVATION_MARKER_MISSING',
  'ACTIVATION_PERMIT_DRIFT',
  'ACTIVATION_PERMIT_MISSING',
  'STOP_REQUEST_DRIFT',
  'ROLLBACK_DAEMON_RUNNING',
]);

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isDigest = value => typeof value === 'string' && HEX64.test(value);
const isAbsolutePath = value => typeof value === 'string' && path.isAbsolute(value) && !value.includes('\0');
const digest = bytes => bytes === null ? null : sha(bytes);
const success = () => ({ok: true, code: null});
const runtimePathFor = spec => path.join(spec.registry, 'terminal-chat-runtime.json');
const txPathFor = spec => path.join(spec.evidence, 'migration-transaction.json');

function parseJsonObject(bytes, code) {
  if (bytes === null) fail(code);
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch (error) {
    if (error instanceof SyntaxError) fail(code);
    throw error;
  }
  if (!isObject(parsed)) fail(code);
  return parsed;
}

function verifyInstallTree(spec, installPath) {
  const snapshot = tree(installPath);
  delete snapshot[LOCATOR_RELATIVE];
  const treeSha256 = migrationReviewHash(snapshot);
  if (treeSha256 !== reviewedInputs(spec).source) fail('INSTALL_TREE_MISMATCH');
  return treeSha256;
}

function computeRuntimeProjection(spec, runtimeBytes, reviewedHostOptions) {
  const runtime = parseJsonObject(runtimeBytes, 'RUNTIME_PROJECTION_INVALID');
  const paseoCli = cliCheck(spec, reviewedHostOptions);
  if (migrationReviewHash(paseoCli) !== reviewedInputs(spec).cli) fail('REVIEWED_CLI_CHANGED');
  const {values} = readSettingsExport(spec);
  for (const key of ['hookPort', 'hiddenTerminal']) {
    if (values[key] !== null && runtime[key] !== values[key]) fail('RUNTIME_SETTINGS_CONFLICT');
  }
  const next = {
    ...runtime,
    registry: spec.registry,
    claudePath: spec.claudePath,
    claudeMinVersion: spec.claudeMinVersion,
    paseoInstallRoot: spec.paseoInstallRoot,
    paseoCli,
    nativeMcpPrivateRoot: spec.privateRoot,
  };
  const removedKeys = [];
  for (const key of RETIRED_RUNTIME_KEYS) {
    if (Object.hasOwn(next, key)) {
      delete next[key];
      removedKeys.push(key);
    }
  }
  return {targetBytes: encode(next), removedKeys};
}

function readTransactionPlan(spec, stepName) {
  const tx = parseJsonObject(readOrdinary(txPathFor(spec)), 'MIGRATION_JOURNAL_INCOMPLETE');
  if (!Array.isArray(tx.steps)) fail('MIGRATION_JOURNAL_INCOMPLETE');
  const row = tx.steps.find(item => item?.name === stepName);
  if (!row || !isObject(row.plan) || !isObject(row.plan.summary)) fail('MIGRATION_JOURNAL_INCOMPLETE');
  return row.plan;
}

function buildConfigBytes(configBytes, provider) {
  const config = parseJsonObject(configBytes, 'PROVIDER_ACTIVATION_DRIFT');
  if (config.agents !== undefined && !isObject(config.agents)) fail('PROVIDER_ACTIVATION_DRIFT');
  const existingProviders = config.agents?.providers;
  if (existingProviders !== undefined && !isObject(existingProviders)) fail('PROVIDER_ACTIVATION_DRIFT');
  const next = structuredClone(config);
  next.agents ??= {};
  next.agents.providers ??= {};
  next.agents.providers['terminal-claude'] = provider;
  const serialized = JSON.stringify(next, null, 2) + '\n';
  if (!equal(JSON.parse(serialized), next)) fail('PROVIDER_ACTIVATION_DRIFT');
  return Buffer.from(serialized, 'utf8');
}

export function readProjectionsRecord(spec) {
  const bytes = readOrdinary(projectionsRecordFile(spec));
  const record = parseJsonObject(bytes, 'ACTIVATION_PROJECTION_DRIFT');
  if (record.version !== 1 ||
      record.kind !== PROJECTIONS_RECORD_KIND ||
      record.operation !== spec.operation ||
      record.commit !== spec.commit ||
      !isDigest(record.reviewHash) ||
      !isAbsolutePath(record.installPath) ||
      !isObject(record.files)) {
    fail('ACTIVATION_PROJECTION_DRIFT');
  }
  for (const key of ['runtime', 'protectedRoots', 'locator']) {
    const entry = record.files[key];
    if (!isObject(entry) || !isAbsolutePath(entry.path) || !isDigest(entry.sha256)) {
      fail('ACTIVATION_PROJECTION_DRIFT');
    }
  }
  return {record, sha256: sha(bytes)};
}

function publishStep(spec, deps) {
  const runtimePath = runtimePathFor(spec);
  const recordPath = projectionsRecordFile(spec);
  const makeLocator = installPath => createTrustedLocatorStep({
    pluginRoot: installPath,
    runtimeFile: runtimePath,
    stateRoot: spec.stateRoot,
  });

  async function readPluginRow() {
    const list = await deps.pluginCli.list();
    const matches = Array.isArray(list) ? list.filter(row => row?.id === PLUGIN_ID) : [];
    if (matches.length !== 1) fail('PLUGIN_STATE_UNEXPECTED');
    return {row: matches[0], rev: deps.pluginRevision(list)};
  }

  return {
    async plan() {
      await requireDaemon(deps, 'running');
      const {row, rev} = await readPluginRow();
      if (rev.kind !== 'git' || rev.currentRevision !== spec.commit) fail('MIGRATION_REVISION_MISMATCH');
      const installPath = pluginInstallPath(spec, row);
      const treeSha256 = verifyInstallTree(spec, installPath);
      const beforeRuntimeBytes = readOrdinary(runtimePath);
      const {targetBytes, removedKeys} = computeRuntimeProjection(spec, beforeRuntimeBytes, deps.reviewedHostOptions ?? {});
      const beforeSha256 = sha(beforeRuntimeBytes);
      const afterSha256 = sha(targetBytes);
      const locatorPlan = await makeLocator(installPath).plan();
      if (!locatorPlan.ok) return locatorPlan;
      const reviewHash = migrationReviewHash(reviewedInputs(spec));
      const record = {
        version: 1,
        kind: PROJECTIONS_RECORD_KIND,
        operation: spec.operation,
        reviewHash,
        commit: spec.commit,
        installPath,
        files: {
          runtime: {path: runtimePath, sha256: afterSha256},
          protectedRoots: {
            path: locatorPlan.summary.files.protectedRoots.path,
            sha256: locatorPlan.summary.files.protectedRoots.afterSha256,
          },
          locator: {
            path: locatorPlan.summary.files.location.path,
            sha256: locatorPlan.summary.files.location.afterSha256,
          },
        },
      };
      const recordSha256 = sha(encode(record));
      const beforeRecordBytes = readOrdinary(recordPath);
      const summary = {
        installPath,
        revision: rev.currentRevision,
        treeSha256,
        runtime: {file: runtimePath, beforeSha256, afterSha256, removedKeys},
        record,
        recordSha256,
        locatorDigest: locatorPlan.digest,
      };
      const restore = {
        runtime: {beforeSha256},
        record: {existed: beforeRecordBytes !== null, sha256: digest(beforeRecordBytes)},
        locator: locatorPlan,
      };
      return {ok: true, summary, digest: migrationReviewHash(summary), restore};
    },

    async apply({summary, restore}) {
      await requireDaemon(deps, 'running');
      if (digest(readOrdinary(recordPath)) === summary.recordSha256) {
        return {ok: true, journal: {recordSha256: summary.recordSha256}};
      }
      const {row} = await readPluginRow();
      const installPath = pluginInstallPath(spec, row);
      if (installPath !== summary.installPath) fail('PLUGIN_INSTALL_PATH_CHANGED');
      verifyInstallTree(spec, installPath);

      const locatorFailure = await withRegistryLock(spec, async owner => {
        const currentRuntimeBytes = readOrdinary(runtimePath);
        const currentRuntimeSha = digest(currentRuntimeBytes);
        if (currentRuntimeSha === summary.runtime.afterSha256) {
          if (summary.runtime.beforeSha256 === summary.runtime.afterSha256) {
            if (!(await owner())) fail('RUNTIME_PROJECTION_DRIFT');
            storeObject(spec, currentRuntimeBytes);
          }
        } else if (currentRuntimeSha === summary.runtime.beforeSha256) {
          const {targetBytes} = computeRuntimeProjection(spec, currentRuntimeBytes, deps.reviewedHostOptions ?? {});
          if (sha(targetBytes) !== summary.runtime.afterSha256) fail('RUNTIME_PROJECTION_DRIFT');
          if (!(await owner())) fail('RUNTIME_PROJECTION_DRIFT');
          storeObject(spec, currentRuntimeBytes);
          if (!(await owner())) fail('RUNTIME_PROJECTION_DRIFT');
          casWrite(runtimePath, targetBytes, {
            before: summary.runtime.beforeSha256,
            after: summary.runtime.afterSha256,
            code: 'RUNTIME_PROJECTION_DRIFT',
          });
        } else {
          fail('RUNTIME_PROJECTION_DRIFT');
        }

        const locator = makeLocator(summary.installPath);
        const already = await locator.verify(restore.locator);
        if (!already.ok) {
          if (!(await owner())) fail('RUNTIME_PROJECTION_DRIFT');
          const locRes = await locator.apply(restore.locator);
          if (!locRes.ok) return locRes;
        }
        return null;
      });
      if (locatorFailure) return locatorFailure;

      await deps.pluginCli.disable();
      await deps.pluginCli.enable();

      const afterList = await readPluginRow();
      if (afterList.row.enabled !== true || afterList.row.status !== 'running') fail('PLUGIN_ENABLE_FAILED');

      const recordBytes = encode(summary.record);
      if (sha(recordBytes) !== summary.recordSha256) fail('PROJECTIONS_RECORD_DRIFT');
      const beforeRecBytes = readOrdinary(recordPath);
      const beforeRecSha = digest(beforeRecBytes);
      if (beforeRecSha !== summary.recordSha256 && beforeRecSha !== restore.record.sha256) {
        fail('PROJECTIONS_RECORD_DRIFT');
      }
      if (beforeRecBytes !== null && restore.record.existed && beforeRecSha === restore.record.sha256) {
        storeObject(spec, beforeRecBytes);
      }
      casWrite(recordPath, recordBytes, {
        before: restore.record.sha256,
        after: summary.recordSha256,
        code: 'PROJECTIONS_RECORD_DRIFT',
      });
      return {ok: true, journal: {recordSha256: summary.recordSha256}};
    },

    async verify({summary, restore}) {
      await requireDaemon(deps, 'running');
      if (digest(readOrdinary(runtimePath)) !== summary.runtime.afterSha256) fail('RUNTIME_PROJECTION_DRIFT');
      const locRes = await makeLocator(summary.installPath).verify(restore.locator);
      if (!locRes.ok) return locRes;
      if (digest(readOrdinary(recordPath)) !== summary.recordSha256) fail('PROJECTIONS_RECORD_DRIFT');
      const {row, rev} = await readPluginRow();
      if (pluginInstallPath(spec, row) !== summary.installPath) fail('PLUGIN_INSTALL_PATH_CHANGED');
      if (row.enabled !== true || row.status !== 'running') fail('PLUGIN_ENABLE_FAILED');
      if (rev.kind !== 'git' || rev.currentRevision !== spec.commit) fail('MIGRATION_REVISION_MISMATCH');
      verifyInstallTree(spec, summary.installPath);
      loadObject(spec, summary.runtime.beforeSha256);
      return success();
    },

    async final({summary, restore}) {
      await requireDaemon(deps, 'running');
      if (digest(readOrdinary(recordPath)) !== summary.recordSha256) fail('PROJECTIONS_RECORD_DRIFT');
      if (digest(readOrdinary(runtimePath)) !== summary.runtime.afterSha256) fail('RUNTIME_PROJECTION_DRIFT');
      const locRes = await makeLocator(summary.installPath).verify(restore.locator);
      if (!locRes.ok) return locRes;
      const {row} = await readPluginRow();
      if (pluginInstallPath(spec, row) !== summary.installPath) fail('PLUGIN_INSTALL_PATH_CHANGED');
      if (row.enabled !== true) fail('PLUGIN_ENABLE_FAILED');
      return success();
    },

    async rollback(journal, {summary, restore}) {
      const currentRecSha = digest(readOrdinary(recordPath));
      const beforeRecSha = restore.record.existed ? restore.record.sha256 : null;
      let recordRestoreBytes = null;
      if (currentRecSha === summary.recordSha256) {
        if (currentRecSha !== beforeRecSha && restore.record.existed) {
          recordRestoreBytes = loadObject(spec, restore.record.sha256);
        }
      } else if (currentRecSha !== beforeRecSha) {
        fail('PROJECTIONS_RECORD_DRIFT');
      }

      const loc = restore.locator;
      if (!isObject(loc?.summary?.files) || !isObject(loc?.restore?.files)) {
        return {ok: false, code: 'TRUSTED_LOCATOR_INVALID_JOURNAL'};
      }
      const stFiles = {};
      for (const key of ['protectedRoots', 'location']) {
        const sEntry = loc.summary.files[key];
        const rEntry = loc.restore.files[key];
        if (!isObject(sEntry) || !isObject(rEntry) || !isAbsolutePath(sEntry.path)) {
          return {ok: false, code: 'TRUSTED_LOCATOR_INVALID_JOURNAL'};
        }
        const curLocBytes = readOrdinary(sEntry.path);
        const curLocSha = digest(curLocBytes);
        const isWritten = curLocBytes !== null && curLocSha === sEntry.afterSha256;
        const isOriginal = (curLocBytes !== null) === rEntry.existed && curLocSha === sEntry.beforeSha256;
        if (!isWritten && !isOriginal) fail('TRUSTED_LOCATOR_DRIFT');
        stFiles[key] = {
          existed: rEntry.existed,
          beforeBase64: rEntry.beforeBase64,
          beforeSha256: sEntry.beforeSha256,
          afterSha256: sEntry.afterSha256,
        };
      }

      const currentRtSha = digest(readOrdinary(runtimePath));
      const beforeRtSha = restore.runtime.beforeSha256;
      let runtimeRestoreBytes = null;
      if (currentRtSha === summary.runtime.afterSha256) {
        if (currentRtSha !== beforeRtSha) {
          runtimeRestoreBytes = loadObject(spec, beforeRtSha);
        }
      } else if (currentRtSha !== beforeRtSha) {
        fail('RUNTIME_PROJECTION_DRIFT');
      }

      if (currentRecSha === summary.recordSha256 && currentRecSha !== beforeRecSha) {
        casWrite(recordPath, restore.record.existed ? recordRestoreBytes : null, {
          before: summary.recordSha256,
          after: beforeRecSha,
          code: 'PROJECTIONS_RECORD_DRIFT',
        });
      }

      const locRollback = await makeLocator(summary.installPath).rollback({
        step: 'write-trusted-locator',
        files: stFiles,
      });
      if (!locRollback.ok) return locRollback;

      if (currentRtSha === summary.runtime.afterSha256 && currentRtSha !== beforeRtSha) {
        casWrite(runtimePath, runtimeRestoreBytes, {
          before: summary.runtime.afterSha256,
          after: beforeRtSha,
          code: 'RUNTIME_PROJECTION_DRIFT',
        });
      }

      return success();
    },
  };
}

function commitStep(spec, deps) {
  const runtimePath = runtimePathFor(spec);
  const stopPath = path.join(spec.registry, 'stop-request.json');
  const permitPath = activationPermitFile(spec);
  const markerPath = maintenanceMarkerFile(spec);

  return {
    async plan() {
      await requireDaemon(deps, 'stopped');
      const publishPlan = readTransactionPlan(spec, 'publish-projections');
      const snapshotPlan = readTransactionPlan(spec, 'snapshot-and-mark-maintenance');
      const writersPlan = readTransactionPlan(spec, 'verify-writers-exited');
      const expectedRecordSha = publishPlan.summary.recordSha256;
      const expectedMarkerSha = snapshotPlan.summary.markerSha256;
      const writersRequestSha = writersPlan.summary.requestSha256;
      if (!isDigest(expectedRecordSha) ||
          !isDigest(expectedMarkerSha) ||
          !Object.hasOwn(writersPlan.summary, 'requestSha256') ||
          (writersRequestSha !== null && !isDigest(writersRequestSha))) {
        fail('MIGRATION_JOURNAL_INCOMPLETE');
      }

      const reviewed = reviewedInputs(spec);
      const reviewHash = migrationReviewHash(reviewed);
      let expectedProvidersHash;
      if (spec.operation === 'migrate-plugin') {
        const clearPlan = readTransactionPlan(spec, 'clear-provider-override');
        expectedProvidersHash = clearPlan.summary.remaining;
        if (!isDigest(expectedProvidersHash)) fail('MIGRATION_JOURNAL_INCOMPLETE');
      } else {
        expectedProvidersHash = reviewed.providers;
      }

      const {record, sha256: recordSha256} = readProjectionsRecord(spec);
      if (recordSha256 !== expectedRecordSha || record.reviewHash !== reviewHash) {
        fail('ACTIVATION_PROJECTION_DRIFT');
      }
      if (path.resolve(record.files.runtime.path).toLowerCase() !== path.resolve(runtimePath).toLowerCase()) {
        fail('ACTIVATION_PROJECTION_DRIFT');
      }

      let runtimeBytes = null;
      for (const key of ['runtime', 'protectedRoots', 'locator']) {
        const entry = record.files[key];
        const fileBytes = readOrdinary(entry.path);
        if (digest(fileBytes) !== entry.sha256) fail('ACTIVATION_PROJECTION_DRIFT');
        if (key === 'runtime') runtimeBytes = fileBytes;
      }
      verifyInstallTree(spec, record.installPath);

      const configBeforeBytes = readOrdinary(spec.config);
      const config = parseJsonObject(configBeforeBytes, 'PROVIDER_ACTIVATION_DRIFT');
      if (config.agents !== undefined && !isObject(config.agents)) fail('PROVIDER_ACTIVATION_DRIFT');
      const providers = config.agents?.providers === undefined ? {} : config.agents.providers;
      if (!isObject(providers)) fail('PROVIDER_ACTIVATION_DRIFT');
      if (config.pluginsEnabled !== true) fail('PLUGINS_NOT_ENABLED');
      if (migrationReviewHash(providers) !== expectedProvidersHash) fail('PROVIDER_ACTIVATION_DRIFT');

      const runtimeObj = parseJsonObject(runtimeBytes, 'ACTIVATION_PROJECTION_DRIFT');
      const provider = pluginProvider(spec, runtimeObj, record.installPath);
      const configAfterBytes = buildConfigBytes(configBeforeBytes, provider);
      const configBeforeSha256 = sha(configBeforeBytes);
      const configAfterSha256 = sha(configAfterBytes);
      const providerSha256 = migrationReviewHash(provider);

      const markerBytes = readOrdinary(markerPath);
      const markerObj = parseJsonObject(markerBytes, 'ACTIVATION_MARKER_MISSING');
      const markerSha256 = sha(markerBytes);
      if (markerObj.kind !== MAINTENANCE_MARKER_KIND ||
          markerObj.operation !== spec.operation ||
          markerObj.evidence !== spec.evidence ||
          markerSha256 !== expectedMarkerSha) {
        fail('ACTIVATION_MARKER_MISSING');
      }

      const stopBeforeBytes = readOrdinary(stopPath);
      const stopBeforeSha = digest(stopBeforeBytes);
      let stopAction;
      if (stopBeforeBytes === null) stopAction = 'none';
      else if (writersRequestSha !== null && stopBeforeSha === writersRequestSha) stopAction = 'delete';
      else stopAction = 'foreign-kept';

      const permitBeforeBytes = readOrdinary(permitPath);
      const permitBeforeSha = digest(permitBeforeBytes);
      const permitValue = {
        v: 1,
        kind: ACTIVATION_PERMIT_KIND,
        home: spec.home,
        operation: spec.operation,
        evidence: spec.evidence,
        registry: spec.registry,
        reviewHash,
        commit: spec.commit,
        installPath: record.installPath,
        markerSha256,
        projectionsSha256: recordSha256,
        providerSha256,
        committedAt: deps.now(),
      };
      const permitAfterSha = sha(encode(permitValue));

      const summary = {
        installPath: record.installPath,
        config: {beforeSha256: configBeforeSha256, afterSha256: configAfterSha256},
        provider,
        providerSha256,
        markerSha256,
        stopRequest: {beforeSha256: stopBeforeSha, action: stopAction},
        permit: {beforeSha256: permitBeforeSha, afterSha256: permitAfterSha, value: permitValue},
      };
      const restore = {
        configBeforeSha256,
        permit: {existed: permitBeforeBytes !== null, sha256: permitBeforeSha},
        stopRequest: {existed: stopBeforeBytes !== null, sha256: stopBeforeSha},
      };
      return {ok: true, summary, digest: migrationReviewHash(summary), restore};
    },

    async apply({summary, restore}) {
      await requireDaemon(deps, 'stopped');
      const permitCurrentBytes = readOrdinary(permitPath);
      const permitCurrentSha = digest(permitCurrentBytes);
      if (permitCurrentSha === summary.permit.afterSha256) {
        if (digest(readOrdinary(spec.config)) !== summary.config.afterSha256) fail('PROVIDER_ACTIVATION_DRIFT');
        if (summary.stopRequest.action === 'delete' && readOrdinary(stopPath) !== null) fail('STOP_REQUEST_DRIFT');
        return {ok: true, journal: {permitSha256: summary.permit.afterSha256}};
      }

      const configCurrentBytes = readOrdinary(spec.config);
      const configCurrentSha = digest(configCurrentBytes);
      let configTargetBytes = null;
      if (configCurrentSha === summary.config.afterSha256) {
        configTargetBytes = null;
      } else if (configCurrentSha === summary.config.beforeSha256) {
        configTargetBytes = buildConfigBytes(configCurrentBytes, summary.provider);
        if (sha(configTargetBytes) !== summary.config.afterSha256) fail('PROVIDER_ACTIVATION_DRIFT');
      } else {
        fail('PROVIDER_ACTIVATION_DRIFT');
      }

      let stopCurrentBytes = null;
      if (summary.stopRequest.action === 'delete') {
        stopCurrentBytes = readOrdinary(stopPath);
        const stopCurrentSha = digest(stopCurrentBytes);
        if (stopCurrentBytes !== null && stopCurrentSha !== summary.stopRequest.beforeSha256) {
          fail('STOP_REQUEST_DRIFT');
        }
      }

      const permitTargetBytes = encode(summary.permit.value);
      if (sha(permitTargetBytes) !== summary.permit.afterSha256) fail('ACTIVATION_PERMIT_DRIFT');
      if (permitCurrentSha !== restore.permit.sha256) fail('ACTIVATION_PERMIT_DRIFT');

      if (configTargetBytes !== null) {
        storeObject(spec, configCurrentBytes);
        casWrite(spec.config, configTargetBytes, {
          before: summary.config.beforeSha256,
          after: summary.config.afterSha256,
          code: 'PROVIDER_ACTIVATION_DRIFT',
        });
      } else if (summary.config.beforeSha256 === summary.config.afterSha256) {
        storeObject(spec, configCurrentBytes);
      }

      if (summary.stopRequest.action === 'delete' && stopCurrentBytes !== null) {
        storeObject(spec, stopCurrentBytes);
        casWrite(stopPath, null, {
          before: summary.stopRequest.beforeSha256,
          after: null,
          code: 'STOP_REQUEST_DRIFT',
        });
      }

      if (permitCurrentBytes !== null) storeObject(spec, permitCurrentBytes);
      casWrite(permitPath, permitTargetBytes, {
        before: restore.permit.sha256,
        after: summary.permit.afterSha256,
        code: 'ACTIVATION_PERMIT_DRIFT',
      });
      return {ok: true, journal: {permitSha256: summary.permit.afterSha256}};
    },

    async verify({summary, restore}) {
      await requireDaemon(deps, 'stopped');
      const configBytes = readOrdinary(spec.config);
      if (digest(configBytes) !== summary.config.afterSha256) fail('PROVIDER_ACTIVATION_DRIFT');
      const config = parseJsonObject(configBytes, 'PROVIDER_ACTIVATION_DRIFT');
      if (!equal(config.agents?.providers?.['terminal-claude'], summary.provider)) {
        fail('PROVIDER_ACTIVATION_DRIFT');
      }
      if (summary.stopRequest.action === 'delete' && readOrdinary(stopPath) !== null) {
        fail('STOP_REQUEST_DRIFT');
      }
      if (digest(readOrdinary(permitPath)) !== summary.permit.afterSha256) fail('ACTIVATION_PERMIT_DRIFT');
      if (digest(readOrdinary(markerPath)) !== summary.markerSha256) fail('ACTIVATION_MARKER_MISSING');
      loadObject(spec, restore.configBeforeSha256);
      if (summary.stopRequest.action === 'delete') loadObject(spec, restore.stopRequest.sha256);
      if (restore.permit.existed) loadObject(spec, restore.permit.sha256);
      return success();
    },

    async final({summary}) {
      const permitBytes = readOrdinary(permitPath);
      if (digest(permitBytes) !== summary.permit.afterSha256) fail('ACTIVATION_PERMIT_MISSING');
      const permitObj = parseJsonObject(permitBytes, 'ACTIVATION_PERMIT_MISSING');
      const markerBytes = readOrdinary(markerPath);
      if (markerBytes === null || permitObj.markerSha256 !== sha(markerBytes)) {
        fail('ACTIVATION_PERMIT_MISSING');
      }
      const config = parseJsonObject(readOrdinary(spec.config), 'PROVIDER_ACTIVATION_DRIFT');
      if (!equal(config.agents?.providers?.['terminal-claude'], summary.provider)) {
        fail('PROVIDER_ACTIVATION_DRIFT');
      }
      const {sha256: recSha} = readProjectionsRecord(spec);
      if (recSha !== summary.permit.value.projectionsSha256) fail('ACTIVATION_PROJECTION_DRIFT');
      return success();
    },

    async rollback(journal, {summary, restore}) {
      await requireDaemon(deps, 'stopped');
      const permitCurrentSha = digest(readOrdinary(permitPath));
      const permitBeforeSha = restore.permit.existed ? restore.permit.sha256 : null;
      let permitRestoreBytes = null;
      if (permitCurrentSha === summary.permit.afterSha256) {
        if (permitCurrentSha !== permitBeforeSha && restore.permit.existed) {
          permitRestoreBytes = loadObject(spec, restore.permit.sha256);
        }
      } else if (permitCurrentSha !== permitBeforeSha) {
        fail('ACTIVATION_PERMIT_DRIFT');
      }

      const deleteStop = summary.stopRequest.action === 'delete';
      let stopCurrentSha = null;
      let stopRestoreBytes = null;
      if (deleteStop) {
        stopCurrentSha = digest(readOrdinary(stopPath));
        if (stopCurrentSha === null) {
          stopRestoreBytes = loadObject(spec, restore.stopRequest.sha256);
        } else if (stopCurrentSha !== restore.stopRequest.sha256) {
          fail('STOP_REQUEST_DRIFT');
        }
      }

      const configCurrentSha = digest(readOrdinary(spec.config));
      const configBeforeSha = restore.configBeforeSha256;
      let configRestoreBytes = null;
      if (configCurrentSha === summary.config.afterSha256) {
        if (configCurrentSha !== configBeforeSha) {
          configRestoreBytes = loadObject(spec, configBeforeSha);
        }
      } else if (configCurrentSha !== configBeforeSha) {
        fail('PROVIDER_ACTIVATION_DRIFT');
      }

      if (permitCurrentSha === summary.permit.afterSha256 && permitCurrentSha !== permitBeforeSha) {
        casWrite(permitPath, restore.permit.existed ? permitRestoreBytes : null, {
          before: summary.permit.afterSha256,
          after: permitBeforeSha,
          code: 'ACTIVATION_PERMIT_DRIFT',
        });
      }

      if (deleteStop && stopCurrentSha === null) {
        casWrite(stopPath, stopRestoreBytes, {
          before: null,
          after: restore.stopRequest.sha256,
          code: 'STOP_REQUEST_DRIFT',
        });
      }

      if (configCurrentSha === summary.config.afterSha256 && configCurrentSha !== configBeforeSha) {
        casWrite(spec.config, configRestoreBytes, {
          before: summary.config.afterSha256,
          after: configBeforeSha,
          code: 'PROVIDER_ACTIVATION_DRIFT',
        });
      }

      return success();
    },
  };
}

function isKnownCode(code) {
  return typeof code === 'string' && (
    KNOWN_CODES.has(code) ||
    code.startsWith('CLI_PIN_') ||
    code === 'REVIEWED_HOST_UNKNOWN' ||
    code === 'REVIEWED_HOST_BUILD_MISMATCH' ||
    code === 'REVIEWED_HOST_REGISTRY_INVALID'
  );
}

export function activationStepFactory(name, {spec, deps}) {
  if (!ACTIVATION_STEP_NAMES.includes(name)) return null;
  const methods = name === 'publish-projections' ? publishStep(spec, deps) : commitStep(spec, deps);
  const step = {name};
  for (const [method, run] of Object.entries(methods)) {
    const invoke = async (...args) => {
      try {
        return await run(...args);
      } catch (error) {
        if (error?.message === 'MIGRATION_DAEMON_STATE' && DAEMON_PAUSES.has(error.pause)) {
          if (name === 'commit-activation' && method === 'rollback') {
            return {ok: false, code: 'ROLLBACK_DAEMON_RUNNING'};
          }
          throw error;
        }
        if (isKnownCode(error?.code) && typeof error.errno !== 'number' && typeof error.syscall !== 'string') {
          return {ok: false, code: error.code};
        }
        return {ok: false, code: 'MIGRATION_DATA_IO_ERROR', detail: typeof error?.code === 'string' ? error.code : null};
      }
    };
    step[method] = method === 'rollback'
      ? function rollback(journal, planResult) { return invoke(journal, planResult); }
      : invoke;
  }
  return step;
}
