import assert from 'node:assert/strict';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {createHash, randomInt, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {availablePorts, protectedPorts} from './isolated-env-ext.mjs';
import {cmd, git as gitExe, node as nodeExe, powershell, system32, windows} from './windows-runtime.mjs';

const scriptFile = fileURLToPath(import.meta.url);
const repo = path.resolve(import.meta.dirname, '../..');
const pluginId = 'terminal-claude-provider';
const pluginPath = 'stage/terminal-chat';
const playwrightFile = 'D:/CCSwitch/claude/kala-platform/readonly-browser/node_modules/playwright/index.mjs';
const pluginUrl = (port, serverId) => `http://127.0.0.1:${port}/settings/hosts/${serverId}/plugins/${pluginId}/terminal-claude-settings`;
const pluginsUrl = (port, serverId) => `http://127.0.0.1:${port}/settings/hosts/${serverId}/plugins`;

const screenshots = [
  'overview-light-1280x800.png',
  'cleanup-tab-light-1280x800.png',
  'cleanup-preview-light-1280x800.png',
  'cleanup-confirm-light-1280x800.png',
  'cleanup-result-light-1280x800.png',
  'sessions-light-1280x800.png',
  'settings-light-1280x800.png',
  'versions-light-1280x800.png',
  'help-modal-light-1280x800.png',
  'plugin-entry-light-1280x800.png',
  'plugin-entry-icon-light-1280x800.png',
  'admin-header-icon-light-1280x800.png',
  'overview-light-390x844.png',
  'overview-dark-1280x800.png',
  'cleanup-tab-dark-1280x800.png',
  'cleanup-preview-dark-1280x800.png',
  'cleanup-confirm-dark-1280x800.png',
  'cleanup-result-dark-1280x800.png',
  'sessions-dark-1280x800.png',
  'settings-dark-1280x800.png',
  'versions-dark-1280x800.png',
  'help-modal-dark-1280x800.png',
  'plugin-entry-dark-1280x800.png',
  'plugin-entry-icon-dark-1280x800.png',
  'admin-header-icon-dark-1280x800.png',
  'overview-dark-390x844.png',
];

export function parseCliArgs(argv) {
  let hostRoot = null;
  let outDir = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--host-root') hostRoot = argv[++i];
    else if (argv[i] === '--out-dir') outDir = argv[++i];
    else throw new Error('Unknown argument: ' + argv[i]);
  }
  if (!hostRoot || !outDir) throw new Error('Required arguments: --host-root <abs path> --out-dir <abs path>');
  if (!path.isAbsolute(hostRoot)) throw new Error('--host-root must be an absolute path');
  if (!path.isAbsolute(outDir)) throw new Error('--out-dir must be an absolute path');
  return {hostRoot: path.resolve(hostRoot), outDir: path.resolve(outDir)};
}

export function guardError(target) {
  return Object.assign(new Error('SC1_CONNECTION_GUARD ' + target), {code: 'SC1_CONNECTION_GUARD', target});
}

export function assertIsolatedTarget(raw, port) {
  assert(Number.isInteger(port) && port >= 20000 && port <= 29999, 'isolated port');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw guardError(raw);
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)) return {protocol: url.protocol, hostname: url.hostname, port: null};
  const hostname = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const actual = Number(url.port || ((url.protocol === 'https:' || url.protocol === 'wss:') ? 443 : 80));
  if (!['127.0.0.1', 'localhost', '::1'].includes(hostname) || actual !== port) throw guardError(raw);
  return {protocol: url.protocol, hostname, port: actual};
}

export function assertNoForeignTargets(urls, port) {
  for (const url of urls) assertIsolatedTarget(url, port);
  return urls;
}

export function targetOrigin(raw, port) {
  const checked = assertIsolatedTarget(raw, port);
  if (!checked.port) return checked.protocol;
  return `${checked.protocol}//${checked.hostname}:${checked.port}`;
}

