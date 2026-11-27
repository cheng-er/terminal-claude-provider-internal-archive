import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {configureDaemon, createIsolatedEnv, destroyIsolatedEnv, productionSnapshot, startDaemon} from './isolated-env.mjs';
import {makeLocalSource} from './local-git-source.mjs';
import {git as gitExe} from './windows-runtime.mjs';

const scriptFile = fileURLToPath(import.meta.url);
const repo = path.resolve(import.meta.dirname, '../..');
const tempBase = path.resolve('D:/CCSwitch/tmp');
const sc1Root = path.join(tempBase, 'sc1');
const shotDir = path.resolve(repo, '../runs/p2-int10/shots');
const evidenceDir = path.resolve(repo, '../runs/p2-int10/isolation');
const runFile = path.resolve(repo, '../runs/p2-int10/ui-screenshot-run.json');
const pluginId = 'terminal-claude-provider';
const pluginPath = 'stage/terminal-chat';
const playwrightFile = 'D:/CCSwitch/claude/kala-platform/readonly-browser/node_modules/playwright/index.mjs';
const daemonDist = 'C:\\Program Files\\Paseo\\resources\\app-dist';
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

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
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

async function waitForFile(file, timeoutMs, worker) {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(file)) {
    if (worker.exitCode !== null) throw new Error('screenshot worker exited early');
    if (Date.now() >= deadline) throw new Error('timed out waiting for ' + path.basename(file));
    await delay(250);
  }
  return readJson(file);
}

async function command(env, args, timeoutMs = 120000) {
  const result = await env.cli([...args, '--json'], {timeoutMs});
  assert.equal(result.status, 0, args.join(' ') + ': ' + result.stderr);
  assert.notEqual(result.json, null, args.join(' ') + ' returned no JSON');
  return result.json;
}

async function pluginRow(env) {
  const list = await command(env, ['plugin', 'ls']);
  return list.find(item => item.id === pluginId);
}

