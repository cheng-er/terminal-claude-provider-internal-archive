import path from 'node:path';
import {spawn} from 'node:child_process';
import {registryGate as engineRegistryGate} from './engine.mjs';
import {createPluginCli, pluginRevision} from './paseo-plugin-cli.mjs';
import {canonicalPath, fail, inventory as platformInventory, processIdentity} from './platform.mjs';
import {activationStepFactory} from './plugin-migration-activation-steps.mjs';
import {cliStepFactory} from './plugin-migration-cli-steps.mjs';
import {quiesceStepFactory} from './plugin-migration-quiesce-steps.mjs';
import {settingsStepFactory} from './plugin-migration-settings-steps.mjs';
import {dispatchMigration, validateMigrationSpec} from './plugin-migration.mjs';
import {migrationRollbackApply, migrationRollbackPreview, rollbackActionFactory} from './plugin-migration-rollback.mjs';

const classifyChild = path.resolve(import.meta.dirname, 'plugin-migration-classify-child.mjs');
const stageRoot = path.resolve(import.meta.dirname, '../stage/terminal-chat');

export const MIGRATION_STEP_FACTORIES = Object.freeze([
  quiesceStepFactory,
  settingsStepFactory,
  activationStepFactory,
  cliStepFactory
]);

export function createMigrationStepFactory(factories = MIGRATION_STEP_FACTORIES) {
  return (name, context) => {
    const matches = [];
    for (const factory of factories) {
      const step = factory(name, context);
      if (step !== null && step !== undefined) matches.push(step);
    }
    if (matches.length === 0) fail('MIGRATION_NOT_WIRED');
    if (matches.length > 1) fail('MIGRATION_STEP_AMBIGUOUS');
    return matches[0];
  };
}

export const migrationStepFactory = createMigrationStepFactory();

export function inventoryBuckets(rows, spec) {
  const buckets = {bridge: [], claude: [], coordinator: [], unexpected: [], desktop: []};
  const claudeExe = canonicalPath(spec.claudePath);
  for (const row of rows) {
    switch (row.kind) {
      case 'coordinator':
        buckets.coordinator.push(row);
        break;
      case 'unexpected-owned-process':
        buckets.unexpected.push(row);
        break;
      case 'bridge-launcher-claude':
        if (canonicalPath(row.exe ?? '') === claudeExe) buckets.claude.push(row);
        else buckets.bridge.push(row);
        break;
      case 'daemon-app-plugin':
        buckets.desktop.push(row);
        break;
      default:
        fail('INVENTORY_KIND_UNKNOWN');
    }
  }
  return buckets;
}

export function pluginCliOptions(spec) {
  return {
    paseoInstallRoot: path.normalize(spec.paseoInstallRoot),
    home: path.normalize(spec.home)
  };
}

async function classifyInChild(input) {
  if (typeof input?.registry !== 'string') fail('MAINTENANCE_CLASSIFY_FAILED');
  const agentsRoot = typeof input.agentsRoot === 'string'
    ? input.agentsRoot
    : typeof input.home === 'string'
      ? path.join(input.home, 'agents')
      : fail('MAINTENANCE_CLASSIFY_FAILED');
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [classifyChild, input.registry, agentsRoot], {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true
    });
    let stdout = '';
    let settled = false;
    let timedOut = false;
    const finish = (ok, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve(value);
      else reject(value);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
      finish(false, Object.assign(Error('MAINTENANCE_CLASSIFY_FAILED'), {code: 'MAINTENANCE_CLASSIFY_FAILED'}));
    }, 120000);
    timer.unref?.();
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      stdout += chunk;
    });
    child.on('error', () => {
      finish(false, Object.assign(Error('MAINTENANCE_CLASSIFY_FAILED'), {code: 'MAINTENANCE_CLASSIFY_FAILED'}));
    });
    child.on('close', code => {
      if (timedOut || code !== 0) {
        finish(false, Object.assign(Error('MAINTENANCE_CLASSIFY_FAILED'), {code: 'MAINTENANCE_CLASSIFY_FAILED'}));
        return;
      }
      try {
        finish(true, JSON.parse(stdout));
      } catch {
        finish(false, Object.assign(Error('MAINTENANCE_CLASSIFY_FAILED'), {code: 'MAINTENANCE_CLASSIFY_FAILED'}));
      }
    });
  });
}

export function createMigrationDeps(input) {
  const spec = validateMigrationSpec(input);
  return {
    pluginCli: createPluginCli(pluginCliOptions(spec)),
    pluginRevision,
    classify: classifyInChild,
    async registryGate(x) {
      const {active, gate} = await engineRegistryGate(x, stageRoot);
      return {active, safe: gate.safe === true};
    },
    inventory(x) {
      return inventoryBuckets(
        platformInventory({...x, excludePids: []}, {includePaseoCommand: true, unresolvedProductWriters: true}),
        x
      );
    },
    processIdentity,
    sleep(ms) {
      return new Promise(resolve => setTimeout(resolve, ms));
    },
    now() {
      return Date.now();
    }
  };
}

async function resolveRollbackReviewedHost(input, reviewedHostOptions = {}) {
  let resolver;
  try {
    ({resolveReviewedHost:resolver} = await import('./reviewed-paseo.mjs'));
  } catch {
    fail('REVIEWED_HOST_REGISTRY_INVALID');
  }
  if (typeof resolver !== 'function') fail('REVIEWED_HOST_REGISTRY_INVALID');
  return resolver(input, reviewedHostOptions);
}

export async function runMigrationPhase(
  phase,
  spec,
  options = {},
  {createDeps = createMigrationDeps, stepFactory = migrationStepFactory, actionFactory = rollbackActionFactory} = {}
) {
  if (!['preflight', 'preview', 'apply', 'verify', 'rollback'].includes(phase)) {
    fail('MIGRATION_PHASE_NOT_IMPLEMENTED');
  }
  const effectivePhase = phase === 'apply' && options?.apply !== true ? 'preview' : phase;
  const rollbackApply = effectivePhase === 'rollback' && options?.apply === true;
  if (effectivePhase === 'apply' || rollbackApply) {
    if (typeof options?.reviewHash !== 'string' || !/^[a-f0-9]{64}$/.test(options.reviewHash)) {
      fail('MIGRATION_REVIEW_HASH_REQUIRED');
    }
  }
  const deps = createDeps(effectivePhase === 'rollback' ? validateMigrationSpec(spec) : spec);
  try {
    if (effectivePhase === 'rollback') {
      const rollbackDeps = createDeps === createMigrationDeps ? {...deps, resolveReviewedHost:resolveRollbackReviewedHost} : deps;
      if (rollbackApply) return await migrationRollbackApply(spec, rollbackDeps, {reviewHash: options.reviewHash, actionFactory, stepFactory});
      return await migrationRollbackPreview(spec, rollbackDeps, {actionFactory});
    }
    return await dispatchMigration(effectivePhase, spec, deps, {
      reviewHash: options?.reviewHash,
      stepFactory
    });
  } catch (error) {
    if (
      error?.message === 'MIGRATION_DAEMON_STATE' &&
      (error.pause === 'MIGRATION_DAEMON_RUNNING' || error.pause === 'MIGRATION_DAEMON_NOT_RUNNING')
    ) {
      throw Object.assign(Error(error.pause), {code: error.pause});
    }
    throw error;
  }
}
