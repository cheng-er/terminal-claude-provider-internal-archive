import fs from 'node:fs/promises';
import {readFileSync, existsSync, appendFileSync, writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawn, execFileSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {terminalSessionId} from '../stage/terminal-chat/provider-persistence.mjs';

const FORBIDDEN_PORTS = new Set([16868, 18468, 19660, 19468, 19662]);
const PASEO_EXE = 'C:/Program Files/Paseo/Paseo.exe';
const PASEO_RUNNER = 'C:/Program Files/Paseo/resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js';
const PASEO_CLI = 'C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/cli/dist/index.js';
const PASEO_HOOK_CMD = 'C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd';
const SYSTEM_NODE = process.env.M6_SYSTEM_NODE ?? 'C:/Program Files/nodejs/node.exe';
const REAL_PASEO_CLI = JSON.parse(readFileSync(path.resolve('artifacts/m6-b/supplement3-production-pin.json'), 'utf8'));
const {DaemonClient} = await import(pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js').href);

const root = process.env.M6_POPUP_ROOT;
if (!root || !path.isAbsolute(root)) throw new Error('M6_POPUP_ROOT absolute path required');
const EVIDENCE_DIR = path.resolve('artifacts/m6-popup');

async function allocPort(exclude = new Set()) {
  for (let i = 0; i < 20; i++) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => resolve(addr.port));
      });
    });
    if (!FORBIDDEN_PORTS.has(port) && !exclude.has(port)) return port;
  }
  throw new Error('Failed to allocate safe ephemeral port');
}

function readNdjson(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

async function waitFor(label, fn, {timeoutMs = 30000, pollMs = 80} = {}) {
  const start = Date.now();
  let lastError = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (e) {
      lastError = e;
    }
    await new Promise(r => setTimeout(r, pollMs));
  }
  throw new Error(`Timed out waiting for: ${label}${lastError ? ` (lastError=${lastError.message})` : ''}`);
}

function killProcessTree(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {stdio: 'ignore', windowsHide: true});
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // already exited
  }
}

await fs.mkdir(EVIDENCE_DIR, {recursive: true});
const homeDir = path.join(root, 'home');
const claudeConfigDir = path.join(root, 'claude-config');
const registryDir = path.join(root, 'pty-registry');
const fakeRoot = path.join(root, 'pty-fake');
const projectDir = path.join(root, 'project-cwd');
const plainDir = path.join(root, 'plain-cwd');
await Promise.all([homeDir, claudeConfigDir, registryDir, fakeRoot, projectDir, plainDir].map(d => fs.mkdir(d, {recursive: true})));

const pidLedgerFile = path.join(root, 'pids.json');
const activityLogFile = path.join(root, 'terminal-activity-http.ndjson');
const fakeLogFile = path.join(fakeRoot, 'process.ndjson');
const fakeStartupFile = path.join(fakeRoot, 'startup-env.json');
const wakeTriggerFile = path.join(fakeRoot, 'wake-autonomous.json');

const ownedPids = new Set();
const recordPid = (role, pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  ownedPids.add(pid);
  writeFileSync(pidLedgerFile, JSON.stringify({pids: [...ownedPids], lastRole: role, updatedAt: new Date().toISOString()}, null, 2));
};

let daemonProc = null;
let client = null;
const previousPaseoHome = process.env.PASEO_HOME;

