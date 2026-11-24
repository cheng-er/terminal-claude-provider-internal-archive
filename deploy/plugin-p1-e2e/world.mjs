import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import * as isolation from './isolated-env.mjs';
import {blocked, checkOrdinaryPath, inRoot, validateRunRoot, validateSpecPaths} from './isolated-env-ext.mjs';
import {makeLocalSource} from './local-git-source.mjs';
import {captureWorldEntries, snapshotWorld, volatileFiles} from './snapshot.mjs';
import {isAllowedExecutable} from './egress.mjs';
import {git, system32} from './windows-runtime.mjs';

const reviewedCli = 'artifacts/m6/integrated-ebb9/reviewed-cli.json';
const official = 'C:\\Program Files\\Paseo';
const json = value => JSON.stringify(value) + '\n';
const legacyManifestText = json({v: 1, entries: []});
const legacyDigest = createHash('sha256').update(legacyManifestText).digest('hex');
const toolPaths = ['deploy', 'stage/terminal-chat', reviewedCli];
const globalHookEvents = ['SessionStart', 'UserPromptSubmit', 'SessionEnd', 'MessageDisplay', 'Stop', 'StopFailure'];

const digest = bytes => createHash('sha256').update(bytes).digest('hex');

export function reviewedInput(input) {
  const {revision, cliVersion, descriptions} = input ?? {};
  if (!/^[a-f0-9]{40}$/.test(revision ?? '') || !/^0\.\d+\.\d+$/.test(cliVersion ?? '') ||
      !Array.isArray(descriptions) || !descriptions.length) {
    throw blocked('NEEDS_CONTEXT', 'reviewed input needs a full revision, CLI version and description paths');
  }
  try {
    const copies = descriptions.map(source => {
      if (typeof source !== 'string' || !path.win32.isAbsolute(source)) throw new Error('absolute description path required');
      checkOrdinaryPath(source);
      const bytes = fs.readFileSync(source);
      const version = JSON.parse(bytes).admissionPin?.cliVersion;
      const parts = /^0\.(\d{1,2})\.(\d{1,2})$/.exec(version ?? '');
      if (!parts) throw new Error('invalid admissionPin.cliVersion');
      const relative = version === '0.16.2' ? reviewedCli :
        reviewedCli.replace(/\.json$/, '-' + parts.slice(1).map(part => part.padStart(2, '0')).join('') + '.json');
      return {source, version, relative, sha256: digest(bytes)};
    });
    if (new Set(copies.map(row => row.relative)).size !== copies.length || !copies.some(row => row.version === cliVersion)) {
      throw new Error('one description per CLI version including the selected CLI version is required');
    }
    return {copies, pin: {revision, cliVersion, descriptions: Object.fromEntries(copies.map(row => [row.version, row.sha256]))}};
  } catch (error) {
    throw blocked('NEEDS_CONTEXT', error.message);
  }
}

export function readReviewedArgs(args) {
  const flags = args.filter(arg => arg.startsWith('--reviewed='));
  try {
    if (flags.length !== 1) throw new Error('one --reviewed=<absolute input.json> is required');
    const file = flags[0].slice('--reviewed='.length);
    if (!path.win32.isAbsolute(file)) throw new Error('absolute reviewed input path required');
    checkOrdinaryPath(file);
    const input = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {args: args.filter(arg => arg !== flags[0]), old: reviewedInput(input), p0Files: input.p0};
  } catch (error) {
    throw blocked('NEEDS_CONTEXT', error.message);
  }
}

export function copyReviewedDescription({source, sha256}, copied) {
  try {
    checkOrdinaryPath(source);
    checkOrdinaryPath(copied);
    const sourceBeforeSha256 = digest(fs.readFileSync(source));
    if (sourceBeforeSha256 !== sha256) throw new Error('reviewed bytes changed before copy');
    fs.copyFileSync(source, copied, fs.constants.COPYFILE_EXCL);
    checkOrdinaryPath(copied);
    const copySha256 = digest(fs.readFileSync(copied));
    const sourceAfterSha256 = digest(fs.readFileSync(source));
    if (copySha256 !== sourceBeforeSha256 || sourceAfterSha256 !== sourceBeforeSha256) {
      throw new Error('reviewed bytes changed during copy');
    }
    return {source, copied, sourceBeforeSha256, sourceAfterSha256, copySha256};
  } catch (error) {
    throw blocked('BLOCKED', error.message);
  }
}

