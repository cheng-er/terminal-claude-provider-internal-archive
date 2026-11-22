import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
import {isDeepStrictEqual} from 'node:util';
import {absoluteWindowsPath, blocked, checkOrdinaryPath, inRoot, localSourcePath, readScopedJson, validateSpecPaths} from './isolated-env-ext.mjs';
import {captureWorldEntries, compareRunWrites} from './snapshot.mjs';
import {compareCreationTimes, processName, processParents, sameProcess} from './process-tree.mjs';

const win = path.win32;
const official = 'C:\\Program Files\\Paseo';
const entryRunner = win.join(official, 'resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js');
const entryCli = win.join(official, 'resources/app.asar/node_modules/@getpaseo/cli/dist/index.js');
const pluginId = 'terminal-claude-provider';
const configGetKeys = new Set(['agents.providers']);
const forbidden = /^(?:--(?:force|keep-terminals|yes|host)(?:=|$)|--home=)/i;
const identity = row => row?.createdAt && `${row.pid}@${row.createdAt}`;
const stages = new Set(['plan', 'apply-entry', 'apply-exit', 'verify-entry']);
const digest = value => createHash('sha256').update(value).digest('hex');

export function validatePaseoArgs(file, argv, env, {directory} = {}) {
  function require(ok, detail) {
    if (!ok) throw blocked('E2E_PASEO_ARGV', detail);
  }
  require(absoluteWindowsPath(file) === absoluteWindowsPath(win.join(official, 'Paseo.exe')), 'executable');
  require(Array.isArray(argv) && argv.every(arg => typeof arg === 'string' && !forbidden.test(arg)), 'arguments');
  const [warning, runner, mode, cli, group, verb, ...options] = argv;
  require(warning === '--disable-warning=DEP0040' && mode === 'node-script' &&
    absoluteWindowsPath(runner) === absoluteWindowsPath(entryRunner) &&
    absoluteWindowsPath(cli) === absoluteWindowsPath(entryCli), 'entrypoint');
  const home = absoluteWindowsPath(env.home);
  require(home && inRoot(env.root, home) && options.filter(arg => arg.toLowerCase() === '--home').length === 1 &&
    options.at(-2) === '--home' && absoluteWindowsPath(options.at(-1)) === home, 'home');
  require(options.at(-3) === '--json', 'json');
  const positional = options.slice(0, -3);
  const [target, ...flags] = positional;
  const ref = /^[0-9a-f]{40}$/;
  if (group === 'plugin') {
    switch (verb) {
      case 'ls': require(positional.length === 0, 'plugin ls'); break;
      case 'disable': case 'enable': case 'remove':
        require(target === pluginId && flags.length === 0, `plugin ${verb}`); break;
      case 'update':
        require(target === pluginId && flags.length === 2 && flags[0] === '--ref' && ref.test(flags[1]), 'plugin update'); break;
      case 'install':
        if (directory && absoluteWindowsPath(target) === absoluteWindowsPath(directory)) {
          require(inRoot(env.root, target) && flags.length === 2 && flags[0] === '--id' && flags[1] === pluginId,
            'directory plugin install');
          break;
        }
        require(inRoot(env.root, localSourcePath(target)) && flags.length === 6 && flags[0] === '--id' &&
          flags[1] === pluginId && flags[2] === '--ref' && ref.test(flags[3]) && flags[4] === '--path' &&
          flags[5] === 'stage/terminal-chat', 'plugin install'); break;
      default: require(false, 'plugin command');
    }
  } else if (group === 'daemon' && verb === 'config') {
    if (target === 'set') throw blocked('E2E_PASEO_ARGV', 'daemon config set');
    require(target === 'get' && flags.length === 1 && configGetKeys.has(flags[0]), 'daemon config get');
    return {mutating: false};
  } else {
    require(group === 'daemon' && ['start', 'stop', 'status'].includes(verb), 'subcommand');
    require(positional.length === 0 || (verb === 'stop' && target === '--timeout' && flags.length === 1 &&
      /^\d+$/.test(flags[0]) && Number(flags[0]) <= 90), 'daemon arguments');
  }
  return {mutating: verb !== 'ls' && verb !== 'status'};
}