try {
  const daemonPort = await allocPort();
  const hookPort = await allocPort(new Set([daemonPort]));
  const daemonUrl = `ws://127.0.0.1:${daemonPort}/ws`;

  const preloadPath = path.join(root, 'isolation-preload.mjs');
  await fs.writeFile(preloadPath, `
import {registerHooks} from 'node:module';
import http from 'node:http';
import fs from 'node:fs';

const expectedHome = ${JSON.stringify(homeDir)};
const logFile = ${JSON.stringify(activityLogFile)};
if (process.env.M6_POPUP_REPLICA === '1') {
  if (process.env.PASEO_HOME !== expectedHome) throw new Error('Replica PASEO_HOME mismatch');
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (url.endsWith('/plugins/builtin/index.js')) {
        const source = String(result.source);
        if (!source.includes('list = builtinPlugins')) throw new Error('Builtin loader changed');
        return {...result, source: source.replace('list = builtinPlugins', 'list = []')};
      }
      return result;
    }
  });
  const origEmit = http.Server.prototype.emit;
  http.Server.prototype.emit = function(event, req, res, ...rest) {
    if (event === 'request' && req && res && typeof req.url === 'string' && req.url.startsWith('/api/terminal-activity')) {
      res.once('finish', () => {
        fs.appendFileSync(logFile, JSON.stringify({
          at: new Date().toISOString(),
          method: req.method,
          url: req.url,
          statusCode: res.statusCode,
          terminalId: req.body?.terminalId ?? null,
          state: req.body?.state ?? null,
          hasToken: typeof req.body?.token === 'string' && req.body.token.length > 0,
        }) + '\\n');
      });
    }
    return origEmit.call(this, event, req, res, ...rest);
  };
}
`);

  const fakeClaudePath = path.join(root, 'fake-claude-e2e.mjs');
  await fs.writeFile(fakeClaudePath, `
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {register} from ${JSON.stringify(pathToFileURL(path.resolve('stage/terminal-chat/hook/register.mjs')).href)};

const root = process.env.M6_POPUP_FAKE_ROOT;
const hookPort = Number(process.env.M6_POPUP_HOOK_PORT);
const hookBase = 'http://127.0.0.1:' + hookPort;
const wakeFile = ${JSON.stringify(wakeTriggerFile)};
const startupFile = ${JSON.stringify(fakeStartupFile)};
const logFile = ${JSON.stringify(fakeLogFile)};
const hookCmdExe = ${JSON.stringify(PASEO_HOOK_CMD)};

fs.mkdirSync(root, {recursive: true});
const resumeIdx = process.argv.indexOf('--resume');
const sid = resumeIdx >= 0 ? process.argv[resumeIdx + 1] : randomUUID();
const transcriptFile = path.join(root, sid + '.jsonl');
if (!fs.existsSync(transcriptFile)) fs.writeFileSync(transcriptFile, '');

const hasKey = re => Object.keys(process.env).some(k => re.test(k));
fs.writeFileSync(startupFile, JSON.stringify({
  pid: process.pid,
  terminalId: process.env.PASEO_TERMINAL_ID ?? null,
  workspaceId: process.env.PASEO_WORKSPACE_ID ?? null,
  agentId: process.env.PASEO_AGENT_ID ?? null,
  hasActivityToken: hasKey(/^PASEO_ACTIVITY_TOKEN$/i),
  hasActivityUrl: hasKey(/^PASEO_TERMINAL_ACTIVITY_URL$/i),
  hasHookCli: hasKey(/^PASEO_HOOK_CLI$/i),
  capturedAt: new Date().toISOString(),
}, null, 2));

const log = (event, extra = {}) => fs.appendFileSync(logFile, JSON.stringify({event, pid: process.pid, ...extra}) + '\\n');
const append = (type, text, extra = {}) => fs.appendFileSync(transcriptFile, JSON.stringify({
  type,
  uuid: randomUUID(),
  sessionId: sid,
  timestamp: new Date().toISOString(),
  message: {role: type, content: text, ...(type === 'assistant' ? {stop_reason: 'end_turn'} : {})},
  ...extra,
}) + '\\n');

function runPaseoActivityHook(eventName, payload = {hook_event_name: eventName}) {
  const cmd = 'if defined PASEO_TERMINAL_ID (if defined PASEO_HOOK_CLI ("%PASEO_HOOK_CLI%" hooks claude ' + eventName + ') else (paseo hooks claude ' + eventName + ')) else (exit /b 0)';
  const res = spawnSync('cmd.exe', ['/d', '/s', '/c', '"' + cmd + '"'], {
    env: {...process.env, PASEO_HOOK_CLI: hookCmdExe},
    input: JSON.stringify(payload),
    encoding: 'utf8',
    windowsVerbatimArguments: true,
    windowsHide: true,
  });
  log('paseo-hook-ran', {eventName, status: res.status});
}

async function bridgeHook(name, bodyExtra = {}) {
  if (['SessionStart', 'UserPromptSubmit', 'SessionEnd'].includes(name)) {
    return register(JSON.stringify({
      hook_event_name: name,
      source: resumeIdx >= 0 ? 'resume' : 'startup',
      ...(name === 'SessionEnd' ? {reason: 'prompt_input_exit'} : {}),
      session_id: sid,
      transcript_path: transcriptFile,
      cwd: process.cwd(),
    }));
  }
  const response = await fetch(hookBase + '/terminal-chat/' + name, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Paseo-Terminal-Id': process.env.PASEO_TERMINAL_ID},
    body: JSON.stringify({hook_event_name: name, session_id: sid, ...bodyExtra}),
  });
  if (!response.ok) throw new Error('Hook rejected ' + name + ' ' + response.status);
  return await response.text();
}

let input = '', busy = false, turn = null, buffer = '', pasting = false, autonomousHandling = false;
function render() {
  process.stdout.write('\\x1b[2J\\x1b[H' + [
    ...(busy ? ['✻ Working… (0m 01s · ↓ 1.0k tokens)'] : []),
    '─'.repeat(60),
    '❯ ' + input,
    '─'.repeat(60),
    '  ⏵⏵ bypass permissions on · ' + (busy ? 'esc to interrupt' : ''),
    '  ● high · /effort',
  ].join('\\r\\n') + '\\r\\n');
}

const wakeTimer = setInterval(async () => {
  if (autonomousHandling || busy || !fs.existsSync(wakeFile)) return;
  autonomousHandling = true;
  try {
    fs.unlinkSync(wakeFile);
    log('autonomous-wake-start');
    append('user', '<task-notification><task-id>bg-1</task-id><status>completed</status><summary>BG done</summary></task-notification>', {origin: {kind: 'task-notification'}});
    busy = true;
    render();
    await new Promise(r => setTimeout(r, 1200));
    append('assistant', 'Autonomous wake-up completed.');
    busy = false;
    render();
    runPaseoActivityHook('Stop');
    await bridgeHook('Stop', {turn_id: 'auto-1'});
    log('autonomous-wake-done');
  } catch (e) {
    log('autonomous-wake-error', {message: String(e)});
  } finally {
    autonomousHandling = false;
  }
}, 100);
wakeTimer.unref();

process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.on('data', async bytes => {
  buffer += bytes.toString('utf8');
  while (buffer) {
    if (pasting) {
      const end = buffer.indexOf('\\x1b[201~');
      if (end < 0) {
        const keep = Math.min(5, buffer.length);
        input += buffer.slice(0, -keep || undefined);
        buffer = buffer.slice(-keep);
        break;
      }
      input += buffer.slice(0, end);
      buffer = buffer.slice(end + 6);
      pasting = false;
      continue;
    }
    if (buffer.startsWith('\\x1b[200~')) { pasting = true; buffer = buffer.slice(6); continue; }
    if ('\\x1b[200~'.startsWith(buffer) && buffer.length > 1) break;
    const ch = buffer[0]; buffer = buffer.slice(1);
    if (ch === '\\r' || ch === '\\n') {
      if (!input.trim()) continue;
      const raw = input; input = ''; turn = randomUUID();
      const command = raw.startsWith('【来自 Paseo 智能体') ? raw.slice(raw.indexOf('\\n') + 1) : raw;
      if (raw === '/exit') { await bridgeHook('SessionEnd'); log('exited'); process.exit(0); }
      runPaseoActivityHook('UserPromptSubmit');
      await bridgeHook('UserPromptSubmit');
      append('user', raw);
      busy = true;
      render();
      if (command.startsWith('POPUP_QUESTION')) {
        await bridgeHook('PreToolUse', {
          tool_name: 'AskUserQuestion',
          tool_use_id: 'q-' + turn,
          tool_input: {
            questions: [{
              header: 'Choice',
              question: 'Pick one option?',
              options: [
                {label: 'Opt A', description: 'First choice'},
                {label: 'Opt B', description: 'Second choice'},
              ],
              multiSelect: false,
            }],
          },
        });
      } else if (command.startsWith('POPUP_PERMISSION')) {
        await bridgeHook('PermissionRequest', {
          tool_name: 'Bash',
          tool_use_id: 'perm-' + turn,
          tool_input: {command: 'echo ok', description: 'Synthetic permission check'},
        });
      }
      await new Promise(r => setTimeout(r, 400));
      append('assistant', 'Handled ' + command);
      busy = false;
      render();
      runPaseoActivityHook('Stop');
      runPaseoActivityHook('Notification', {hook_event_name: 'Notification', notification_type: 'idle_prompt'});
      await bridgeHook('Stop', {turn_id: turn});
      log('turn-done', {command});
    } else if (ch === '\\x1b') {
      append('user', '[Request interrupted by user]');
      busy = false;
      render();
      log('interrupted');
    } else {
      input += ch;
    }
  }
  render();
});

await new Promise(r => setTimeout(r, 300));
log('started-process');
await bridgeHook('SessionStart');
render();
`);

  const runtimeFile = path.join(registryDir, 'terminal-chat-runtime.json');
  const configFile = path.join(homeDir, 'config.json');
  await fs.writeFile(runtimeFile, JSON.stringify({
    managedEnabled: true,
    hiddenTerminal: true,
    registry: registryDir,
    url: daemonUrl,
    hookPort,
    claudePath: SYSTEM_NODE,
    claudeArgs: [fakeClaudePath],
    launcherEnv: {
      M6_POPUP_FAKE_ROOT: fakeRoot,
      M6_POPUP_HOOK_PORT: String(hookPort),
      NODE_OPTIONS: '',
    },
    paseoCli: REAL_PASEO_CLI,
  }, null, 2));

  const providers = {};
  for (const id of ['claude', 'codex', 'copilot', 'cursor', 'opencode', 'pi', 'omp', 'kimi', 'kiro', 'trae', 'mock', 'mock-slow']) {
    providers[id] = {enabled: false};
  }
  providers['terminal-claude'] = {
    command: [SYSTEM_NODE, path.resolve('stage/terminal-chat/bridge.mjs')],
    env: {
      TERMINAL_CHAT_RUNTIME: runtimeFile,
      TERMINAL_CHAT_REGISTRY: registryDir,
      TERMINAL_CHAT_DAEMON_URL: daemonUrl,
      TERMINAL_CHAT_LOG_DIR: registryDir,
      TERMINAL_CHAT_PASEO_CONFIG: configFile,
      NODE_OPTIONS: '',
    },
  };

  await fs.writeFile(configFile, JSON.stringify({
    daemon: {
      listen: `127.0.0.1:${daemonPort}`,
      enableTerminalAgentHooks: false,
      relay: {enabled: false},
      usage: {enabled: false},
    },
    pluginsEnabled: true,
    plugins: {
      'terminal-claude-provider': {
        source: 'directory',
        path: path.resolve('stage/terminal-chat/provider'),
        enabled: true,
      },
    },
    agents: {providers},
    features: {dictation: {enabled: false}, voiceMode: {enabled: false}},
  }, null, 2));

  const daemonEnv = {...process.env};
  for (const key of Object.keys(daemonEnv)) {
    if (/^(PASEO_|TERMINAL_CHAT_|CLAUDE_)/i.test(key)) delete daemonEnv[key];
  }
  daemonEnv.PASEO_HOME = homeDir;
  daemonEnv.CLAUDE_CONFIG_DIR = claudeConfigDir;
  daemonEnv.M6_POPUP_REPLICA = '1';
  daemonEnv.ELECTRON_RUN_AS_NODE = '1';
  daemonEnv.PASEO_NODE_ENV = 'production';
  daemonEnv.PASEO_RELAY_ENABLED = 'false';
  daemonEnv.NODE_OPTIONS = `--import=${pathToFileURL(preloadPath).href}`;

  const daemonOut = path.join(root, 'daemon.stdout.log');
  const daemonErr = path.join(root, 'daemon.stderr.log');
  daemonProc = spawn(PASEO_EXE, [
    '--disable-warning=DEP0040',
    PASEO_RUNNER,
    'node-script',
    PASEO_CLI,
    'daemon', 'run', '--home', homeDir,
  ], {
    env: daemonEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  recordPid('replica-daemon', daemonProc.pid);
  daemonProc.stdout.on('data', d => appendFileSync(daemonOut, d));
  daemonProc.stderr.on('data', d => appendFileSync(daemonErr, d));

  process.env.PASEO_HOME = homeDir;
  const connectDeadline = Date.now() + 30000;
  let lastConnectError = null;
  while (Date.now() < connectDeadline) {
    if (daemonProc.exitCode !== null) {
      throw new Error(`Replica daemon exited (${daemonProc.exitCode}):\nSTDOUT:\n${existsSync(daemonOut)?readFileSync(daemonOut,'utf8'):''}\nSTDERR:\n${existsSync(daemonErr)?readFileSync(daemonErr,'utf8'):''}`);
    }
    const candidate = new DaemonClient({
      url: daemonUrl,
      clientId: 'm6-popup-e2e-' + randomUUID(),
      clientType: 'browser',
      appVersion: '0.16.0-beta.2',
      reconnect: {enabled: false},
    });
    try {
      await candidate.connect();
      client = candidate;
      break;
    } catch (err) {
      lastConnectError = err;
      try { await candidate.close(); } catch {}
      await new Promise(r => setTimeout(r, 250));
    }
  }
  if (!client) {
    throw new Error(`Timed out waiting for replica daemon WS connect (${lastConnectError?.message}):\nSTDOUT:\n${existsSync(daemonOut)?readFileSync(daemonOut,'utf8'):''}\nSTDERR:\n${existsSync(daemonErr)?readFileSync(daemonErr,'utf8'):''}`);
  }

  const eventSub = client.observeEvents(['agent_attention_required', 'terminal_attention_required'], {notifications: true});
  await eventSub.ready;
  const agentsSub = client.observeAgents();
  await agentsSub.ready;

  const agentAttentionEvents = [];
  const terminalAttentionEvents = [];
  client.onAgentAttentionRequired(evt => agentAttentionEvents.push({...evt, observedAt: Date.now()}));
  client.on('terminal_attention_required', msg => terminalAttentionEvents.push({...(msg?.payload ?? msg), observedAt: Date.now()}));

  const agent = await client.createAgent({config: {provider: 'terminal-claude', cwd: projectDir, title: 'Popup Verify Agent'}});
  const sid = terminalSessionId(agent.persistence);
  assert.ok(sid, 'Expected terminal-claude persistence sessionId');

  const sendFocusHeartbeat = (focusedAgentId, appVisible) => client.sendHeartbeat({
    deviceType: 'web',
    focusedAgentId,
    appVisible,
    lastActivityAt: new Date().toISOString(),
  });
  sendFocusHeartbeat(null, false);

  // Scenario (a): foreground turn finished (unfocused -> shouldNotify: true)
  const countBeforeA = agentAttentionEvents.length;
  await client.sendAgentMessage(agent.id, 'POPUP_TURN_1', {messageId: randomUUID()});
  await waitFor('fake claude startup proof', () => existsSync(fakeStartupFile));
  const startupProof = JSON.parse(readFileSync(fakeStartupFile, 'utf8'));
  assert.equal(startupProof.hasActivityToken, false, 'Hidden Fake Claude must NOT see PASEO_ACTIVITY_TOKEN');
  assert.equal(startupProof.hasActivityUrl, false, 'Hidden Fake Claude must NOT see PASEO_TERMINAL_ACTIVITY_URL');
  assert.ok(startupProof.terminalId, 'Hidden Fake Claude must still keep PASEO_TERMINAL_ID');
  const hiddenTerminalId = startupProof.terminalId;

  const evtA = await waitFor('Scenario (a) finished agent_attention_required (unfocused)', () =>
    agentAttentionEvents.slice(countBeforeA).find(e => e.agentId === agent.id && e.reason === 'finished')
  );
  assert.equal(evtA.shouldNotify, true);
  assert.equal(evtA.notification?.title, 'Agent finished');
  await waitFor('Agent idle after (a)', async () => (await client.fetchAgent(agent.id)).agent.status === 'idle');
  await client.clearAgentAttention(agent.id);

  // Scenario (a2): focus suppression check
  sendFocusHeartbeat(agent.id, true);
  await new Promise(r => setTimeout(r, 150));
  const countBeforeFocus = agentAttentionEvents.length;
  await client.sendAgentMessage(agent.id, 'POPUP_TURN_FOCUSED', {messageId: randomUUID()});
  const evtFocus = await waitFor('Scenario (a2) finished agent_attention_required (focused)', () =>
    agentAttentionEvents.slice(countBeforeFocus).find(e => e.agentId === agent.id && e.reason === 'finished')
  );
  assert.equal(evtFocus.shouldNotify, false, 'Focused finished turn must suppress notification');
  await waitFor('Agent idle after (a2)', async () => (await client.fetchAgent(agent.id)).agent.status === 'idle');
  await client.clearAgentAttention(agent.id);
  sendFocusHeartbeat(null, false);
  await new Promise(r => setTimeout(r, 150));

  // Scenario (b): AskUserQuestion
  const countBeforeB = agentAttentionEvents.length;
  await client.sendAgentMessage(agent.id, 'POPUP_QUESTION', {messageId: randomUUID()});
  const evtB = await waitFor('Scenario (b) AskUserQuestion permission attention', () =>
    agentAttentionEvents.slice(countBeforeB).find(e => e.agentId === agent.id && e.reason === 'permission')
  );
  assert.equal(evtB.shouldNotify, true);
  assert.equal(evtB.notification?.title, 'Agent needs permission');
  const agentWithQ = await waitFor('pending AskUserQuestion', async () => {
    const res = await client.fetchAgent(agent.id);
    return res.agent?.pendingPermissions?.length ? res.agent : null;
  });
  const qReq = agentWithQ.pendingPermissions[0];
  await client.respondToPermissionAndWait(agent.id, qReq.id, {
    behavior: 'allow',
    ...(qReq.actions?.[0]?.id ? {selectedActionId: qReq.actions[0].id} : {}),
  });
  await waitFor('Scenario (b) turn finished after AskUserQuestion', () =>
    agentAttentionEvents.slice(countBeforeB).find(e => e.agentId === agent.id && e.reason === 'finished')
  );
  await waitFor('Agent idle after (b)', async () => (await client.fetchAgent(agent.id)).agent.status === 'idle');
  await client.clearAgentAttention(agent.id);

  // Scenario (c): PermissionRequest
  const countBeforeC = agentAttentionEvents.length;
  await client.sendAgentMessage(agent.id, 'POPUP_PERMISSION', {messageId: randomUUID()});
  const evtC = await waitFor('Scenario (c) PermissionRequest attention', () =>
    agentAttentionEvents.slice(countBeforeC).find(e => e.agentId === agent.id && e.reason === 'permission')
  );
  assert.equal(evtC.shouldNotify, true);
  assert.equal(evtC.notification?.title, 'Agent needs permission');
  const agentWithP = await waitFor('pending PermissionRequest', async () => {
    const res = await client.fetchAgent(agent.id);
    return res.agent?.pendingPermissions?.length ? res.agent : null;
  });
  await client.respondToPermissionAndWait(agent.id, agentWithP.pendingPermissions[0].id, {behavior: 'allow'});
  await waitFor('Scenario (c) turn finished after PermissionRequest', () =>
    agentAttentionEvents.slice(countBeforeC).find(e => e.agentId === agent.id && e.reason === 'finished')
  );
  await waitFor('Agent idle after (c)', async () => (await client.fetchAgent(agent.id)).agent.status === 'idle');
  await client.clearAgentAttention(agent.id);

  // Scenario (d): Unsolicited autonomous wake-up while IDLE
  const countBeforeD = agentAttentionEvents.length;
  await fs.writeFile(wakeTriggerFile, JSON.stringify({wake: true}));
  await waitFor('Fake Claude autonomous wake-up finished', () =>
    readNdjson(fakeLogFile).some(r => r.event === 'autonomous-wake-done')
  );
  const evtD = await waitFor('Scenario (d) autonomous wake-up finished agent_attention_required', () =>
    agentAttentionEvents.slice(countBeforeD).find(e => e.agentId === agent.id && e.reason === 'finished')
  );
  assert.equal(evtD.shouldNotify, true);
  assert.equal(evtD.notification?.title, 'Agent finished');

  // Verify 0 hidden terminal activity HTTP calls and 0 terminal_attention_required events
  assert.equal(readNdjson(activityLogFile).filter(r => r.terminalId === hiddenTerminalId).length, 0);
  assert.equal(terminalAttentionEvents.filter(e => e.terminalId === hiddenTerminalId).length, 0);

  // Phase B: Ordinary Paseo terminal positive control on SAME replica daemon
  const plainWs = await client.createWorkspace({source: {kind: 'directory', path: plainDir}, name: 'Plain Control WS'});
  const plainTermRes = await client.createTerminal(plainDir, 'plain-control-terminal', undefined, {workspaceId: plainWs.workspace.id});
  const plainTermId = plainTermRes.terminal.id;
  assert.ok(plainTermId, 'Expected plain control terminal ID');

  // Wait briefly for PTY cmd.exe prompt, then trigger real Paseo hooks inside ordinary terminal PTY
  await new Promise(r => setTimeout(r, 800));
  await client.sendTerminalInput(plainTermId, {
    type: 'input',
    data: `(echo {})|"${PASEO_HOOK_CMD}" hooks claude UserPromptSubmit\r\n`,
  });
  try {
    await waitFor('Ordinary terminal HTTP UserPromptSubmit (working)', () =>
      readNdjson(activityLogFile).find(r => r.terminalId === plainTermId && r.state === 'running')
    );
  } catch (err) {
    const cap = await client.captureTerminal(plainTermId, {stripAnsi: true}).catch(() => ({lines: []}));
    throw new Error(`${err.message}\nHTTP_LOG=${JSON.stringify(readNdjson(activityLogFile))}\nPLAIN_LINES=${JSON.stringify(cap.lines)}`);
  }
  await client.sendTerminalInput(plainTermId, {
    type: 'input',
    data: `(echo {})|"${PASEO_HOOK_CMD}" hooks claude Stop\r\n`,
  });
  let plainFinished;
  try {
    plainFinished = await waitFor('Ordinary terminal emits terminal_attention_required (finished)', () =>
      terminalAttentionEvents.find(e => e.terminalId === plainTermId && e.reason === 'finished')
    );
  } catch (err) {
    const cap = await client.captureTerminal(plainTermId, {stripAnsi: true}).catch(() => ({lines: []}));
    throw new Error(`${err.message}\nHTTP_LOG=${JSON.stringify(readNdjson(activityLogFile))}\nPLAIN_LINES=${JSON.stringify(cap.lines)}`);
  }
  assert.equal(plainFinished.title, 'Terminal finished');
  assert.equal(plainFinished.body, 'plain-control-terminal');
  assert.equal(plainFinished.shouldNotify, true);

  await client.sendTerminalInput(plainTermId, {
    type: 'input',
    data: `(echo {"notification_type":"idle_prompt"})|"${PASEO_HOOK_CMD}" hooks claude Notification\r\n`,
  });
  const plainNeedsInput = await waitFor('Ordinary terminal emits terminal_attention_required (needs_input)', () =>
    terminalAttentionEvents.find(e => e.terminalId === plainTermId && e.reason === 'needs_input')
  );
  assert.equal(plainNeedsInput.title, 'Terminal needs input');
  assert.equal(plainNeedsInput.body, 'plain-control-terminal');
  assert.equal(plainNeedsInput.shouldNotify, true);

  const allHttpCalls = readNdjson(activityLogFile);
  const hiddenHttpCalls = allHttpCalls.filter(r => r.terminalId === hiddenTerminalId);
  const plainHttpCalls = allHttpCalls.filter(r => r.terminalId === plainTermId);
  assert.equal(hiddenHttpCalls.length, 0);
  assert.ok(plainHttpCalls.length >= 2);

  const evidence = {
    passed: true,
    timestamp: new Date().toISOString(),
    portsUsed: {daemonPort, hookPort},
    startupEnvProof: startupProof,
    hiddenTerminalId,
    hiddenTerminalHttpCalls: hiddenHttpCalls.length,
    hiddenTerminalAttentionEvents: terminalAttentionEvents.filter(e => e.terminalId === hiddenTerminalId).length,
    agentAttentionScenarios: {
      a_turnFinished_unfocused: {reason: evtA.reason, shouldNotify: evtA.shouldNotify, title: evtA.notification?.title},
      a2_turnFinished_focused: {reason: evtFocus.reason, shouldNotify: evtFocus.shouldNotify},
      b_askUserQuestion: {reason: evtB.reason, shouldNotify: evtB.shouldNotify, title: evtB.notification?.title},
      c_permissionRequest: {reason: evtC.reason, shouldNotify: evtC.shouldNotify, title: evtC.notification?.title},
      d_autonomousWakeup: {reason: evtD.reason, shouldNotify: evtD.shouldNotify, title: evtD.notification?.title},
    },
    ordinaryTerminalPositiveControl: {
      plainTerminalId: plainTermId,
      httpActivityStates: plainHttpCalls.map(r => r.state),
      finishedEvent: {reason: plainFinished.reason, title: plainFinished.title, body: plainFinished.body, shouldNotify: plainFinished.shouldNotify},
      needsInputEvent: {reason: plainNeedsInput.reason, title: plainNeedsInput.title, body: plainNeedsInput.body, shouldNotify: plainNeedsInput.shouldNotify},
    },
  };
  await fs.writeFile(path.join(EVIDENCE_DIR, 'e2e-results.json'), JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  if (previousPaseoHome === undefined) delete process.env.PASEO_HOME;
  else process.env.PASEO_HOME = previousPaseoHome;
  try { await client?.close(); } catch {}
  for (const pid of ownedPids) killProcessTree(pid);
  if (daemonProc?.pid) killProcessTree(daemonProc.pid);
}