export function prepareTools({root, fromRepo, head, readmeAppend, old}) {
  if (typeof isolation.childEnv !== 'function') throw blocked('E2E_ISOLATION_NOT_READY', 'childEnv');
  validateRunRoot(root);
  checkOrdinaryPath(root);
  if (!/^[0-9a-f]{40}$/.test(head) || typeof readmeAppend !== 'string' || !readmeAppend) throw blocked('E2E_TOOL_INPUT');
  const home = path.join(root, 'home');
  const env = {...isolation.childEnv({root, home}), GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(root, 'fixture.gitconfig'), GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'};
  const tar = path.join(system32, 'tar.exe');
  const node = fs.realpathSync(process.execPath);
  for (const executable of [git, tar]) {
    checkOrdinaryPath(executable, {allowHardlinks: true});
    if (!fs.statSync(executable, {throwIfNoEntry: false})?.isFile()) throw blocked('E2E_TOOL_UNAVAILABLE', executable);
  }
  checkOrdinaryPath(node);
  const run = (file, args, cwd) => {
    const program = file === 'git' ? git : file;
    if (![git, tar, node].some(allowed => path.normalize(allowed).toLowerCase() === path.normalize(program).toLowerCase())) {
      throw blocked('E2E_TOOL_COMMAND', program);
    }
    const result = spawnSync(program, args, {cwd, env, encoding: 'utf8', windowsHide: true, timeout: 60_000, maxBuffer: 8 * 1024 * 1024});
    if (result.status !== 0) throw blocked('E2E_TOOL_COMMAND', result.error?.message ?? result.stderr);
    return result.stdout.trim();
  };
  function archive(repo, revision, file, paths) {
    const listing = run('git', ['ls-tree', '-r', revision, '--', ...paths], repo);
    if (!listing || listing.split('\n').some(row => !/^100(?:644|755) blob /.test(row))) throw blocked('E2E_ARCHIVE_ENTRY');
    run('git', ['-c', 'core.autocrlf=false', 'archive', '--format=tar', `--output=${file}`, revision, ...paths], repo);
    return {path: file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex')};
  }
  function extract(name, revision, paths = toolPaths) {
    const dir = path.join(root, name);
    const file = path.join(root, `${name}.tar`);
    fs.mkdirSync(dir);
    archive(fromRepo, revision, file, paths);
    run(tar, ['-xf', file], dir);
    fs.unlinkSync(file);
    return dir;
  }
  const r7bRevision = old.pin.revision;
  if (run('git', ['cat-file', '-t', r7bRevision], fromRepo) !== 'commit') throw blocked('BLOCKED', 'reviewed revision must be a commit');
  const destinations = new Set(old.copies.map(row => row.relative));
  const r7bTool = extract('r7b-tool', r7bRevision, toolPaths.filter(file => !destinations.has(file)));
  const r7bCliCopies = old.copies.map(row => {
    const copied = path.join(r7bTool, row.relative);
    if (!inRoot(r7bTool, copied)) throw blocked('E2E_SPEC_PATH', 'reviewed description destination');
    checkOrdinaryPath(copied);
    fs.mkdirSync(path.dirname(copied), {recursive: true});
    return {...copyReviewedDescription(row, copied), version: row.version};
  });
  const r7bReviewedCli = r7bCliCopies.find(row => row.version === old.pin.cliVersion).copied;
  const tool1 = extract('tool-1', head);
  const tool2 = path.join(root, 'tool-2');
  fs.cpSync(tool1, tool2, {recursive: true});
  const readme = 'stage/terminal-chat/README.md';
  fs.appendFileSync(path.join(tool2, readme), readmeAppend);
  const manifest = 'deploy/candidate-manifest.json';
  run(node, [path.join(tool2, 'deploy/regen-candidate-manifest.mjs')], tool2);
  const original = JSON.parse(fs.readFileSync(path.join(tool1, manifest), 'utf8'));
  const changed = JSON.parse(fs.readFileSync(path.join(tool2, manifest), 'utf8'));
  const delta = [...new Set([...Object.keys(original.files), ...Object.keys(changed.files)])]
    .filter(file => original.files[file] !== changed.files[file]);
  if (original.base !== changed.base || delta.length !== 1 || delta[0] !== 'README.md' || !changed.files['README.md']) {
    throw blocked('E2E_TOOL_MANIFEST', delta.join(', '));
  }
  const source = makeLocalSource({root, fromRepo, commits: [head, {readmeAppend}], run});
  const local = fileURLToPath(source.url);
  if (!inRoot(root, local) || run('git', ['rev-parse', `${source.revisions[1]}:${readme}`], local) !== changed.files['README.md']) {
    throw blocked('E2E_TOOL_SOURCE_MISMATCH');
  }
  const artifactDir = path.join(root, 'artifacts');
  fs.mkdirSync(artifactDir);
  const artifacts = {
    r7b: archive(fromRepo, r7bRevision, path.join(artifactDir, 'r7b-stage.tar'), [source.pluginPath]),
    sha1: archive(local, source.revisions[0], path.join(artifactDir, 'sha1-stage.tar'), [source.pluginPath]),
  };
  return {r7bTool, r7bReviewedCli, r7bCliCopies, oldPin: old.pin, tool1, tool2, source, artifacts, gitPaths: toolPaths};
}

export function worldLayout(env) {
  const tc = path.join(env.root, 'tc');
  const state = path.join(tc, 'state');
  const install = path.join(tc, 'install');
  return {
    home: env.home, config: path.join(env.home, 'config.json'), state, stateRoot: state, install,
    registry: path.join(tc, 'registry'), privateRoot: path.join(tc, 'private'),
    oldRuntime: path.join(state, 'terminal-chat-runtime.json'), legacyManifest: path.join(state, 'backup-manifest.json'),
    settings: path.join(env.root, 'claude', 'settings.json'),
    claudePath: path.join(env.root, 'no-claude', 'claude.exe'), liveDirectoryPlugin: path.join(install, 'provider'),
    legacyHistory: {sourceRoot: path.join(state, 'legacy-snapshot'), archiveParent: path.join(state, 'legacy-archive'), sourceDigest: legacyDigest},
    r7bBackup: path.join(tc, 'backup'), r7bEvidence: path.join(tc, 'evidence-r7b'),
  };
}

export function r7bFixture(env, tools, {nodePath, config, hookSettings}) {
  const {r7bBackup, r7bEvidence, liveDirectoryPlugin, legacyHistory, ...base} = worldLayout(env);
  const [hookPort, httpsPort] = env.reserved;
  const spec = {
    ...base, source: path.join(tools.r7bTool, 'stage/terminal-chat'),
    reviewedCli: tools.r7bReviewedCli, backup: r7bBackup, evidence: r7bEvidence,
    nodePath, paseoInstallRoot: official, claudeMinVersion: '2.1.330', httpsPort,
    rehearsalRoot: env.root, globalHooks: 'remove',
  };
  validateSpecPaths(env, spec, {rehearsal: true});
  if (config?.daemon?.listen !== `127.0.0.1:${env.port}` || config.daemon.relay?.enabled !== false ||
      !Number.isInteger(hookPort) || !Number.isInteger(httpsPort) || new Set([env.port, hookPort, httpsPort]).size !== 3) {
    throw blocked('E2E_R7B_FIXTURE_ENDPOINT');
  }
  const oldRuntime = {registry: spec.registry, url: `ws://127.0.0.1:${env.port}/ws`, hookPort,
    managedEnabled: true, hiddenTerminal: true, claudePath: spec.claudePath};
  const bridge = path.join(spec.install, 'bridge.mjs');
  const generated = hookSettings({port: hookPort, node: nodePath, runtimeFile: spec.oldRuntime}).hooks;
  const hooks = Object.fromEntries(globalHookEvents.map(event => [event, generated[event]]));
  if (!Object.values(hooks).every(groups => groups?.length === 1 && groups[0].hooks?.length === 1)) {
    throw blocked('E2E_R7B_GENERATED_HOOKS');
  }
  const command = hooks.SessionStart[0].hooks[0].command;
  const provider = {extends: 'acp', command: [nodePath, bridge], env: {TERMINAL_CHAT_RUNTIME: spec.oldRuntime}};
  const bystander = {label: 'E2E bystander', extends: 'acp', command: [nodePath, path.join(env.root, 'no-claude', 'bystander.mjs')]};
  const fixtureConfig = {...config,
    daemon: {...config.daemon, mcp: {...config.daemon.mcp, injectIntoAgents: true}},
    agents: {...config.agents, providers: {...config.agents?.providers, 'terminal-claude': provider, 'e2e-bystander': bystander}},
  };
  const files = {
    [bridge]: 'old code\r\n', [spec.oldRuntime]: json(oldRuntime), [spec.settings]: json({hooks}),
    [spec.config]: json(fixtureConfig), [path.join(spec.registry, 'bindings.json')]: json({v: 1, bindings: {}}),
    [spec.legacyManifest]: json({v: 1, status: 'active', targets: [spec.settings, spec.config, spec.oldRuntime], owned: {command, provider}}),
  };
  return {spec, files, setupHistory: {directory: legacyHistory.archiveParent,
    file: path.join(legacyHistory.sourceRoot, 'manifest.json'), text: legacyManifestText}};
}

export function specForRun(world, {operation, run, overrides = {}}) {
  if (!['migrate-plugin', 'update-plugin'].includes(operation) || typeof run !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(run)) {
    throw blocked('E2E_SPEC_RUN');
  }
  const {env, tools, base} = world;
  const {r7bBackup, r7bEvidence, liveDirectoryPlugin, legacyHistory, ...paths} = worldLayout(env);
  const update = operation === 'update-plugin';
  const tool = update ? tools.tool2 : tools.tool1;
  const evidence = path.join(env.root, 'ev', run);
  const backup = path.join(env.root, 'bk', run);
  const spec = {
    ...paths, nodePath: base.nodePath, claudeMinVersion: '2.1.330', paseoInstallRoot: official,
    source: path.join(tool, 'stage/terminal-chat'), reviewedCli: path.join(tool, reviewedCli),
    remote: tools.source.url, pluginPath: tools.source.pluginPath, commit: tools.source.revisions[Number(update)],
    protectedPaths: [paths.registry], rollbackArtifact: update ? tools.artifacts.sha1 : tools.artifacts.r7b,
    ...(!update && {liveDirectoryPlugin, legacyHistory}), ...overrides, operation, evidence, backup,
  };
  validateSpecPaths(env, spec);
  return {spec, file: path.join(env.root, 'specs', run + '.json')};
}

export function migrationSpec(world, options) {
  const {spec, file} = specForRun(world, options);
  validateSpecPaths(world.env, spec, {checkPath: checkOrdinaryPath});
  checkOrdinaryPath(file);
  if ([file, spec.evidence, spec.backup].some(target => fs.lstatSync(target, {throwIfNoEntry: false}))) {
    throw blocked('E2E_SPEC_RUN_EXISTS', options.run);
  }
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.mkdirSync(path.dirname(spec.evidence), {recursive: true});
  fs.mkdirSync(path.dirname(spec.backup), {recursive: true});
  fs.mkdirSync(spec.evidence);
  fs.mkdirSync(spec.backup);
  fs.writeFileSync(file, json(spec), {flag: 'wx'});
  return {spec, file};
}

export async function buildR7bWorld({env, tools, variant = 'default'}) {
  if (variant !== 'default') throw blocked('E2E_WORLD_VARIANT', variant);
  const runtime = env.runtime;
  if (!runtime) throw blocked('E2E_ISOLATION_NOT_READY', 'world runtime');
  const platform = path.join(tools.r7bTool, 'deploy/platform.mjs');
  if (!inRoot(env.root, platform)) throw blocked('E2E_SPEC_PATH', 'r7b TLS dependency');
  checkOrdinaryPath(platform);
  const openssl = /^export const OPENSSL='([^']+)';\r?$/m.exec(fs.readFileSync(platform, 'utf8'))?.[1];
  if (!isAllowedExecutable(openssl)) throw blocked('NEEDS_CONTEXT', `r7b TLS executable is outside the isolation whitelist: ${openssl ?? 'unknown'}`);
  const nodePath = fs.realpathSync(process.execPath);
  const config = await runtime.configure(env);
  const paths = worldLayout(env);
  for (const dir of [paths.state, paths.registry, paths.install, paths.r7bEvidence, path.dirname(paths.claudePath)]) {
    fs.mkdirSync(dir, {recursive: true});
  }
  const generator = path.join(tools.r7bTool, 'stage/terminal-chat/hook-settings.mjs');
  const installedGenerator = path.join(paths.install, 'hook-settings.mjs');
  checkOrdinaryPath(generator);
  checkOrdinaryPath(installedGenerator);
  fs.copyFileSync(generator, installedGenerator, fs.constants.COPYFILE_EXCL);
  let fixture;
  try {
    const {hookSettings} = await import(pathToFileURL(installedGenerator).href);
    fixture = r7bFixture(env, tools, {nodePath, config, hookSettings});
  } finally {
    fs.unlinkSync(installedGenerator);
  }
  validateSpecPaths(env, fixture.spec, {rehearsal: true, checkPath: checkOrdinaryPath});
  for (const [file, bytes] of Object.entries(fixture.files)) {
    if (!inRoot(env.root, file)) throw blocked('E2E_SPEC_PATH', 'r7b fixture');
    checkOrdinaryPath(file);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    const target = file === paths.settings ? file + '.candidate' : file;
    checkOrdinaryPath(target);
    fs.writeFileSync(target, bytes, {flag: file === paths.config ? 'w' : 'wx'});
    if (fs.readFileSync(target, 'utf8') !== bytes) throw blocked('E2E_R7B_READBACK', target);
  }
  const input = path.join(env.root, 'r7b-spec.json');
  fs.writeFileSync(input, json(fixture.spec), {flag: 'wx'});
  await runtime.preProduct(env, fixture.spec, {rehearsal: true});
  const started = Date.now();
  let result;
  let safety;
  try {
    result = await runtime.runChild(env, nodePath,
      [path.join(import.meta.dirname, 'r7b-apply-child.mjs'), env.root, tools.r7bTool, input, tools.oldPin.revision]);
  } finally {
    safety = await runtime.afterProduct(env, started);
  }
  env.r7bEvidence = {product: result.json, spec: fixture.spec, safety};
  if (result.status !== 0 || result.json?.apply?.ok !== true) {
    const code = result.json?.error?.code ?? result.json?.preflight?.blockers?.[0] ?? 'E2E_R7B_REHEARSAL';
    const error = blocked(String(code).startsWith('CLI_PIN') ? 'NEEDS_CONTEXT' : 'E2E_R7B_REHEARSAL', String(code));
    error.result = result;
    throw error;
  }
  await runtime.startDaemon(env, {configure: false});
  const observed = await runtime.inspectDaemon(env);
  if (observed.state !== 'running' || observed.plugin?.status !== 'running' || observed.plugin?.enabled !== true ||
    observed.plugin.installation?.identity?.kind !== 'directory' ||
    path.relative(paths.liveDirectoryPlugin, observed.plugin.path) !== '' ||
    path.relative(paths.liveDirectoryPlugin, observed.plugin.installation.identity.path) !== '') {
    throw blocked('E2E_R7B_DIRECTORY_PLUGIN');
  }
  fs.mkdirSync(fixture.setupHistory.directory, {recursive: true});
  fs.mkdirSync(path.dirname(fixture.setupHistory.file), {recursive: true});
  fs.writeFileSync(fixture.setupHistory.file, fixture.setupHistory.text, {flag: 'wx'});
  const {spec: {paseoInstallRoot, claudeMinVersion}} = fixture;
  const fixtureLegacyDigest = createHash('sha256').update(fixture.files[paths.legacyManifest]).digest('hex');
  const world = {env, tools, runtime, paths, startedAt: started, fixtureLegacyDigest, ports: {daemon: env.port, hook: env.reserved[0], https: env.reserved[1]},
    base: {...paths, nodePath, paseoInstallRoot, claudeMinVersion}, fixtureEvidence: env.r7bEvidence};
  world.volatile = await volatileFiles(world);
  env.volatileFiles = world.volatile;
  world.p0 = await snapshotWorld(world, {label: 'P0'});
  const privatePrefix = path.relative(env.root, paths.privateRoot).replaceAll('\\', '/') + '/';
  world.privateFiles = Object.fromEntries(Object.entries(captureWorldEntries(world)).filter(([file]) =>
    file.startsWith(privatePrefix) && !file.endsWith('/')));
  return world;
}