export function auditRunner(env, defaultRun, record, step = () => null, auditOptions = () => ({})) {
  return async (file, argv, options) => {
    const {mutating} = validatePaseoArgs(file, argv, env, auditOptions());
    const started = performance.now();
    const name = step();
    let result;
    try {
      result = await defaultRun(file, argv, {...options, timeoutMs: Math.min(90_000, options.timeoutMs ?? 90_000)});
      return result;
    } finally {
      let daemonStart;
      let invalidStart;
      if (argv[4] === 'daemon' && argv[5] === 'start' && result?.code === 0) {
        try {
          const {pid, listen, home, action} = JSON.parse(result.stdout);
          daemonStart = {pid, listen, home, action};
        } catch { invalidStart = blocked('E2E_PASEO_ARGV', 'daemon start result is not JSON'); }
      }
      record({argv, step: name, code: result?.code ?? null, timedOut: result?.timedOut === true,
        durationMs: performance.now() - started, mutating, ...(daemonStart && {daemonStart})});
      if (invalidStart) throw invalidStart;
    }
  };
}

function commandInRoot(command, root) {
  if (typeof command !== 'string') return false;
  const tokens = command.match(/"[^"]*"|[^\s"]+/g) ?? [];
  return tokens.some(token => {
    const value = token.replace(/^"|"$/g, '');
    return inRoot(root, value) || inRoot(root, value.slice(value.indexOf('=') + 1));
  });
}

const sessionShells = new Set(['cmd.exe', 'powershell.exe', 'pwsh.exe', 'bash.exe', 'sh.exe', 'zsh.exe',
  'fish.exe', 'windowsterminal.exe', 'wezterm-gui.exe', 'openconsole.exe', 'mintty.exe']);

export function narrowInventory(buckets, {root, current, runIdentities, adopted, production, productionRoots,
  preexisting = [], runStartedAt, ports, portOwners}) {
  const owners = new Map(current.map(row => [row.pid, row]));
  const owned = new Set([...runIdentities, ...adopted].map(identity).filter(Boolean));
  const baseline = new Set(production.map(identity).filter(Boolean));
  const startup = new Map(preexisting.map(row => [row.pid, row]));
  const protectedRoots = new Set(productionRoots.map(identity).filter(Boolean));
  const dropped = [];
  const retainedUnknown = {};
  const retainedUnknownRows = [];
  const scopeText = text => text.replaceAll('/', '\\').toLowerCase();
  const rootText = scopeText(root);
  const homeText = scopeText(win.join(root, 'home'));
  const mentionsScope = command => typeof command === 'string' &&
    (scopeText(command).includes(rootText) || scopeText(command).includes(homeText));
  const paseo = absoluteWindowsPath(win.join(official, 'Paseo.exe'));
  const hasPortSample = Array.isArray(ports) && ports.length > 0 && Array.isArray(portOwners);
  const occupied = new Set(portOwners);

  const inventory = Object.fromEntries(Object.entries(buckets).map(([bucket, rows]) => [bucket, rows.filter(row => {
    const currentRow = owners.get(row.pid);
    const evidence = {pid: row.pid, createdAt: row.createdAt, bucket, exe: row.exe ?? null, commandSha256: digest(row.command ?? '')};
    const initial = startup.get(row.pid);
    const name = processName(row);
    if (sameProcess(row, initial) && sameProcess(row, currentRow) && name &&
      name === processName(initial) && name === processName(currentRow)) {
      dropped.push({...evidence, source: 2, reason: 'preexisting'});
      return false;
    }
    const parents = sameProcess(row, currentRow) ? processParents(currentRow, owners) : [];
    const inTree = !sameProcess(row, initial) && (owned.has(identity(row)) || parents.some(parent => owned.has(identity(parent))));
    let checked;
    if (absoluteWindowsPath(row.exe) === paseo) {
      const cleanCommand = command => typeof command === 'string' && command.trim() && !mentionsScope(command);
      const beforeRun = Number.isFinite(runStartedAt) && Date.parse(row.createdAt) < runStartedAt;
      const otherSession = parents.slice(1).some(parent => sessionShells.has(processName(parent)));
      const proofs = [parents.length > 0 && !inTree, cleanCommand(row.command) && cleanCommand(currentRow?.command),
        parents.length > 0 && !inTree && hasPortSample && !occupied.has(row.pid), beforeRun || otherSession];
      checked = [1, 2, 3, 4].filter(index => proofs[index - 1]);
      if (checked.length === 4) {
        dropped.push({...evidence, basis: checked});
        return false;
      }
    }
    if (inTree || (hasPortSample && (occupied.has(row.pid) || mentionsScope(row.command) || mentionsScope(currentRow?.command))) ||
      inRoot(root, row.exe) || commandInRoot(row.command, root)) return true;
    if (!baseline.has(identity(row)) && !parents.some(parent => protectedRoots.has(identity(parent)))) {
      retainedUnknown[bucket] = (retainedUnknown[bucket] ?? 0) + 1;
      retainedUnknownRows.push({...evidence,
        parent: parents[1] ? {pid: parents[1].pid, createdAt: parents[1].createdAt, exe: parents[1].executable} : null,
        ...(checked ? {checked} : {})});
      return true;
    }
    dropped.push(evidence);
    return false;
  })]));
  return {inventory, dropped, retainedUnknown, retainedUnknownRows};
}