function writeFixtures(env, pluginRoot, commit) {
  const stateRoot = path.join(env.root, 'state');
  const registry = path.join(stateRoot, 'registry');
  const privateRoot = path.join(stateRoot, 'private');
  const claudeDir = path.join(env.root, 'no-claude');
  for (const dir of [registry, privateRoot, path.join(registry, 'managed'), claudeDir]) fs.mkdirSync(dir, {recursive: true});
  const claudePath = path.join(claudeDir, 'claude.exe');
  fs.writeFileSync(claudePath, '');
  writeJson(path.join(claudeDir, 'package.json'), {name: '@anthropic-ai/claude-code', version: '2.0.1'});
  const runtimeFile = path.join(registry, 'terminal-chat-runtime.json');
  writeJson(runtimeFile, {
    registry,
    claudePath,
    claudeMinVersion: '1.0.0',
    paseoInstallRoot: 'C:\\Program Files\\Paseo',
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
  const markerSha256 = createHash('sha256').update(fs.readFileSync(path.join(stateRoot, 'terminal-chat-maintenance.json'))).digest('hex');
  writeJson(path.join(stateRoot, 'terminal-chat-activation.json'), {
    v: 1,
    kind: 'terminal-chat-activation',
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

async function workerMain(root, signalDir, mainPid) {
  const readyFile = path.join(signalDir, 'ready.json');
  const errorFile = path.join(signalDir, 'error.json');
  const doneFile = path.join(signalDir, 'done.json');
  const stopFile = path.join(signalDir, 'stop');
  let timer;
  let setupError = null;
  try {
    await runWithCleanup({
      create: async () => createIsolatedEnv({root, evidenceDir}),
      start: async env => {
        await configureDaemon(env);
        await command(env, ['daemon', 'config', 'set', 'features.webUi.enabled', 'true']);
        await command(env, ['daemon', 'config', 'set', 'features.webUi.distDir', daemonDist]);
        await startDaemon(env, {configure: false});
        const head = execFileSync(gitExe, ['rev-parse', 'HEAD'], {cwd: repo, encoding: 'utf8'}).trim();
        const source = makeLocalSource({root: env.root, fromRepo: repo, commits: [head, {readmeAppend: '\nSC1 screenshot fixture.\n'}]});
        const install = await env.cli(['plugin', 'install', source.url, '--path', source.pluginPath, '--ref', source.revisions[0]], {timeoutMs: 310000});
        assert.equal(install.status, 0, install.stderr);
        let row = await pluginRow(env);
        assert.equal(row?.status, 'running', 'plugin is not running after install');
        const fixtures = writeFixtures(env, row.path, row.installation.currentRevision);
        timer = fixtures.timer;
        await command(env, ['plugin', 'disable', pluginId]);
        await command(env, ['plugin', 'enable', pluginId]);
        row = await pluginRow(env);
        assert.equal(row?.status, 'running', 'plugin is not running after reload');
        const status = await command(env, ['daemon', 'status']);
        const serverId = status.serverId ?? fs.readFileSync(path.join(env.home, 'server-id'), 'utf8').trim();
        writeJson(readyFile, {ok: true, root: env.root, port: env.port, serverId, pluginRoot: row.path,
          commit: row.installation.currentRevision, home: env.home});
      },
      capture: async () => {
        for (;;) {
          if (fs.existsSync(stopFile)) return;
          if (mainPid && !processExists(mainPid)) throw new Error('main process exited');
          await delay(500);
        }
      },
      destroy: async env => destroyIsolatedEnv(env),
    });
  } catch (error) {
    setupError = error;
    writeJson(errorFile, {ok: false, message: error.message, code: error.code ?? null, cleanup: (error.cleanupErrors ?? []).map(item => item.message)});
  } finally {
    if (timer) clearInterval(timer);
    const rootExists = fs.existsSync(root);
    writeJson(doneFile, {ok: !setupError && !rootExists, rootExists, error: setupError?.message ?? null});
    process.exit(rootExists ? 1 : 0);
  }
}

function processExists(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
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

async function capturePage(page, file) {
  await page.screenshot({path: path.join(shotDir, file), fullPage: false});
  return {file, sha256: fileDigest(path.join(shotDir, file))};
}

async function clickTab(page, name, expect) {
  await page.getByRole('tab', {name, exact: true}).click();
  if (expect) await page.getByText(expect, {exact: false}).first().waitFor({timeout: 30000});
  await page.waitForTimeout(600);
}

async function captureTheme(page, {port, serverId, theme, width, height, evidence, root}) {
  writeJson(path.join(root, "state", "registry", "intents", `int10-${theme}.json`), {});
  const suffix = `${theme}-${width}x${height}.png`;
  await page.setViewportSize({width, height});
  await page.emulateMedia({colorScheme: theme});
  await waitForPluginScreen(page, pluginUrl(port, serverId));
  guardClean(evidence);
  const shots = [];
  shots.push(await capturePage(page, `overview-${suffix}`));
  guardClean(evidence);
  await page.getByRole('tab', {name: /清理/}).click();
  await page.getByText('要清理的记录', {exact: true}).waitFor({timeout: 30000});
  shots.push(await capturePage(page, `cleanup-tab-${suffix}`));
  await page.getByRole('button', {name: '先看会改哪些'}).click();
  await page.getByText('会删除', {exact: false}).first().waitFor({timeout: 30000});
  shots.push(await capturePage(page, `cleanup-preview-${suffix}`));
  await page.getByRole('button', {name: /清理选中的/}).click();
  await page.getByText(/清理前会自动备份/).waitFor({timeout: 30000});
  shots.push(await capturePage(page, `cleanup-confirm-${suffix}`));
  await page.getByRole('button', {name: '清理', exact: true}).click();
  await page.getByText(/已清理 .+ 项/).waitFor({timeout: 30000});
  shots.push(await capturePage(page, `cleanup-result-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '会话', '留下的旧记录');
  shots.push(await capturePage(page, `sessions-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '设置', '终端窗口');
  shots.push(await capturePage(page, `settings-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '版本与备份', '当前版本');
  shots.push(await capturePage(page, `versions-${suffix}`));
  guardClean(evidence);
  await clickTab(page, '概览', '查看办法');
  await page.getByText('查看办法', {exact: true}).first().click();
  const modalBody = page.getByText('去版本与备份', {exact: false});
  await modalBody.first().waitFor({timeout: 30000});
  await page.waitForTimeout(800);
  shots.push(await capturePage(page, `help-modal-${suffix}`));
  guardClean(evidence);
  const close = page.getByText('知道了', {exact: true});
  if (await close.count()) await close.first().click();
  await page.waitForTimeout(1000);
  await page.goto(pluginsUrl(port, serverId), {waitUntil: 'domcontentloaded', timeout: 60000});
  await page.getByText('已安装', {exact: false}).first().waitFor({timeout: 30000});
  await page.getByText('终端 Claude', {exact: true}).first().waitFor({timeout: 30000});
  shots.push(await capturePage(page, `plugin-entry-${suffix}`));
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

async function main() {
  assert.equal(process.platform, 'win32');
  fs.mkdirSync(shotDir, {recursive: true});
  fs.mkdirSync(evidenceDir, {recursive: true});
  fs.mkdirSync(sc1Root, {recursive: true});
  const root = path.join(tempBase, 'e2e3-' + randomUUID());
  const signalDir = path.join(sc1Root, 'run-' + randomUUID());
  fs.mkdirSync(signalDir, {recursive: true});
  const worker = spawn(process.execPath, [scriptFile, '--worker', root, signalDir, String(process.pid)], {
    cwd: import.meta.dirname, env: process.env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let workerOutput = '';
  worker.stdout.setEncoding('utf8').on('data', chunk => { workerOutput += chunk; });
  worker.stderr.setEncoding('utf8').on('data', chunk => { workerOutput += chunk; });
  const startedAt = new Date().toISOString();
  let browser;
  const evidence = {port: null, http: [], websockets: [], violations: [], registryRequests: 0};
  let shots = [];
  let failure;
  let ready = null;
  try {
    const readyFile = path.join(signalDir, 'ready.json');
    const errorFile = path.join(signalDir, 'error.json');
    const doneFile = path.join(signalDir, 'done.json');
    ready = await Promise.race([
      waitForFile(readyFile, 900000, worker),
      (async () => {
        for (;;) {
          if (fs.existsSync(errorFile)) return readJson(errorFile);
          if (fs.existsSync(doneFile)) return readJson(doneFile);
          if (worker.exitCode !== null) throw new Error('screenshot worker exited before ready');
          await delay(250);
        }
      })(),
    ]);
    if (!ready?.ok) throw new Error('screenshot worker setup failed: ' + (ready?.message ?? 'unknown'));
    evidence.port = ready.port;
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
    await installGuard(context, page, ready.port, evidence);
    shots.push(...await captureTheme(page, {port: ready.port, serverId: ready.serverId, theme: 'light', width: 1280, height: 800, evidence, root: ready.root}));
    shots.push(...await captureTheme(page, {port: ready.port, serverId: ready.serverId, theme: 'dark', width: 1280, height: 800, evidence, root: ready.root}));
    await page.setViewportSize({width: 390, height: 844});
    await page.emulateMedia({colorScheme: 'light'});
    await waitForPluginScreen(page, pluginUrl(ready.port, ready.serverId));
    shots.push(await capturePage(page, 'overview-light-390x844.png'));
    guardClean(evidence);
    await page.emulateMedia({colorScheme: 'dark'});
    await waitForPluginScreen(page, pluginUrl(ready.port, ready.serverId));
    shots.push(await capturePage(page, 'overview-dark-390x844.png'));
    guardClean(evidence);
  } catch (error) {
    failure = error;
  } finally {
    const doneFile = path.join(signalDir, 'done.json');
    try {
      fs.writeFileSync(path.join(signalDir, 'stop'), '');
      await waitForFile(doneFile, 180000, worker);
    } catch (error) {
      failure ??= error;
    }
    if (browser) await browser.close().catch(() => {});
    const done = readJson(doneFile);
    const rootExists = fs.existsSync(root);
    const run = {
      startedAt,
      finishedAt: new Date().toISOString(),
      root,
      port: ready?.port ?? null,
      serverId: ready?.serverId ?? null,
      commit: ready?.commit ?? null,
      shots,
      guard: {httpTargets: [...new Set(evidence.http.map(url => targetOrigin(url, evidence.port)))],
        websocketTargets: [...new Set(evidence.websockets.map(url => targetOrigin(url, evidence.port)))],
        blocked: evidence.violations, registryRequests: evidence.registryRequests},
      modalError: evidence.modalError ?? null,
      cleanup: {done, rootExists, workerOutput: workerOutput.slice(-4000)},
      error: failure ? {message: failure.message, code: failure.code ?? null, cleanup: (failure.cleanupErrors ?? []).map(item => item.message)} : null,
    };
    writeJson(runFile, run);
    const missing = screenshots.filter(name => !fs.existsSync(path.join(shotDir, name)));
    try {
      if (fs.existsSync(signalDir)) fs.rmSync(signalDir, {recursive: true, force: true});
      if (fs.existsSync(sc1Root) && fs.readdirSync(sc1Root).length === 0) fs.rmdirSync(sc1Root);
    } catch {}
    if (failure) throw failure;
    if (rootExists) throw new Error('isolated root remains after cleanup: ' + root);
    if (missing.length) throw new Error('missing screenshots: ' + missing.join(', '));
    console.log(JSON.stringify({ok: true, root, port: ready.port, serverId: ready.serverId, shots: shots.length,
      httpTargets: run.guard.httpTargets, websocketTargets: run.guard.websocketTargets, registryRequests: evidence.registryRequests}));
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === pathToFileURL(scriptFile).href) {
  if (process.argv[2] === '--worker') {
    workerMain(path.resolve(process.argv[3]), path.resolve(process.argv[4]), Number(process.argv[5])).catch(error => {
      console.error(error);
      process.exit(1);
    });
  } else {
    main().catch(error => {
      console.error(error);
      process.exit(1);
    });
  }
}