export async function runWithCleanup({create, start = async () => {}, capture, stop = async () => {}, destroy}) {
  let resource;
  let result;
  let failure;
  try {
    resource = await create();
    await start(resource);
    result = await capture(resource);
  } catch (error) {
    failure = error;
  }
  const cleanupErrors = [];
  if (resource) {
    try {
      await stop(resource);
    } catch (error) {
      cleanupErrors.push(error);
    }
    try {
      await destroy(resource);
    } catch (error) {
      cleanupErrors.push(error);
    }
  }
  if (failure) {
    failure.cleanupErrors = cleanupErrors;
    throw failure;
  }
  if (cleanupErrors.length) throw cleanupErrors[0];
  return result;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const pending = file + '.pending';
  fs.writeFileSync(pending, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(pending, file);
}

function fileDigest(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function psJson(script, env = process.env) {
  const encoded = Buffer.from("$ErrorActionPreference='Stop'\n[Console]::OutputEncoding=[Text.Encoding]::UTF8\n" + script, 'utf16le');
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded.toString('base64')], {
    env, encoding: 'utf8', windowsHide: true, timeout: 30000, maxBuffer: 8 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return JSON.parse(result.stdout);
}

function snapshotSystem() {
  return psJson(`
$listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  @{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess }
})
$processes = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name,ExecutablePath,CommandLine | ForEach-Object {
  $createdAt = if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { $null }
  @{ pid = $_.ProcessId; parent = $_.ParentProcessId; createdAt = $createdAt; name = $_.Name; executable = $_.ExecutablePath; command = $_.CommandLine }
})
ConvertTo-Json -Compress @{ listeners = $listeners; processes = $processes } -Depth 4
`);
}

function hostFingerprint(hostRoot) {
  const exe = path.join(hostRoot, 'Paseo.exe');
  const asar = path.join(hostRoot, 'resources', 'app.asar');
  const runner = path.join(hostRoot, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  const appDistIndex = path.join(hostRoot, 'resources', 'app-dist', 'index.html');
  for (const file of [exe, asar, runner, appDistIndex]) assert(fs.existsSync(file), 'Missing host file: ' + file);
  const escaped = exe.replace(/'/g, "''");
  const version = psJson(`$vi = (Get-Item -LiteralPath '${escaped}').VersionInfo; @{ fileVersion = $vi.FileVersion; productVersion = $vi.ProductVersion } | ConvertTo-Json -Compress`);
  return {
    root: hostRoot,
    paseoExe: {size: fs.statSync(exe).size, sha256: fileDigest(exe), fileVersion: version.fileVersion, productVersion: version.productVersion},
    appAsar: {size: fs.statSync(asar).size, sha256: fileDigest(asar)},
    runner: {size: fs.statSync(runner).size, sha256: fileDigest(runner)},
    appDistIndex: {size: fs.statSync(appDistIndex).size, sha256: fileDigest(appDistIndex)},
  };
}

function copyHost(sourceHost, targetHost) {
  fs.mkdirSync(targetHost, {recursive: true});
  const result = spawnSync(path.join(system32, 'robocopy.exe'), [sourceHost, targetHost, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/MT:8'], {
    encoding: 'utf8', windowsHide: true, timeout: 300000,
  });
  assert(result.status !== null && result.status <= 7, `robocopy failed (${result.status}): ${result.stdout} ${result.stderr}`);
}

function buildIsolatedEnv(root) {
  const profile = path.join(root, 'profile');
  const local = path.join(profile, 'Local');
  const roaming = path.join(profile, 'Roaming');
  const temp = path.join(profile, 'Temp');
  const bin = path.join(profile, 'bin');
  const psCache = path.join(profile, 'harness', 'ps-cache', 'ModuleAnalysisCache');
  for (const dir of [profile, local, roaming, temp, bin, path.dirname(psCache)]) fs.mkdirSync(dir, {recursive: true});
  const copiedNode = path.join(bin, 'node.exe');
  if (!fs.existsSync(copiedNode)) fs.copyFileSync(nodeExe, copiedNode);
  const gitconfig = path.join(profile, '.gitconfig');
  if (!fs.existsSync(gitconfig)) {
    fs.writeFileSync(gitconfig, '[protocol]\n\tallow = never\n[protocol "file"]\n\tallow = always\n[core]\n\tautocrlf = false\n\tlongpaths = true\n');
  }
  const env = {
    SystemRoot: windows, windir: windows, ComSpec: cmd, SystemDrive: path.parse(windows).root.slice(0, 2),
    PATH: [system32, windows, path.dirname(powershell), path.dirname(gitExe), bin].join(path.delimiter),
    USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp,
    PSModuleAnalysisCachePath: psCache,
  };
  for (const key of ['PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}

function cmdArg(arg) {
  assert(typeof arg === 'string' && !/[%!&|<>^\r\n\0]/.test(arg), 'Unsafe cmd argument');
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&') + '"';
}

function invokeCli(ctx, args, timeoutMs = 120000) {
  const paseoCmd = path.join(ctx.hostCopy, 'resources', 'bin', 'paseo.cmd');
  assert(fs.existsSync(paseoCmd), 'Missing copied paseo.cmd');
  assert(path.resolve(paseoCmd).toLowerCase().startsWith(path.resolve(ctx.workRoot).toLowerCase() + '\\'), 'CLI must run from copied host');
  const argv = [...args, '--home', ctx.home];
  const command = '"' + [paseoCmd, ...argv].map(cmdArg).join(' ') + '"';
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, ['/d', '/v:off', '/s', '/c', command], {
      cwd: ctx.workRoot, env: ctx.childEnv, windowsHide: true, windowsVerbatimArguments: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`paseo cli timed out (${timeoutMs}ms): ${args.join(' ')}`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', status => {
      clearTimeout(timer);
      let json = null;
      try { json = JSON.parse(stdout); } catch {}
      resolve({status, stdout, stderr, json});
    });
  });
}

async function command(ctx, args, timeoutMs = 120000) {
  const result = await invokeCli(ctx, [...args, '--json'], timeoutMs);
  assert.equal(result.status, 0, args.join(' ') + ': ' + (result.stderr || result.stdout));
  assert.notEqual(result.json, null, args.join(' ') + ' returned no JSON');
  return result.json;
}

async function pluginRow(ctx) {
  const list = await command(ctx, ['plugin', 'ls']);
  return list.find(item => item.id === pluginId);
}

function buildLocalGitSource(ctx, revision) {
  const sourceTree = path.join(ctx.workRoot, 'source-tree');
  const archive = path.join(ctx.workRoot, 'source.tar');
  const gitEnv = {
    ...ctx.childEnv,
    GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: path.join(ctx.workRoot, 'fixture.gitconfig'), GIT_TERMINAL_PROMPT: '0',
  };
  const run = (exe, args, cwd) => {
    const res = spawnSync(exe, args, {cwd, env: gitEnv, encoding: 'utf8', windowsHide: true, timeout: 60000});
    assert.equal(res.status, 0, `${exe} ${args.join(' ')}: ${res.stderr}`);
    return res.stdout.trim();
  };
  fs.mkdirSync(sourceTree, {recursive: true});
  run(gitExe, ['archive', '--format=tar', '--output=' + archive, revision, pluginPath], repo);
  run(path.join(system32, 'tar.exe'), ['-xf', archive], sourceTree);
  const repository = path.join(ctx.workRoot, 'source-repo');
  fs.mkdirSync(path.join(repository, 'stage'), {recursive: true});
  fs.cpSync(path.join(sourceTree, pluginPath), path.join(repository, pluginPath), {recursive: true});
  const git = args => run(gitExe, ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(ctx.workRoot, 'hooks'), ...args], repository);
  git(['init', '--initial-branch=main']);
  git(['add', '--force', '--', pluginPath]);
  git(['-c', 'user.name=SC1 fixture', '-c', 'user.email=sc1@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'Import terminal-chat from ' + revision]);
  const sha1 = git(['rev-parse', 'HEAD']);
  fs.appendFileSync(path.join(repository, pluginPath, 'README.md'), '\nSC1 screenshot fixture.\n');
  git(['add', '--force', '--', pluginPath]);
  git(['-c', 'user.name=SC1 fixture', '-c', 'user.email=sc1@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', 'Add local smoke update marker']);
  const sha2 = git(['rev-parse', 'HEAD']);
  return {url: pathToFileURL(repository).href, revisions: [sha1, sha2], pluginPath};
}

export function writeFixtures(env, pluginRoot, commit) {
  const stateRoot = path.join(env.root, 'state');
  const registry = path.join(stateRoot, 'registry');
  const privateRoot = path.join(stateRoot, 'private');
  const claudeDir = path.join(env.root, 'no-claude');
  const agentsRoot = path.join(env.home, 'agents');
  for (const dir of [registry, privateRoot, path.join(registry, 'managed'), claudeDir, agentsRoot]) fs.mkdirSync(dir, {recursive: true});
  const claudePath = path.join(claudeDir, 'claude.exe');
  fs.writeFileSync(claudePath, '');
  writeJson(path.join(claudeDir, 'package.json'), {name: '@anthropic-ai/claude-code', version: '2.0.1'});
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  writeJson(runtimeFile, {
    registry,
    claudePath,
    claudeMinVersion: '1.0.0',
    paseoInstallRoot: env.hostCopy,
    nativeMcpPrivateRoot: privateRoot,
  });
  const companion = path.join(registry, 'terminal-chat-protected-roots.json');
  writeJson(companion, {kind: 'terminal-chat-protected-roots', runtimeFile, pluginRoot, stateRoot});
  fs.writeFileSync(path.join(pluginRoot, 'server', 'trusted-roots-location.ts'),
    `export const description = ${JSON.stringify(companion)};\n`);
  const rows = [
    {id: 'terminal-sc1-old-1', title: '旧会话：核对安装日志', cwd: 'D:\\Projects\\legacy-check', startedAt: '2026-11-18T09:24:00.000Z'},
    {id: 'terminal-sc1-old-2', title: '旧会话：迁移前的示例项目', cwd: 'D:\\Projects\\archive', startedAt: '2026-11-19T15:05:00.000Z'},
    {id: 'terminal-sc1-old-3', title: '旧会话：升级前的回归检查', cwd: 'D:\\Projects\\regression', startedAt: '2026-11-20T02:40:00.000Z'},
  ];
  for (const row of rows) {
    writeJson(path.join(registry, 'managed', row.id + '.json'), {
      v: 1,
      acpSessionId: row.id,
      agentId: 'agent-' + row.id,
      state: 'running',
      title: row.title,
      cwd: row.cwd,
      startedAt: row.startedAt,
    });
  }
  writeJson(path.join(registry, 'bindings.json'), {v: 1, bindings: {}});
  writeJson(path.join(stateRoot, 'terminal-chat-maintenance.json'), {v: 1, kind: 'terminal-chat-maintenance', marker: 'sc1-fixture'});
  const markerSha256 = fileDigest(path.join(stateRoot, 'terminal-chat-maintenance.json'));
  writeJson(path.join(stateRoot, 'terminal-chat-activation.json'), {
    v: 1,
    kind: 'terminal-chat-activation',
    home: env.home,
    registry,
    installPath: pluginRoot,
    commit,
    committedAt: Date.parse('2026-11-20T08:30:00.000Z'),
    operation: 'migrate-plugin',
    markerSha256,
  });
  const lock = path.join(registry, 'coordinator.lock');
  writeJson(lock, {pid: process.pid, token: 'sc1-' + randomUUID(), startedAt: new Date().toISOString()});
  const timer = setInterval(() => {
    try {
      const now = new Date();
      fs.utimesSync(lock, now, now);
    } catch {}
  }, 4000);
  timer.unref();
  return {stateRoot, registry, runtimeFile, lock, timer};
}

function emptyRegistryIndex() {
  return {
    schemaVersion: 1,
    registry: {name: 'Isolated offline registry', url: 'http://127.0.0.1:9'},
    categories: [],
    plugins: [],
    featured: [],
    generatedAt: new Date().toISOString(),
  };
}

function answerRegistryRequest(text) {
  let message;
  try {
    message = JSON.parse(text);
  } catch {
    return null;
  }
  if (message?.type !== 'session' || message.message?.type !== 'plugin.registry.list.request') return null;
  return JSON.stringify({type: 'session', message: {type: 'plugin.registry.list.response', payload: {
    requestId: message.message.requestId,
    index: emptyRegistryIndex(),
  }}});
}

async function installGuard(context, page, port, evidence) {
  await context.route('**/*', async route => {
    const url = route.request().url();
    try {
      assertIsolatedTarget(url, port);
    } catch {
      evidence.violations.push(url);
      await route.abort('blockedbyclient');
      return;
    }
    evidence.http.push(url);
    await route.continue();
  });
  await page.routeWebSocket('**/ws', socket => {
    try {
      assertIsolatedTarget(socket.url(), port);
    } catch {
      evidence.violations.push(socket.url());
      socket.close();
      return;
    }
    evidence.websockets.push(socket.url());
    const server = socket.connectToServer();
    socket.onMessage(message => {
      const text = typeof message === 'string' ? message : message.toString('utf8');
      const answer = answerRegistryRequest(text);
      if (answer) {
        evidence.registryRequests += 1;
        socket.send(answer);
        return;
      }
      server.send(message);
    });
    server.onMessage(message => socket.send(message));
    socket.onClose(() => server.close());
  });
}

function guardClean(evidence) {
  assert.equal(evidence.violations.length, 0, 'connection guard blocked: ' + evidence.violations.join(', '));
  assertNoForeignTargets(evidence.http, evidence.port);
  assertNoForeignTargets(evidence.websockets, evidence.port);
}

async function waitForPluginScreen(page, url) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.goto(url, {waitUntil: 'domcontentloaded', timeout: 60000});
    await page.waitForTimeout(4000);
    const skip = page.getByText('跳过设置', {exact: true});
    if (await skip.count()) {
      await skip.first().click();
      await page.waitForTimeout(2500);
      continue;
    }
    const tabs = page.getByRole('tab', {name: '概览', exact: true});
    if (await tabs.count()) return;
    await page.waitForTimeout(4000);
  }
  const text = await page.locator('body').innerText();
  throw new Error('plugin settings screen did not render: ' + text.slice(0, 300).replace(/\s+/g, ' '));
}

async function capturePage(page, shotDir, file) {
  const full = path.join(shotDir, file);
  await page.screenshot({path: full, fullPage: false});
  return {file, sha256: fileDigest(full)};
}

async function clickTab(page, name, expect) {
  await page.getByRole('tab', {name, exact: true}).click();
  if (expect) await page.getByText(expect, {exact: false}).first().waitFor({timeout: 30000});
  await page.waitForTimeout(600);
}

async function captureTheme(page, {port, serverId, theme, width, height, evidence, root, shotDir}) {
  writeJson(path.join(root, 'state', 'registry', 'intents', `sc1-${theme}.json`), {});
  const suffix = `${theme}-${width}x${height}.png`;
  await page.setViewportSize({width, height});
  await page.emulateMedia({colorScheme: theme});
  await waitForPluginScreen(page, pluginUrl(port, serverId));
  const recheck = page.getByRole('button', {name: '重新检查', exact: true});
  if (await recheck.count()) {
    await recheck.first().click();
    await page.getByText('去清理', {exact: false}).first().waitFor({timeout: 30000});
    await page.waitForTimeout(400);
  }
  guardClean(evidence);
  const shots = [];
  shots.push(await capturePage(page, shotDir, `overview-${suffix}`));
  guardClean(evidence);
  await page.getByRole('tab', {name: /清理/}).click();
  await page.getByText('要清理的记录', {exact: true}).waitFor({timeout: 30000});
  shots.push(await capturePage(page, shotDir, `cleanup-tab-${suffix}`));
  await page.getByRole('button', {name: '先看会改哪些'}).click();
  await page.getByText('会删除', {exact: false}).first().waitFor({timeout: 30000});
  shots.push(await capturePage(page, shotDir, `cleanup-preview-${suffix}`));
  await page.getByRole('button', {name: /清理选中的/}).click();
  await page.getByText(/清理前会自动备份/).waitFor({timeout: 30000});
  await page.waitForTimeout(600);
  shots.push(await capturePage(page, shotDir, `cleanup-confirm-${suffix}`));
  await page.getByRole('button', {name: '清理', exact: true}).click();
  await page.getByText(/已清理 .+ 项/).waitFor({timeout: 30000});
  shots.push(await capturePage(page, shotDir, `cleanup-result-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '会话', '留下的旧记录');
  shots.push(await capturePage(page, shotDir, `sessions-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '设置', '终端窗口');
  shots.push(await capturePage(page, shotDir, `settings-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '版本与备份', '当前版本');
  shots.push(await capturePage(page, shotDir, `versions-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '概览', '查看办法');
  await page.getByText('查看办法', {exact: true}).first().click();
  const modalBody = page.getByText('去版本与备份', {exact: false});
  await modalBody.first().waitFor({timeout: 30000});
  await page.waitForTimeout(800);
  shots.push(await capturePage(page, shotDir, `help-modal-${suffix}`));
  guardClean(evidence);
  const close = page.getByText('知道了', {exact: true});
  if (await close.count()) await close.first().click();
  await page.waitForTimeout(1000);
  await page.goto(pluginsUrl(port, serverId), {waitUntil: 'domcontentloaded', timeout: 60000});
  await page.getByText('已安装', {exact: false}).first().waitFor({timeout: 30000});
  await page.getByText('终端 Claude', {exact: true}).first().waitFor({timeout: 30000});
  shots.push(await capturePage(page, shotDir, `plugin-entry-${suffix}`));
  const cards = page.getByRole('button', {name: '终端 Claude', exact: true});
  const count = await cards.count();
  if (!count) throw new Error('plugin entry button not found');
  const card = cards.nth(count - 1);
  const box = await card.boundingBox();
  if (!box) throw new Error('plugin entry has no box');
  await page.screenshot({path: path.join(shotDir, `plugin-entry-icon-${suffix}`),
    clip: {x: Math.max(0, box.x + 6), y: Math.max(0, box.y + 8), width: 64, height: 64}});
  shots.push({file: `plugin-entry-icon-${suffix}`, sha256: fileDigest(path.join(shotDir, `plugin-entry-icon-${suffix}`))});
  await page.goto(pluginUrl(port, serverId), {waitUntil: 'domcontentloaded', timeout: 60000});
  await page.getByRole('tab', {name: '概览', exact: true}).waitFor({timeout: 30000});
  const icon = page.locator('img[alt="终端 Claude"]').first();
  const iconBox = await icon.boundingBox();
  if (!iconBox) throw new Error('admin header icon has no box');
  await page.screenshot({path: path.join(shotDir, `admin-header-icon-${suffix}`),
    clip: {x: Math.max(0, iconBox.x - 6), y: Math.max(0, iconBox.y - 6), width: iconBox.width + 12, height: iconBox.height + 12}});
  shots.push({file: `admin-header-icon-${suffix}`, sha256: fileDigest(path.join(shotDir, `admin-header-icon-${suffix}`))});
  guardClean(evidence);
  return shots;
}

async function stopOwnedProcesses(workRoot) {
  const normWork = path.resolve(workRoot).toLowerCase();
  const snap = snapshotSystem();
  const owned = snap.processes.filter(item => {
    const exe = (item.executable ?? '').toLowerCase();
    const cmdLine = (item.command ?? '').toLowerCase();
    return (exe.startsWith(normWork + '\\') || cmdLine.includes(normWork)) && item.pid !== process.pid;
  });
  for (const proc of owned) {
    try { process.kill(proc.pid, 'SIGTERM'); } catch {}
  }
  if (owned.length) {
    await delay(1000);
    const after = snapshotSystem();
    for (const proc of owned) {
      if (after.processes.some(item => item.pid === proc.pid && item.createdAt === proc.createdAt)) {
        try { process.kill(proc.pid, 'SIGKILL'); } catch {}
      }
    }
    await delay(500);
  }
  return owned.map(item => ({pid: item.pid, name: item.name, executable: item.executable}));
}

async function main() {
  assert.equal(process.platform, 'win32');
  const {hostRoot: sourceHost, outDir} = parseCliArgs(process.argv.slice(2));
  const shotDir = path.join(outDir, 'shots');
  const evidenceDir = path.join(outDir, 'isolation');
  const runFile = path.join(outDir, 'ui-screenshot-run.json');
  fs.mkdirSync(shotDir, {recursive: true});
  fs.mkdirSync(evidenceDir, {recursive: true});

  const workRoot = path.join(outDir, 'w-' + randomUUID().slice(0, 6));
  const hostCopy = path.join(workRoot, 'host');
  const home = path.join(workRoot, 'home');
  const sourceFingerprint = hostFingerprint(sourceHost);
  const beforeSnap = snapshotSystem();
  const prodListenersBefore = beforeSnap.listeners.filter(row => protectedPorts.includes(row.port)).sort((a, b) => a.port - b.port || a.pid - b.pid);
  const freePorts = availablePorts(beforeSnap.listeners);
  assert(freePorts.length > 0, 'No free isolation TCP port');
  const port = freePorts[randomInt(freePorts.length)];

  const startedAt = new Date().toISOString();
  const evidence = {port, http: [], websockets: [], violations: [], registryRequests: 0};
  let copyFingerprint = null;
  let daemonInfo = null;
  let serverId = null;
  let commit = null;
  let shots = [];
  let failure;
  let browser;
  let fixtureTimer;
  let stopStatus = null;
  let forcedKilled = [];

  try {
    await runWithCleanup({
      create: async () => {
        fs.mkdirSync(home, {recursive: true});
        copyHost(sourceHost, hostCopy);
        copyFingerprint = hostFingerprint(hostCopy);
        assert.equal(copyFingerprint.paseoExe.sha256, sourceFingerprint.paseoExe.sha256, 'copied Paseo.exe digest mismatch');
        assert.equal(copyFingerprint.appAsar.sha256, sourceFingerprint.appAsar.sha256, 'copied app.asar digest mismatch');
        assert.equal(copyFingerprint.runner.sha256, sourceFingerprint.runner.sha256, 'copied runner digest mismatch');
        assert.equal(copyFingerprint.appDistIndex.sha256, sourceFingerprint.appDistIndex.sha256, 'copied app-dist digest mismatch');
        const childEnv = buildIsolatedEnv(workRoot);
        return {root: workRoot, workRoot, hostCopy, home, port, childEnv};
      },
      start: async ctx => {
        const providers = Object.fromEntries([
          'claude', 'codex', 'copilot', 'opencode', 'pi', 'omp', 'antigravity', 'fx', 'hoplite', 'muse',
        ].map(id => [id, {enabled: false}]));
        for (const [key, value] of [
          ['daemon.listen', `127.0.0.1:${port}`],
          ['daemon.relay.enabled', false],
          ['daemon.usage.enabled', false],
          ['features.dictation.enabled', false],
          ['features.voiceMode.enabled', false],
          ['agents.resumeOnStartup', false],
          ['agents.providers', providers],
          ['pluginsEnabled', true],
          ['features.webUi.enabled', true],
          ['features.webUi.distDir', path.join(ctx.hostCopy, 'resources', 'app-dist')],
        ]) {
          await command(ctx, ['daemon', 'config', 'set', key, typeof value === 'string' ? value : JSON.stringify(value)]);
        }
        const started = await command(ctx, ['daemon', 'start', '--timeout', '45'], 90000);
        assert.equal(started.action, 'started', 'daemon did not start');
        const status = await command(ctx, ['daemon', 'status'], 60000);
        assert.equal(status.connectedDaemon, 'reachable');
        assert.equal(status.desktopManaged, false);
        assert.equal(status.listen, `127.0.0.1:${port}`);
        assert.equal(path.resolve(status.home).toLowerCase(), path.resolve(ctx.home).toLowerCase());
        const liveSnap = snapshotSystem();
        const daemonProc = liveSnap.processes.find(item => item.pid === status.pid);
        assert(daemonProc?.executable, 'Cannot inspect daemon executable path');
        assert(path.resolve(daemonProc.executable).toLowerCase().startsWith(path.resolve(ctx.hostCopy).toLowerCase() + '\\'),
          'Daemon must execute from copied host');
        daemonInfo = {pid: status.pid, executable: daemonProc.executable, listen: status.listen, home: status.home};

        const head = execFileSync(gitExe, ['rev-parse', 'HEAD'], {cwd: repo, encoding: 'utf8'}).trim();
        const source = buildLocalGitSource(ctx, head);
        const install = await invokeCli(ctx, ['plugin', 'install', source.url, '--path', source.pluginPath, '--ref', source.revisions[0]], 310000);
        assert.equal(install.status, 0, install.stderr || install.stdout);
        let row = await pluginRow(ctx);
        assert.equal(row?.status, 'running', 'plugin is not running after install');
        const fixtures = writeFixtures(ctx, row.path, row.installation.currentRevision);
        fixtureTimer = fixtures.timer;
        await command(ctx, ['plugin', 'disable', pluginId]);
        await command(ctx, ['plugin', 'enable', pluginId]);
        row = await pluginRow(ctx);
        assert.equal(row?.status, 'running', 'plugin is not running after reload');
        serverId = status.serverId ?? fs.readFileSync(path.join(ctx.home, 'server-id'), 'utf8').trim();
        commit = row.installation.currentRevision;
      },
      capture: async ctx => {
        const {chromium} = await import(pathToFileURL(playwrightFile).href);
        browser = await chromium.launch({channel: 'msedge', headless: true,
          args: ['--host-resolver-rules=MAP localhost 127.0.0.1', '--no-proxy-server']});
        const context = await browser.newContext({viewport: {width: 1280, height: 800}, colorScheme: 'light'});
        await context.addInitScript(() => {
          const Native = window.WebSocket;
          const rewrite = value => typeof value === 'string' && value.startsWith('ws://localhost:') ? value.replace('ws://localhost:', 'ws://127.0.0.1:') : value;
          function Patched(url, protocols) { return new Native(rewrite(url), protocols); }
          Patched.prototype = Native.prototype;
          for (const key of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Object.defineProperty(Patched, key, {value: Native[key]});
          window.WebSocket = Patched;
          const nativeFetch = window.fetch;
          if (nativeFetch) window.fetch = (input, init) => {
            const rewriteHttp = value => typeof value === 'string' && value.startsWith('http://localhost:') ? value.replace('http://localhost:', 'http://127.0.0.1:') : value;
            return nativeFetch(typeof input === 'string' ? rewriteHttp(input) : input, init);
          };
        });
        const page = await context.newPage();
        page.setDefaultTimeout(30000);
        await installGuard(context, page, port, evidence);
        shots.push(...await captureTheme(page, {port, serverId, theme: 'light', width: 1280, height: 800, evidence, root: ctx.workRoot, shotDir}));
        shots.push(...await captureTheme(page, {port, serverId, theme: 'dark', width: 1280, height: 800, evidence, root: ctx.workRoot, shotDir}));
        await page.setViewportSize({width: 390, height: 844});
        await page.emulateMedia({colorScheme: 'light'});
        await waitForPluginScreen(page, pluginUrl(port, serverId));
        shots.push(await capturePage(page, shotDir, 'overview-light-390x844.png'));
        guardClean(evidence);
        await page.emulateMedia({colorScheme: 'dark'});
        await waitForPluginScreen(page, pluginUrl(port, serverId));
        shots.push(await capturePage(page, shotDir, 'overview-dark-390x844.png'));
        guardClean(evidence);
      },
      stop: async ctx => {
        if (fixtureTimer) { clearInterval(fixtureTimer); fixtureTimer = null; }
        if (browser) { await browser.close().catch(() => {}); browser = null; }
        if (fs.existsSync(path.join(ctx.home, 'paseo.pid'))) {
          const stopped = await invokeCli(ctx, ['daemon', 'stop', '--json', '--timeout', '15'], 30000);
          stopStatus = stopped.status;
          await delay(1500);
        }
        forcedKilled = await stopOwnedProcesses(ctx.workRoot);
        const daemonLog = path.join(ctx.home, 'daemon.log');
        if (fs.existsSync(daemonLog)) fs.copyFileSync(daemonLog, path.join(evidenceDir, 'daemon.log'));
      },
      destroy: async ctx => {
        if (fs.existsSync(ctx.workRoot)) fs.rmSync(ctx.workRoot, {recursive: true, force: true, maxRetries: 5, retryDelay: 500});
      },
    });
  } catch (error) {
    failure = error;
  }

  const afterSnap = snapshotSystem();
  const prodListenersAfter = afterSnap.listeners.filter(row => protectedPorts.includes(row.port)).sort((a, b) => a.port - b.port || a.pid - b.pid);
  const isolatedPortStillListening = afterSnap.listeners.some(row => row.port === port);
  const normWork = path.resolve(workRoot).toLowerCase();
  const remainingOwnedProcesses = afterSnap.processes.filter(item => {
    const exe = (item.executable ?? '').toLowerCase();
    const cmdLine = (item.command ?? '').toLowerCase();
    return (exe.startsWith(normWork + '\\') || cmdLine.includes(normWork)) && item.pid !== process.pid;
  });
  const rootExists = fs.existsSync(workRoot);
  const run = {
    startedAt,
    finishedAt: new Date().toISOString(),
    sourceFingerprint,
    copyFingerprint,
    digestVerifiedAfterCopy: Boolean(copyFingerprint &&
      copyFingerprint.paseoExe.sha256 === sourceFingerprint.paseoExe.sha256 &&
      copyFingerprint.appAsar.sha256 === sourceFingerprint.appAsar.sha256 &&
      copyFingerprint.runner.sha256 === sourceFingerprint.runner.sha256 &&
      copyFingerprint.appDistIndex.sha256 === sourceFingerprint.appDistIndex.sha256),
    root: workRoot,
    port,
    serverId,
    commit,
    daemonInfo,
    shots,
    guard: {
      httpTargets: [...new Set(evidence.http.map(url => targetOrigin(url, port)))],
      websocketTargets: [...new Set(evidence.websockets.map(url => targetOrigin(url, port)))],
      blocked: evidence.violations,
      registryRequests: evidence.registryRequests,
    },
    cleanup: {
      daemonStopStatus: stopStatus,
      forcedKilled,
      rootExists,
      isolatedPortStillListening,
      remainingOwnedProcesses,
      protectedListenersUnchanged: JSON.stringify(prodListenersBefore) === JSON.stringify(prodListenersAfter),
    },
    error: failure ? {message: failure.message, code: failure.code ?? null, cleanup: (failure.cleanupErrors ?? []).map(item => item.message)} : null,
  };
  writeJson(runFile, run);
  const missing = screenshots.filter(name => !fs.existsSync(path.join(shotDir, name)));
  if (failure) throw failure;
  if (rootExists) throw new Error('isolated root remains after cleanup: ' + workRoot);
  if (isolatedPortStillListening) throw new Error('isolated port still listening: ' + port);
  if (remainingOwnedProcesses.length) throw new Error('remaining owned processes: ' + remainingOwnedProcesses.length);
  if (missing.length) throw new Error('missing screenshots: ' + missing.join(', '));
  console.log(JSON.stringify({
    ok: true, root: workRoot, port, serverId, daemonExecutable: daemonInfo.executable,
    shots: shots.length, httpTargets: run.guard.httpTargets, websocketTargets: run.guard.websocketTargets,
    registryRequests: evidence.registryRequests, rootExists, isolatedPortStillListening,
    remainingOwnedProcesses: remainingOwnedProcesses.length,
    protectedListenersUnchanged: run.cleanup.protectedListenersUnchanged,
  }));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(scriptFile).href) {
  main().catch(error => {
    console.error(error);
    process.exit(1);
  });
}