export async function recheckUnknownInventory(filtered, probe) {
  const pids = unknownInventoryPids(filtered);
  return pids.length ? removeExitedInventory(filtered, await probe(pids)) : filtered;
}

export function unknownInventoryPids(filtered) {
  const candidates = filtered.retainedUnknownRows.filter(row => Number.isSafeInteger(row.pid) && row.pid > 0 &&
    row.pid <= 0xffffffff && Number.isFinite(Date.parse(row.createdAt)));
  return [...new Set(candidates.map(row => row.pid))];
}

export function removeExitedInventory(filtered, live) {
  const pids = new Set(unknownInventoryPids(filtered));
  const current = new Map(live.map(row => [row.pid, row]));
  const exited = new Map();
  for (const row of filtered.retainedUnknownRows) {
    if (!pids.has(row.pid) || !Number.isFinite(Date.parse(row.createdAt))) continue;
    if (current.has(row.pid) && !(compareCreationTimes(current.get(row.pid).createdAt, row.createdAt) > 0)) continue;
    const {bucket} = row;
    if (!exited.has(bucket)) exited.set(bucket, new Set());
    exited.get(bucket).add(identity(row));
  }
  const wasRemoved = (bucket, row) => exited.get(bucket)?.has(identity(row));
  const inventory = Object.fromEntries(Object.entries(filtered.inventory)
    .map(([bucket, rows]) => [bucket, rows.filter(row => !wasRemoved(bucket, row))]));
  const retainedUnknownRows = [];
  const retainedUnknown = {};
  const dropped = [...filtered.dropped];
  for (const row of filtered.retainedUnknownRows) {
    const {pid, createdAt, bucket, exe, commandSha256} = row;
    if (wasRemoved(bucket, row)) dropped.push({pid, createdAt, bucket, exe, commandSha256, reason: 'exited-at-inventory'});
    else {
      retainedUnknownRows.push(row);
      retainedUnknown[bucket] = (retainedUnknown[bucket] ?? 0) + 1;
    }
  }
  return {inventory, dropped, retainedUnknown, retainedUnknownRows};
}

export function wrapStepFactory(factory, cut, checkpoint, select = () => {}) {
  if (cut?.kind === 'action') throw blocked('E2E_CUT_KIND_UNSUPPORTED', cut.kind);
  return wrapFactory('step', factory, cut, checkpoint, select);
}

