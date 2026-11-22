import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {auditRunner, narrowInventory, recheckUnknownInventory, removeExitedInventory, unknownInventoryPids,
  wrapActionFactory, wrapStepFactory} from './driver.mjs';
import {blocked, checkOrdinaryPath, inRoot, readScopedJson, requireIsolatedProfile, validateSpecPaths} from './isolated-env-ext.mjs';
import {inventoryIdentities, processSnapshot} from './runtime.mjs';
import {registeredRoots} from './process-tree.mjs';
import {sampledIdentities} from './egress.mjs';

export function buildDriverHooks({wiring, cli, env, inventory, inventoryContext, inventoryRecheck, onAudit, onDropped,
  onInventory = () => {}, cut, checkpoint, actionFactory}) {
  let step = null;
  let directory;
  let safetyError = null;
  const run = auditRunner(env, cli.defaultRun, onAudit, () => step, () => ({
    directory: step === 'reinstall-directory-plugin' ? directory : undefined,
  }));
  function emitInventory(filtered) {
    for (const dropped of filtered.dropped) onDropped(dropped);
    const byBucket = {};
    for (const row of filtered.dropped) byBucket[row.bucket] = (byBucket[row.bucket] ?? 0) + 1;
    onInventory({dropped: byBucket, retainedUnknown: filtered.retainedUnknown, retainedUnknownRows: filtered.retainedUnknownRows});
    return filtered.inventory;
  }
  return {
    createDeps(spec) {
      const deps = wiring.createMigrationDeps(spec);
      directory = actionFactory && spec.liveDirectoryPlugin;
      return {
        ...deps,
        pluginCli: cli.createPluginCli({...wiring.pluginCliOptions(spec), async run(...args) {
          try {
            return await run(...args);
          } catch (error) {
            if (error.code === 'E2E_PASEO_ARGV') safetyError ??= error;
            throw error;
          }
        }}),
        inventory: actionFactory ? input => {
          try {
            const buckets = deps.inventory(input);
            if (inventory === 'product') return buckets;
            const narrowed = narrowInventory(buckets, inventoryContext());
            const pids = unknownInventoryPids(narrowed);
            return emitInventory(pids.length ? removeExitedInventory(narrowed, inventoryRecheck(pids)) : narrowed);
          } catch (error) {
            if (error.code === 'BLOCKED') safetyError ??= error;
            throw error;
          }
        } : async input => {
          const buckets = await deps.inventory(input);
          if (inventory === 'product') return buckets;
          const narrowed = narrowInventory(buckets, await inventoryContext());
          return emitInventory(await recheckUnknownInventory(narrowed, inventoryRecheck));
        },
      };
    },
    stepFactory: actionFactory ? wiring.migrationStepFactory :
      wrapStepFactory(wiring.migrationStepFactory, cut, checkpoint, name => { step = name; }),
    ...(actionFactory && {actionFactory: wrapActionFactory(actionFactory, cut, checkpoint, name => { step = name; })}),
    assertAudit() {
      if (safetyError) throw safetyError;
    },
  };
}

function readArgs(args) {
  const options = {};
  const valueFlags = new Set(['--context', '--tool', '--phase', '--spec', '--review-hash', '--cut', '--inventory']);
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (Object.hasOwn(options, flag)) throw blocked('E2E_DRIVER_ARGS', flag);
    if (flag === '--apply') options[flag] = true;
    else if (valueFlags.has(flag) && args[index + 1] && !args[index + 1].startsWith('--')) options[flag] = args[++index];
    else throw blocked('E2E_DRIVER_ARGS', flag);
  }
  return options;
}

async function execute(args, emit) {
  const options = readArgs(args);
  const contextFile = options['--context'];
  const root = path.dirname(path.dirname(contextFile));
  const env = {root, home: path.join(root, 'home')};
  requireIsolatedProfile(env);
  const context = readScopedJson(env, contextFile);
  if (context.root !== root || !inRoot(root, options['--tool'])) throw blocked('E2E_SPEC_PATH', 'driver context or tool');
  const spec = readScopedJson(env, options['--spec']);
  validateSpecPaths(env, spec, {checkPath: checkOrdinaryPath});
  const tool = options['--tool'];
  const fromTool = file => {
    const entry = path.join(tool, 'deploy', file);
    checkOrdinaryPath(entry);
    return import(pathToFileURL(entry).href);
  };
  const phase = options['--phase'];
  if (!['preflight', 'preview', 'apply', 'verify', 'rollback'].includes(phase)) throw blocked('E2E_DRIVER_ARGS', 'phase');
  const [wiring, cli] = await Promise.all([fromTool('plugin-migration-wiring.mjs'), fromTool('paseo-plugin-cli.mjs')]);
  const actionFactory = phase === 'rollback' ? (await fromTool('plugin-migration-rollback.mjs')).rollbackActionFactory : undefined;
  const inventory = options['--inventory'];
  if (!['product', 'narrowed'].includes(inventory)) throw blocked('E2E_DRIVER_ARGS', 'inventory');
  const cut = options['--cut'] ? JSON.parse(options['--cut']) : null;
  const hooks = buildDriverHooks({wiring, cli, env, inventory,
    inventoryContext: () => {
      const {processes: current, portOwners} = processSnapshot(process.env, context.ports);
      const liveState = readScopedJson(env, path.join(root, 'env-state.json'));
      return {...context, current, portOwners,
        runIdentities: [...context.runIdentities, ...registeredRoots(liveState), ...sampledIdentities(env)]};
    }, inventoryRecheck: pids => inventoryIdentities(pids, process.env), cut, actionFactory,
    onAudit: audit => emit({audit}), onDropped: dropped => emit({dropped}), onInventory: inventorySummary => emit({inventorySummary}),
    checkpoint: async point => {
      await new Promise((resolve, reject) => process.stdout.write(JSON.stringify({checkpoint: point}) + '\n', error => error ? reject(error) : resolve()));
      await new Promise(() => setInterval(() => {}, 60_000));
    },
  });
  try {
    const json = await wiring.runMigrationPhase(phase, spec, {apply: options['--apply'] === true, reviewHash: options['--review-hash']}, hooks);
    return {json};
  } finally {
    hooks.assertAudit();
  }
}

async function waitForRegistration() {
  if (!process.connected) return;
  await new Promise((resolve, reject) => {
    function disconnected() {
      process.off('message', registered);
      reject(blocked('BLOCKED', 'driver disconnected before registration'));
    }
    function registered(message) {
      process.off('disconnect', disconnected);
      if (message === 'registered') resolve();
      else reject(blocked('BLOCKED', 'invalid driver registration'));
    }
    process.once('disconnect', disconnected);
    process.once('message', registered);
    process.send('ready');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const emit = row => process.stdout.write(JSON.stringify(row) + '\n');
  try {
    await waitForRegistration();
    emit({result: await execute(process.argv.slice(2), emit)});
  } catch (error) {
    emit({result: {code: error.code ?? 'E2E_DRIVER_ERROR', json: {error: {code: error.code, message: error.message}}}});
    process.exitCode = 2;
  }
}