export function wrapActionFactory(factory, cut, checkpoint, select = () => {}) {
  return wrapFactory('action', factory, cut, checkpoint, select);
}

function wrapFactory(kind, factory, cut, checkpoint, select) {
  if (cut && (cut.kind !== kind || typeof cut.name !== 'string' || !cut.name || !stages.has(cut.at) ||
    (kind === 'action' && cut.at === 'plan') ||
    !Number.isSafeInteger(cut.occurrence) || cut.occurrence < 1)) throw blocked('E2E_CUT_INVALID');
  let occurrence = 0;
  return (name, context) => {
    const step = factory(name, context);
    let justApplied = false;
    async function boundary(at) {
      if (cut?.name === name && cut.at === at && ++occurrence === cut.occurrence) await checkpoint(cut);
    }
    return {
      ...step,
      async plan(...args) {
        select(name);
        await boundary('plan');
        return step.plan(...args);
      },
      async apply(...args) {
        select(name);
        await boundary('apply-entry');
        const output = await step.apply(...args);
        if (output?.ok !== false) await boundary('apply-exit');
        justApplied = output?.ok !== false;
        return output;
      },
      async verify(...args) {
        select(name);
        if (justApplied) {
          justApplied = false;
          await boundary('verify-entry');
        }
        return step.verify(...args);
      },
    };
  };
}

const powershell = path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');

async function startWriteObserver(env, childEnv) {
  const child = spawn(powershell, ['-NoProfile', '-NonInteractive', '-File',
    path.join(import.meta.dirname, 'write-observer.ps1'), env.root], {
    cwd: env.root, env: childEnv, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', part => { stderr += part; });
  child.stdin.on('error', error => { stderr += error.message; });
  const lines = createInterface({input: child.stdout, crlfDelay: Infinity});
  let ready = false;
  let changes;
  let streamError;
  let signalReady;
  const started = new Promise(resolve => { signalReady = resolve; });
  lines.on('line', line => {
    try {
      const row = JSON.parse(line);
      if (!ready && row.ready === true) {
        ready = true;
        signalReady(true);
      } else if (ready && !changes && Array.isArray(row.changes)) {
        changes = row.changes;
      } else {
        throw new Error('unexpected observer output');
      }
    } catch (error) {
      streamError = error;
    }
  });
  const closed = new Promise(resolve => {
    child.once('error', error => { streamError = error; resolve(null); });
    child.once('close', status => resolve(status));
  });
  const startup = setTimeout(() => signalReady(false), 10_000);
  const ok = await Promise.race([started, closed.then(() => false)]);
  clearTimeout(startup);
  if (!ok) {
    child.stdin.end();
    throw blocked('E2E_WRITE_OBSERVER', streamError?.message || stderr.trim() || 'observer did not start');
  }
  return async () => {
    child.stdin.end('finish\n');
    const status = await closed;
    if (status !== 0 || !changes || streamError) {
      throw blocked('E2E_WRITE_OBSERVER', streamError?.message || stderr.trim() || 'observer did not finish');
    }
    return changes;
  };
}

export async function runDeploy(env, {tool, entry, phase, spec, apply = false, reviewHash, cut = null,
  inventory = 'narrowed', atCheckpoint, observeWrites = false} = {}) {
  const runtime = env.runtime;
  if (!runtime) throw blocked('E2E_ISOLATION_NOT_READY', 'deploy runtime');
  if (!['ps', 'driver'].includes(entry) || !['preflight', 'preview', 'apply', 'verify', 'rollback'].includes(phase) ||
    (entry === 'ps' && cut) || (apply && !/^[a-f0-9]{64}$/.test(reviewHash))) throw blocked('E2E_DRIVER_ARGS');
  const file = typeof spec === 'string' ? spec : spec.file;
  const input = readScopedJson(env, file);
  if (typeof spec !== 'string' && !isDeepStrictEqual(input, spec.spec)) throw blocked('BLOCKED', 'spec bytes changed');
  validateSpecPaths(env, input, {checkPath: checkOrdinaryPath});
  if (!inRoot(env.root, tool)) throw blocked('E2E_SPEC_PATH', 'tool');
  const toolEntry = path.join(tool, 'deploy/terminal-chat-deploy.ps1');
  checkOrdinaryPath(toolEntry);
  if (cut) {
    if (phase === 'rollback') wrapActionFactory(() => {}, cut, () => {});
    else wrapStepFactory(() => {}, cut, () => {});
  }
  await runtime.preProduct(env, input);
  const since = Date.now();
  const started = performance.now();
  const context = path.join(env.root, 'profile/e2e-driver-context.json');
  let result;
  let safety;
  let contextCreated = false;
  const readOnlyPreview = observeWrites || phase === 'preflight' || phase === 'preview' ||
    (['apply', 'rollback'].includes(phase) && !apply);
  const before = readOnlyPreview ? captureWorldEntries({env}) : null;
  const stopWatching = readOnlyPreview ? await startWriteObserver(env, runtime.childEnv(env)) : null;
  let observed;
  let watcherError;
  try {
    if (entry === 'ps') {
      const argv = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', toolEntry,
        '-Phase', phase, '-Spec', file, '-Node', input.nodePath];
      if (apply) argv.push('-Apply');
      if (reviewHash) argv.push('-ReviewHash', reviewHash);
      result = await runtime.runChild(env, powershell, argv);
    } else {
      checkOrdinaryPath(context);
      fs.writeFileSync(context, JSON.stringify(runtime.driverContext(env)) + '\n', {flag: 'wx'});
      contextCreated = true;
      const argv = [path.join(import.meta.dirname, 'driver-child.mjs'), '--tool', tool, '--phase', phase,
        '--spec', file, '--context', context, '--inventory', inventory];
      if (apply) argv.push('--apply');
      if (reviewHash) argv.push('--review-hash', reviewHash);
      if (cut) argv.push('--cut', JSON.stringify(cut));
      result = await runtime.runChild(env, input.nodePath, argv, {driver: true,
        onCheckpoint: async (point, identity, audit) => {
          if (!isDeepStrictEqual(point, cut)) throw blocked('BLOCKED', 'checkpoint does not match selected cut');
          await atCheckpoint?.(point, identity, since, audit);
        },
      });
    }
  } finally {
    try { observed = await stopWatching?.(); } catch (error) { watcherError = error; }
    if (contextCreated) fs.unlinkSync(context);
    validateSpecPaths(env, readScopedJson(env, file), {checkPath: checkOrdinaryPath});
    try {
      safety = await runtime.afterProduct(env, since, result?.audit);
    } catch (error) {
      error.result ??= result;
      throw error;
    }
  }
  if (watcherError) throw watcherError;
  if (result.code === 'E2E_PASEO_ARGV') {
    const message = result.json?.error?.message ?? result.code;
    throw blocked(message.endsWith('daemon config set') ? 'NEEDS_CONTEXT' : 'BLOCKED', message);
  }
  if (result.audit.some(entry => entry.timedOut)) throw blocked('E2E_TIMEOUT', 'Paseo CLI');
  if (before) {
    const harness = new Set(['egress-samples.jsonl', 'env-state.json', 'env-state.json.driver-pending']);
    if (contextCreated) harness.add('profile/e2e-driver-context.json');
    const after = captureWorldEntries({env});
    const changed = observed.flatMap(({kind, path: relative}) => {
      const file = relative.replaceAll('\\', '/');
      if (harness.has(file) || (kind === 'Changed' && before[file + '/'] === 'directory' && after[file + '/'] === 'directory')) return [];
      return [file];
    });
    result.writes = compareRunWrites(env, input, before, after, changed);
  }
  return {...result, safety, durationMs: performance.now() - started};
}

export function transaction(env, spec) {
  const file = path.join(spec.evidence, 'migration-transaction.json');
  checkOrdinaryPath(file);
  return fs.existsSync(file) ? readScopedJson(env, file) : null;
}

export async function dailyStart(world, spec) {
  const {runtime, env} = world;
  await runtime.preProduct(env, spec);
  const before = await runtime.inspectDaemon(env);
  if (before.state !== 'stopped') throw blocked('E2E_DAILY_START_STATE', before.state);
  await runtime.startDaemon(env, {configure: false});
  const observation = await runtime.inspectDaemon(env);
  const {plugin} = observation;
  const config = readScopedJson(env, spec.config);
  if (observation.state !== 'running' || plugin?.status !== 'running' || plugin.enabled !== true ||
    plugin.installation?.identity?.kind !== 'git' || plugin.installation.currentRevision !== spec.commit ||
    !inRoot(env.root, plugin.path)) throw blocked('E2E_DAILY_START_PLUGIN');
  if (plugin.path.length > 200) throw blocked('BLOCKED', 'git installation path exceeds 200 characters');
  const {pluginProvider} = await import(pathToFileURL(path.join(world.active.tool, 'deploy/plugin-migration-activation-contract.mjs')).href);
  const runtimeFile = config.agents?.providers?.['terminal-claude']?.env?.TERMINAL_CHAT_RUNTIME;
  if (!inRoot(env.root, runtimeFile)) throw blocked('E2E_DAILY_START_PROVIDER');
  const settings = readScopedJson(env, runtimeFile);
  if (!isDeepStrictEqual(config.agents?.providers?.['terminal-claude'], pluginProvider(spec, settings, plugin.path))) {
    throw blocked('E2E_DAILY_START_PROVIDER');
  }
  const log = path.join(spec.home, 'daemon.log');
  checkOrdinaryPath(log);
  const lines = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/) : [];
  const pluginErrors = lines.filter(line => /terminal-claude-provider/i.test(line) && /(?:error|failed|exception)/i.test(line));
  if (pluginErrors.length) throw blocked('E2E_DAILY_START_LOG', String(pluginErrors.length));
  return {plugin, logLineCount: lines.length, pluginErrorCount: pluginErrors.length, live: runtime.quick(env)};
}

export async function runForward(world, {spec, tool, cuts = [], pauses = [], dailyStart: start = true, verify = true,
  reviewHash, record = () => {}}) {
  const {env, runtime} = world;
  const input = typeof spec === 'string' ? readScopedJson(env, spec) : spec.spec;
  world.active = {spec: input, tool};
  const runs = [];
  const invoke = (entry, phase, extra = {}) => runDeploy(env, {tool, spec, entry, phase, ...extra});
  if (!reviewHash) {
    const preview = await invoke('ps', 'preview');
    runs.push(preview);
    reviewHash = preview.json?.reviewHash;
    if (preview.status !== 0 || !reviewHash) return {tx: transaction(env, input), runs};
  }
  const apply = extra => invoke('driver', 'apply', {apply: true, reviewHash, ...extra});
  for (const row of cuts) {
    const point = row.cut ?? row;
    const pause = pauses.find(item => item.cut.name === point.name);
    if (pause) {
      const paused = await apply({cut: pause.cut, atCheckpoint: async (_point, _identity, since, audit) => {
        await runtime.afterProduct(env, since, audit);
        if (pause.daemon === 'running') await runtime.startDaemon(env, {configure: false});
        else await runtime.stopDaemon(env);
      }});
      runs.push(paused);
      if (!paused.checkpoint) {
        record(pause.id, {paused, ok: false});
        return {tx: transaction(env, input), runs};
      }
      const refused = await apply({cut: point});
      runs.push(refused);
      if (pause.daemon === 'stopped') await runtime.startDaemon(env, {configure: false});
      else await runtime.stopDaemon(env);
      const tx = transaction(env, input);
      const step = tx?.steps.find(item => item.name === point.name);
      record(pause.id, {paused, refused, tx, ok: refused.status === 2 && refused.code === pause.code &&
        tx?.status === 'interrupted' && step?.state !== 'failed'});
    }
    const interrupted = await apply({cut: point});
    runs.push(interrupted);
    const tx = transaction(env, input);
    const step = tx?.steps.find(item => item.name === point.name);
    const expected = {plan: 'pending', 'apply-entry': 'applying', 'apply-exit': 'applying', 'verify-entry': 'applied'}[point.at];
    record(row.id ?? point.name, {run: interrupted, tx, expected, ok: Boolean(interrupted.checkpoint) && (step?.state ?? 'pending') === expected});
    if (!interrupted.checkpoint) return {tx, runs};
  }
  const final = await apply({});
  runs.push(final);
  const tx = transaction(env, input);
  if (final.status === 0 && tx?.status === 'applied') {
    if (start) {
      try {
        runs.push(await dailyStart(world, input));
      } catch (error) {
        if (!error.code?.startsWith('E2E_DAILY_START_')) throw error;
        runs.push({status: 3, code: error.code});
        return {tx, runs};
      }
    }
    if (verify) runs.push(await invoke('ps', 'verify'));
  }
  return {tx, runs};
}

export async function runRollback(world, {spec, tool, cuts = [], pauses = [], reviewHash, record = () => {}}) {
  const {env, runtime} = world;
  const input = typeof spec === 'string' ? readScopedJson(env, spec) : spec.spec;
  const contract = await import(pathToFileURL(path.join(tool, 'deploy/plugin-migration-rollback-contract.mjs')).href);
  const file = contract.rollbackJournalFile(input);
  const read = () => fs.existsSync(file) ? readScopedJson(env, file) : null;
  const runs = [];
  const invoke = async (entry, options) => {
    const result = await runDeploy(env, {tool, spec, entry, phase: 'rollback', ...options});
    runs.push(result);
    return result;
  };
  if (!reviewHash) {
    const preview = await invoke('ps', {});
    reviewHash = preview.json?.reviewHash;
    if (preview.status !== 0 || !reviewHash || preview.json.ok !== true) return {journal: read(), runs};
  }
  const apply = options => invoke('driver', {apply: true, reviewHash, ...options});
  const setDaemon = wanted => wanted === 'running' ? runtime.startDaemon(env, {configure: false}) : runtime.stopDaemon(env);
  for (const row of cuts) {
    const point = row.cut ?? row;
    const pause = pauses.find(item => item.cut.name === point.name);
    if (pause) {
      const paused = await apply({cut: pause.cut, atCheckpoint: async (_point, _identity, since, audit) => {
        await runtime.afterProduct(env, since, audit);
        await setDaemon(pause.daemon);
      }});
      if (!paused.checkpoint) {
        await record(pause.id, {paused, ok: false});
        return {journal: read(), runs};
      }
      const prior = read()?.actions.find(item => item.id === point.name);
      const refused = await apply({cut: point});
      const journal = read();
      const current = journal?.actions.find(item => item.id === point.name);
      const ok = refused.status === 2 && refused.code === pause.code && journal?.status === 'interrupted' &&
        current?.state === 'applying' && isDeepStrictEqual(current, prior);
      if (refused.code === pause.code) await setDaemon(pause.daemon === 'stopped' ? 'running' : 'stopped');
      await record(pause.id, {paused, refused, journal, ok});
      if (!ok) return {journal, runs};
    }
    const interrupted = await apply({cut: point});
    const journal = read();
    const index = journal?.actions.findIndex(item => item.id === point.name) ?? -1;
    const ok = Boolean(interrupted.checkpoint) && index >= 0 && journal.status === 'running' &&
      journal.actions[index].state === 'applying' && journal.actions.slice(0, index).every(item => item.state === 'done');
    await record(row.id ?? point.name, {run: interrupted, journal, ok});
    if (!ok) return {journal, runs};
  }
  await apply({});
  return {journal: read(), runs};
}
