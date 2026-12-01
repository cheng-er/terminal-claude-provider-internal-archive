import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {projectRun, directServers} from './project-run-fixture.mjs';
import {directFlag, directProcessIdentity} from '../../stage/terminal-chat/direct-mcp.mjs';
import {atomicJson} from '../../stage/terminal-chat/registration.mjs';
import {Activity} from '../../stage/terminal-chat/activity.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {SteerSession} from '../../stage/terminal-chat/server/steer.mjs';
import {saveImages, sweep} from '../../stage/terminal-chat/attachments.mjs';
import {activeUpgradeWork} from '../../deploy/hot-update.mjs';

const bridgePath = path.resolve(import.meta.dirname, '../../stage/terminal-chat/bridge.mjs');

async function waitFor(check, label, timeoutMs = 5000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = check();
    if (value) return value;
    await delay(25);
  }
  assert.fail(label);
}

async function spawnSteerBridge(t, {extraEnv = {}, screenLines = null, hiddenTerminal = true, gateAttachmentSave = false} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-steer-bridge-'));
  const sid = 'terminal-steer-e2e';
  const agentId = 'steer-agent';
  const run = await projectRun(root, {hiddenTerminal, sid, agentId});
  const initial = JSON.parse(fs.readFileSync(run.file, 'utf8'));
  const claudeSessionId = run.event.session_id;
  const transcriptPath = run.event.transcript_path;
  const runtimeFile = path.join(root, 'runtime.json');
  const configFile = path.join(root, 'config.json');
  const dist = path.join(root, 'sdk');
  const writesFile = path.join(root, 'terminal-writes.ndjson');
  const screenFile = path.join(root, 'screen.json');
  const defaultBusyScreen = ['─'.repeat(60), '❯ ', '─'.repeat(60), 'esc to interrupt'];
  fs.writeFileSync(screenFile, JSON.stringify(screenLines ?? defaultBusyScreen));
  fs.writeFileSync(transcriptPath, '');
  fs.writeFileSync(writesFile, '');

  await atomicJson(runtimeFile, {...run.runtime, registry: root});
  await atomicJson(configFile, {});
  await atomicJson(path.join(root, 'coordinator.lock'), {
    ...directProcessIdentity(process.pid),
    token: randomUUID(),
    directMcpReady: true,
  });
  await atomicJson(path.join(root, 'agent.json'), {
    id: agentId,
    provider: 'terminal-claude',
    title: 'Steer Fixture',
    cwd: root,
    workspaceId: 'project',
    status: 'idle',
    persistence: {sessionId: sid},
  });

  fs.mkdirSync(dist);
  fs.writeFileSync(path.join(dist, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(
    path.join(dist, 'index.js'),
    'export const createPaseoApi=()=>({agents:{subscribe:()=>()=>{},list:async()=>[]},dispose:async()=>{}});',
  );
  fs.writeFileSync(path.join(dist, 'daemon-client.js'), `
    import fs from 'node:fs';
    import path from 'node:path';
    const root = process.env.STEER_FIXTURE_ROOT;
    export class DaemonClient {
      constructor(options) { this.clientId = options.clientId; this.isConnected = true; }
      async connect() {}
      async close() { this.isConnected = false; }
      getLastServerInfoMessage() { return {version: '0.18.0'}; }
      subscribeConnectionStatus() { return () => {}; }
      async fetchAgent() {
        return this.clientId === 'managed-start-check'
          ? {}
          : {agent: JSON.parse(fs.readFileSync(path.join(root, 'agent.json'), 'utf8'))};
      }
      async fetchAgentTimeline() { return {entries: [], hasOlder: false, hasNewer: false}; }
      async listTerminals() {
        const b = JSON.parse(fs.readFileSync(path.join(root, 'managed', 'terminal-steer-e2e.json'), 'utf8'));
        return {terminals: [{id: b.terminalId, workspaceId: b.terminalWorkspaceId}]};
      }
      async captureTerminal() {
        const delayFile = path.join(root, 'delay-capture');
        if (fs.existsSync(delayFile)) {
          const ms = Number(fs.readFileSync(delayFile, 'utf8').trim()) || 5700;
          await new Promise(resolve => setTimeout(resolve, ms));
        }
        const lines = JSON.parse(fs.readFileSync(path.join(root, 'screen.json'), 'utf8'));
        return {lines};
      }
      sendTerminalInput(terminalId, payload) {
        if (process.env.STEER_REJECT_IMAGE_WRITE && String(payload.data).includes(root)) throw Error('private transport detail '+root);
        fs.appendFileSync(path.join(root, 'terminal-writes.ndjson'), JSON.stringify({terminalId, data: payload.data, at: Date.now()}) + '\\n');
        const data = String(payload.data ?? '');
        if (data.startsWith('\\x1b[200~') && data.endsWith('\\x1b[201~')) {
          const text = data.slice(6, -6);
          const cur = JSON.parse(fs.readFileSync(path.join(root, 'screen.json'), 'utf8'));
          const next = cur.map(line => line.startsWith('❯') ? '❯ ' + text.split('\\n').at(-1) : line);
          fs.writeFileSync(path.join(root, 'screen.json'), JSON.stringify(next));
        } else if (data === '\\r') {
          const cur = JSON.parse(fs.readFileSync(path.join(root, 'screen.json'), 'utf8'));
          const next = cur.map(line => line.startsWith('❯') ? '❯ ' : line);
          fs.writeFileSync(path.join(root, 'screen.json'), JSON.stringify(next));
        }
      }
      async updateAgent() {}
    }
  `);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(PASEO_|TERMINAL_CHAT_|NODE_TEST_|NODE_CHANNEL_|CLAUDE_)/i.test(key)),
  );
  Object.assign(env, {
    NODE_OPTIONS: '',
    HOME: root,
    USERPROFILE: root,
    PASEO_HOME: process.env.PASEO_HOME || root,
    STEER_FIXTURE_ROOT: root,
    TERMINAL_CHAT_SDK_DIST: dist,
    TERMINAL_CHAT_RUNTIME: runtimeFile,
    TERMINAL_CHAT_REGISTRY: root,
    TERMINAL_CHAT_DAEMON_URL: run.runtime.url,
    TERMINAL_CHAT_LOG_DIR: root,
    PASEO_AGENT_ID: agentId,
    TERMINAL_CHAT_PASEO_CONFIG: configFile,
    TERMINAL_CHAT_NO_WATCH: '1',
    TERMINAL_CHAT_FORMAL_PROVIDER: '1',
    TERMINAL_CHAT_READY_TIMEOUT_MS: '50',
    ...extraEnv,
  });

  const preload = path.join(root, 'gate-attachments.mjs');
  if (gateAttachmentSave) fs.writeFileSync(preload, `
    import fs from 'node:fs/promises';
    import path from 'node:path';
    import {setTimeout as sleep} from 'node:timers/promises';
    const root = process.env.STEER_FIXTURE_ROOT;
    const gate = path.join(root, 'hold-attachment-save');
    const published = path.join(root, 'attachment-published');
    const rename = fs.rename.bind(fs);
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (!path.basename(to).startsWith('.message-')) return;
      try { await fs.access(gate); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
      await fs.writeFile(published, to);
      while (true) {
        try { await fs.access(gate); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
        await sleep(10);
      }
    };
  `);
  const child = spawn(process.execPath, [...(gateAttachmentSave ? ['--import', pathToFileURL(preload).href] : []), bridgePath, directFlag], {
    env,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exit = once(child, 'close');
  const messages = [];
  let stderr = '';
  readline.createInterface({input: child.stdout}).on('line', line => {
    try { messages.push(JSON.parse(line)); } catch {}
  });
  child.stderr.on('data', chunk => { stderr += chunk.toString('utf8'); });

  t.after(async () => {
    fs.rmSync(path.join(root, 'hold-attachment-save'), {force: true});
    if (!child.stdin.destroyed) child.stdin.end();
    const timer = setTimeout(() => child.kill(), 4000);
    try { await exit; } finally { clearTimeout(timer); }
    fs.rmSync(root, {recursive: true, force: true});
  });

  const send = row => child.stdin.write(JSON.stringify({jsonrpc: '2.0', ...row}) + '\n');
  send({id: 'init', method: 'initialize', params: {protocolVersion: 1}});
  const initialized = await waitFor(() => messages.find(m => m.id === 'init'), 'ACP initialize reply');
  assert.equal(initialized.result?.protocolVersion, 1);
  assert.equal(initialized.result.agentCapabilities.loadSession, true);
  const writes = () => fs.readFileSync(writesFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  const setScreen = lines => fs.writeFileSync(screenFile, JSON.stringify(lines));
  const appendTranscript = record => fs.appendFileSync(transcriptPath, JSON.stringify(record) + '\n');
  const appendStreamHook = event => {
    const streamDir = path.join(root, 'streams');
    fs.mkdirSync(streamDir, {recursive: true});
    const streamFile = path.join(streamDir, `${initial.terminalId}.${initial.runId}.ndjson`);
    fs.appendFileSync(streamFile, JSON.stringify({
      runId: initial.runId,
      session_id: claudeSessionId,
      receivedAt: Date.now(),
      ...event,
    }) + '\n');
  };
  const readDelivery = () => {
    const f = path.join(root, 'delivery', initial.runId + '.json');
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {entries: [], recordMap: {}};
  };

  return {
    root, sid, agentId, run, initial, claudeSessionId, transcriptPath,
    child, exit, messages, send, writes, setScreen, appendTranscript, appendStreamHook, readDelivery,
    getStderr: () => stderr,
  };
}

async function loadBoundSession(b) {
  b.send({id: 1, method: 'session/load', params: {sessionId: b.sid, cwd: b.root, mcpServers: directServers(b.run.runtime.url, b.agentId)}});
  const loaded = await waitFor(() => b.messages.find(m => m.id === 1), 'session/load reply');
  assert.ok(loaded.result);
  await waitFor(() => b.messages.find(m => m.method === '_terminal_chat/permission_bind' && m.params.runId === b.initial.runId), 'permission_bind');
  await waitFor(() => b.messages.find(m => m.method === 'session/update' && m.params?.update?.sessionUpdate === 'available_commands_update'), 'bound');
}

async function openAndStartTurn(b, {promptId = 10, messageId = 'msg-main', turnId = 'acp:msg-main', text = '初始主任务'} = {}) {
  await loadBoundSession(b);
  b.send({
    id: promptId,
    method: 'session/prompt',
    params: {sessionId: b.sid, messageId, turnId, prompt: [{type: 'text', text}]},
  });
  await waitFor(() => b.writes().some(w => w.data.includes(text)) && b.writes().some(w => w.data === '\r'), 'initial prompt written');
  b.appendTranscript({
    type: 'user',
    uuid: 'u-' + messageId,
    sessionId: b.claudeSessionId,
    timestamp: new Date().toISOString(),
    message: {role: 'user', content: text},
  });
  await waitFor(() => b.readDelivery().entries.find(e => e.id === messageId && e.state === 'delivered'), 'initial prompt delivered');
  return {promptId, messageId, turnId};
}

test('A & A2 (bridge): steers queue in order into active foreground turn, write without Esc, emit no user echo, and hold turn until all delivered + Stop', {timeout: 45000}, async t => {
  const b = await spawnSteerBridge(t);
  const {promptId, turnId} = await openAndStartTurn(b);
  const writesBefore = b.writes().length;

  const followUps = [
    {id: 'steer-a1', text: '第一条跟进'},
    {id: 'steer-a2', text: '第二条跟进'},
    {id: 'steer-a3', text: '第三条跟进'},
  ];
  for (const item of followUps) {
    b.send({
      method: '_terminal_chat/steer',
      params: {sessionId: b.sid, clientMessageId: item.id, expectedTurnId: turnId, prompt: [{type: 'text', text: item.text}]},
    });
  }

  for (const item of followUps) {
    const res = await waitFor(
      () => b.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === item.id),
      'steer_result ' + item.id,
    );
    assert.equal(res.params.accepted, true, JSON.stringify(res));
  }

  // Wait for first follow-up paste, then deliver all 3 in sequence via transcript.
  for (const item of followUps) {
    await waitFor(() => b.writes().slice(writesBefore).some(w => w.data.includes(item.text)), 'paste for ' + item.id);
    // While still verifying (before delivered), a Stop hook must NOT finish the turn prematurely.
    if (item.id === 'steer-a1') {
      b.appendStreamHook({hook_event_name: 'Stop', turn_id: 'hook-1'});
      await delay(200);
      assert.equal(b.messages.some(m => m.id === promptId), false, 'turn must NOT finish while steered entries are still pending');
    }
    b.appendTranscript({
      type: 'user',
      uuid: 'u-' + item.id,
      sessionId: b.claudeSessionId,
      timestamp: new Date().toISOString(),
      message: {role: 'user', content: item.text},
    });
    await waitFor(() => b.readDelivery().entries.find(e => e.id === item.id && e.state === 'delivered'), 'delivered ' + item.id);
  }

  // Verify exact terminal write order and zero Esc bytes.
  const pasteTexts = b.writes()
    .slice(writesBefore)
    .filter(w => w.data.startsWith('\x1b[200~'))
    .map(w => w.data.slice(6, -6));
  assert.deepEqual(pasteTexts, followUps.map(x => x.text));
  assert.equal(b.writes().some(w => w.data === '\x1b'), false, 'must NEVER send Esc during steer');

  // Verify zero live user_message_chunk echo for any steered message.
  const userChunks = b.messages.filter(m =>
    m.method === 'session/update' && m.params?.update?.sessionUpdate === 'user_message_chunk'
    && followUps.some(f => String(m.params.update.content?.text ?? '').includes(f.text)),
  );
  assert.equal(userChunks.length, 0, 'must NOT echo user_message_chunk for steered messages');

  // Verify delivery persistence holds all 4 entries.
  const delivery = b.readDelivery();
  for (const id of ['msg-main', 'steer-a1', 'steer-a2', 'steer-a3']) {
    assert.equal(delivery.entries.find(e => e.id === id)?.state, 'delivered');
  }

  // Turn must still be open until Claude sends final Stop after all steered entries delivered.
  assert.equal(b.messages.some(m => m.id === promptId), false, 'turn must remain open before final Stop');
  b.appendStreamHook({hook_event_name: 'Stop', turn_id: 'hook-final'});
  const finished = await waitFor(() => b.messages.find(m => m.id === promptId), 'turn completion after final Stop');
  assert.equal(finished.result?.stopReason, 'end_turn');
});

test('B1, B2, B4, B5, B6 (bridge): rejects idle, mismatched turnId, menu, permission, slash commands, invalid image, pending options, and retired mirror with zero writes', {timeout: 45000}, async t => {
  const b = await spawnSteerBridge(t);
  b.send({id: 1, method: 'session/load', params: {sessionId: b.sid, cwd: b.root, mcpServers: directServers(b.run.runtime.url, b.agentId)}});
  await waitFor(() => b.messages.find(m => m.id === 1), 'session/load reply');
  await waitFor(() => b.messages.find(m => m.method === 'session/update' && m.params?.update?.sessionUpdate === 'available_commands_update'), 'bound');

  const expectRejected = async (id, params) => {
    const writesBefore = b.writes().length;
    const entriesBefore = b.readDelivery().entries.length;
    b.send({method: '_terminal_chat/steer', params: {sessionId: b.sid, clientMessageId: id, ...params}});
    const res = await waitFor(
      () => b.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === id),
      'steer_result ' + id,
    );
    assert.equal(res.params.accepted, false, id + ' must be rejected, got ' + JSON.stringify(res));
    assert.equal(b.writes().length, writesBefore, id + ' must write 0 bytes to terminal');
    assert.equal(b.readDelivery().entries.length, entriesBefore, id + ' must enqueue 0 entries');
  };

  // B1: idle (no active foreground turn)
  await expectRejected('b1-idle', {expectedTurnId: 'acp:none', prompt: [{type: 'text', text: '空闲插入'}]});

  // Start an active foreground turn.
  b.send({id: 2, method: 'session/prompt', params: {sessionId: b.sid, messageId: 'm-1', turnId: 'acp:m-1', prompt: [{type: 'text', text: '任务一'}]}});
  await waitFor(() => b.writes().some(w => w.data.includes('任务一')), 'm-1 written');
  b.appendTranscript({type: 'user', uuid: 'u-m1', sessionId: b.claudeSessionId, timestamp: new Date().toISOString(), message: {role: 'user', content: '任务一'}});
  await waitFor(() => b.readDelivery().entries.find(e => e.id === 'm-1' && e.state === 'delivered'), 'm-1 delivered');

  // B2: mismatched expectedTurnId
  await expectRejected('b2-mismatch', {expectedTurnId: 'acp:old-turn', prompt: [{type: 'text', text: '旧轮号'}]});

  // B4a: terminal showing menu
  b.setScreen(['─'.repeat(60), '❯ 1. Yes', '  2. No', 'Enter to select · Esc to cancel', '─'.repeat(60)]);
  await expectRejected('b4-menu', {expectedTurnId: 'acp:m-1', prompt: [{type: 'text', text: '菜单时插入'}]});
  b.setScreen(['─'.repeat(60), '❯ ', '─'.repeat(60), 'esc to interrupt']);

  // B4b: pending interaction mailbox
  const interactionFile = path.join(b.root, 'interactions', b.initial.runId, 'ask-1.json');
  await atomicJson(interactionFile, {
    id: 'ask-1',
    state: 'pending',
    questionIndex: 0,
    context: {sessionId: b.sid, terminalId: b.initial.terminalId, runEpoch: b.initial.runId, claudeSessionId: b.claudeSessionId},
    params: {sessionId: b.sid, toolCall: {toolCallId: 'tool-ask', title: 'AskUserQuestion'}, options: [{optionId: 'yes', name: 'Yes', kind: 'allow_once'}]},
  });
  await expectRejected('b4-perm', {expectedTurnId: 'acp:m-1', prompt: [{type: 'text', text: '权限卡时插入'}]});
  fs.unlinkSync(interactionFile);

  // B5: settings, local, and slash commands
  for (const [id, cmd] of [
    ['b5-model', '/model sonnet'],
    ['b5-compact', '/compact'],
    ['b5-restart', '/restart-terminal'],
    ['b5-fast', '/fast on'],
    ['b5-slash', '/context'],
  ]) {
    await expectRejected(id, {expectedTurnId: 'acp:m-1', prompt: [{type: 'text', text: cmd}]});
  }

  // B5: unsupported attachment / invalid image
  await expectRejected('b5-bad-image', {
    expectedTurnId: 'acp:m-1',
    prompt: [{type: 'image', mimeType: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64')}],
  });
  await expectRejected('b5-bad-block', {
    expectedTurnId: 'acp:m-1',
    prompt: [{type: 'uploaded_file', id: 'f1', fileName: 'x.txt', mimeType: 'text/plain', size: 1, path: 'C:/x.txt'}],
  });

  // B6: managed pending options (change model via session/set_config_option)
  const currentModel = b.initial.effectiveOptions?.model ?? 'claude-opus-4-6';
  const nextModel = currentModel === 'claude-sonnet-4-6' ? 'claude-opus-4-6' : 'claude-sonnet-4-6';
  b.send({id: 3, method: 'session/set_config_option', params: {sessionId: b.sid, configId: 'model', value: nextModel}});
  await waitFor(() => b.messages.find(m => m.id === 3), 'set_config_option reply');
  await expectRejected('b6-pending-opt', {expectedTurnId: 'acp:m-1', prompt: [{type: 'text', text: '待切换配置时插入'}]});

  // B6: retired mirror env
  const bRetired = await spawnSteerBridge(t, {extraEnv: {TERMINAL_CHAT_ID: 'legacy-mirror'}});
  bRetired.send({
    method: '_terminal_chat/steer',
    params: {sessionId: bRetired.sid, clientMessageId: 'b6-retired', expectedTurnId: 'acp:m-1', prompt: [{type: 'text', text: '退役镜像'}]},
  });
  const retiredRes = await waitFor(
    () => bRetired.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === 'b6-retired'),
    'retired steer_result',
  );
  assert.equal(retiredRes.params.accepted, false);
  assert.equal(bRetired.writes().length, 0);

  // B6: unbound session (load unknown sessionId with no intent/managed file)
  const bUnbound = await spawnSteerBridge(t);
  const ghostSid = 'terminal-unbound-ghost';
  bUnbound.send({id: 1, method: 'session/load', params: {sessionId: ghostSid, cwd: bUnbound.root, mcpServers: directServers(bUnbound.run.runtime.url, bUnbound.agentId)}});
  await waitFor(() => bUnbound.messages.find(m => m.id === 1), 'unbound session/load reply');
  bUnbound.send({
    method: '_terminal_chat/steer',
    params: {sessionId: ghostSid, clientMessageId: 'b6-unbound', expectedTurnId: 'acp:none', prompt: [{type: 'text', text: '未绑定会话'}]},
  });
  const unboundRes = await waitFor(
    () => bUnbound.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === 'b6-unbound'),
    'unbound steer_result',
  );
  assert.equal(unboundRes.params.accepted, false);
  assert.equal(bUnbound.writes().length, 0);

  // B3 (real bridge): steer sent while cancelling is rejected with zero writes
  const bCancel = await spawnSteerBridge(t, {extraEnv: {TERMINAL_CHAT_FORMAL_PROVIDER: '0'}});
  const cancelTurn = await openAndStartTurn(bCancel, {promptId: 20, messageId: 'm-cancel', turnId: 'acp:m-cancel', text: '准备取消的任务'});
  const cancelWritesBefore = bCancel.writes().length;
  bCancel.send({id: 21, method: 'session/cancel', params: {sessionId: bCancel.sid}});
  bCancel.send({
    method: '_terminal_chat/steer',
    params: {sessionId: bCancel.sid, clientMessageId: 'b3-window', expectedTurnId: cancelTurn.turnId, prompt: [{type: 'text', text: '取消窗口内插入'}]},
  });
  const cancelRes = await waitFor(
    () => bCancel.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === 'b3-window'),
    'b3-window steer_result',
  );
  assert.equal(cancelRes.params.accepted, false);
  assert.equal(bCancel.writes().slice(cancelWritesBefore).some(w => w.data.includes('取消窗口内插入')), false);
});

test('B3 (activity): rejects steer while cancelling, inside 600ms cancel window, and during formal confirmedCancel', {timeout: 15000}, async t => {
  const queue = {
    state: {entries: [{id: 'm1', state: 'delivered'}]},
    inspect: async () => ({ready: true, box: true, busy: true}),
    escape: async () => true,
    pauseQueue: async () => {},
    resumeQueue() {},
    freezeWritten() {},
    freezeQueued() {},
    stopPending: () => ({count: 0, previews: []}),
    closeCards() {},
    card() {},
  };

  // Non-formal 600ms cancel window
  const nonFormal = new Activity({queue, formal: false, result() {}, fail() {}, emit() {}, pollMs: 60000, windowMs: 600});
  const formal = new Activity({queue, formal: true, result() {}, fail() {}, emit() {}, pollMs: 60000, stopTimeoutMs: 5000});
  t.after(async () => {
    await nonFormal.close();
    await formal.close();
  });
  nonFormal.open(1, [{id: 'm1'}], 'acp:m1');
  assert.equal(nonFormal.canSteer('acp:m1'), true);
  await nonFormal.cancel();
  assert.ok(nonFormal.cancelTimer, 'cancel window timer must be active');
  assert.equal(nonFormal.canSteer('acp:m1'), false, 'must reject steer inside 600ms cancel window');
  await nonFormal.close();

  // Formal confirmedCancel
  formal.open(2, [{id: 'm1'}], 'acp:m1');
  assert.equal(formal.canSteer('acp:m1'), true);
  const cancelPromise = formal.cancel();
  await delay(20);
  assert.equal(formal.canSteer('acp:m1'), false, 'must reject steer while formal confirmedCancel is in flight');
  formal.record({type: 'user', message: {content: '[Request interrupted by user]'}});
  await cancelPromise;
  assert.equal(formal.canSteer('acp:m1'), false, 'must reject steer after turn cancelled');
  await formal.close();
});

test('C (delivery + activity): failed steered delivery (unverified/expired) behaves like normal entry and survives restart recovery', {timeout: 20000}, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-steer-c-'));
  const transcriptPath = path.join(dir, 'transcript.jsonl');
  fs.writeFileSync(transcriptPath, '');
  const cards = [];
  const results = [];
  const failures = [];
  const writes = [];
  let now = 1000;
  let recovered;

  const queue = new DeliveryQueue({
    directory: dir,
    terminalId: 'term-c',
    runId: 'run-c',
    managed: true,
    now: () => now,
    verifyMs: 200,
    pollMs: 20,
    pause: async () => {},
    inspect: async () => ({ready: true, reason: 'ready', box: true, busy: true, sessionId: 'cs-1', transcriptPath}),
    write: async (_tid, data) => { writes.push(data); },
    emit: u => cards.push(u),
  });

  const activity = new Activity({
    queue,
    formal: true,
    now: () => now,
    pollMs: 60000,
    result: (...args) => results.push(args),
    fail: (...args) => failures.push(args),
    emit() {},
  });
  t.after(async () => {
    await activity.close();
    await queue.close();
    await recovered?.close();
    fs.rmSync(dir, {recursive: true, force: true});
  });

  // Deliver initial m1
  const e1 = queue.enqueue({prompt: [{type: 'text', text: '主消息'}], messageId: 'm1'}, 1);
  activity.open(1, e1, 'acp:m1');
  await queue.step();
  fs.appendFileSync(transcriptPath, JSON.stringify({type: 'user', uuid: 'u-m1', sessionId: 'cs-1', timestamp: new Date(now).toISOString(), message: {role: 'user', content: '主消息'}}) + '\n');
  await queue.step();
  assert.equal(queue.findEntry('m1').state, 'delivered');

  // Steer s1 and let it fail verification (unverified) AFTER Claude fires Stop
  const e2 = queue.enqueue({prompt: [{type: 'text', text: '会未核实的跟进'}], messageId: 's1'}, 1);
  activity.append(e2);
  await queue.step();
  assert.equal(queue.findEntry('s1').state, 'verifying');

  // Stop fires while s1 is verifying -> held until s1 settles
  activity.hook({hook_event_name: 'Stop', turn_id: 't-1'});
  assert.equal(results.length, 0);

  // Advance time past verifyMs -> s1 becomes unverified, card turns failed, turn completes (not hung!)
  now += 500;
  await queue.step();
  activity.checkDelivery();
  assert.equal(queue.findEntry('s1').state, 'unverified');
  assert.ok(cards.some(c => c.toolCallId === 'delivery-s1' && c.status === 'failed'), 'unverified steered entry must emit failed delivery card');
  assert.equal(results.length, 1, 'turn must finish cleanly once steered entry settles');
  assert.equal(results[0][1], 'end_turn');
  assert.equal(failures.length, 0);

  // Restart recovery: enqueue another steered entry s2 in verifying state, reload DeliveryQueue from disk
  const e3 = queue.enqueue({prompt: [{type: 'text', text: '重启前已写入的跟进'}], messageId: 's2'}, 2);
  await queue.step();
  assert.equal(queue.findEntry('s2').state, 'verifying');
  await queue.close();

  recovered = new DeliveryQueue({
    directory: dir,
    terminalId: 'term-c',
    runId: 'run-c',
    managed: true,
    now: () => now,
    verifyMs: 20000,
    pollMs: 60000,
    inspect: async () => ({ready: true, reason: 'ready', box: true, busy: false, sessionId: 'cs-1', transcriptPath}),
    write: async () => {},
    emit() {},
  });
  const entry = recovered.findEntry('s2');
  assert.ok(entry, 'steered entry must survive restart in delivery store');
  assert.equal(entry.state, 'verifying');
  assert.equal(entry.recovered, true);

  // Receipt arrives after restart -> settles as delivered
  fs.appendFileSync(transcriptPath, JSON.stringify({type: 'user', uuid: 'u-s2', sessionId: 'cs-1', timestamp: new Date(now).toISOString(), message: {role: 'user', content: '重启前已写入的跟进'}}) + '\n');
  assert.equal(recovered.match(entry), true);
  assert.equal(recovered.findEntry('s2').state, 'delivered');
});

const fixtureImage = {type: 'image', mimeType: 'image/png', data: Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')};
const rejectedImage = {...fixtureImage, data: 'AAAA'};
const imagePrompt = [{type: 'text', text: '后续消息'}, fixtureImage];

function sendSteer(b, turnId, clientMessageId, options = {}) {
  b.send({method: '_terminal_chat/steer', params: {sessionId: b.sid, expectedTurnId: turnId, clientMessageId, prompt: imagePrompt, ...options}});
  return () => b.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === clientMessageId)?.params;
}

function attachmentFixture(b) {
  const root = path.join(b.root, 'attachments');
  const agent = path.join(root, b.agentId);
  const files = () => fs.existsSync(agent) ? fs.readdirSync(agent).sort() : [];
  const checkSweep = async () => assert.deepEqual(await sweep({root, keepAgentIds: [b.agentId], olderThanMs: 0}), {removed: []});
  return {root, files, checkSweep};
}

test('Steer rejects draft and transcript-view frames, while a transient no-prompt frame can enqueue', {timeout: 15000}, async t => {
  const b = await spawnSteerBridge(t);
  const {turnId} = await openAndStartTurn(b);
  const prompt = [{type: 'text', text: '允许的后续消息'}];
  for (const [id, lines, accepted, reason] of [
    ['draft', ['─'.repeat(60), '❯ local draft', '─'.repeat(60), 'esc to interrupt'], false, /未发送/],
    ['transcript', ['Showing detailed transcript'], false, /详细记录/],
    ['no-prompt', ['rendering'], true, /^$/],
  ]) {
    await t.test(id, async () => {
      b.setScreen(lines);
      const reply = await waitFor(sendSteer(b, turnId, id, {prompt}), id);
      assert.equal(reply.accepted, accepted);
      assert.match(reply.reason, reason);
    });
  }
});

test('partially rejected Steer images roll back their manifest and do not remove an idempotent replay', {timeout: 15000}, async t => {
  const b = await spawnSteerBridge(t);
  const {turnId} = await openAndStartTurn(b);
  const {root, files, checkSweep} = attachmentFixture(b);
  const prompt = [...imagePrompt, rejectedImage];
  const original = await saveImages({agentId: b.agentId, messageKey: 'existing', blocks: prompt}, {root});
  const retained = files();
  assert.equal(original.paths.length, 1);
  assert.equal(retained.length, 2);
  for (const id of ['existing', 'new-rejected']) {
    const result = await waitFor(sendSteer(b, turnId, id, {prompt}), id);
    assert.equal(result.accepted, false);
    assert.match(result.reason, /已接受 0 张图片.*第 2 张.*整条消息未送出/);
    assert.ok(!result.reason.includes(root) && !result.reason.includes(fixtureImage.data));
    assert.deepEqual(files(), retained);
    await checkSweep();
  }
  assert(!b.readDelivery().entries.some(e => ['existing', 'new-rejected'].includes(e.id)));
});

test('one image warning reports exact ordinals after normal prompt enqueue', {timeout: 20000}, async t => {
  const b = await spawnSteerBridge(t);
  await loadBoundSession(b);
  const prompt = [];
  for (let ordinal = 1; ordinal <= 9; ++ordinal) {
    const image = ordinal === 5 ? rejectedImage : ordinal === 2 ? {...fixtureImage, mimeType:b.root} : fixtureImage;
    prompt.push({type:'text', text:'图 '+ordinal}, image);
  }
  b.send({id:2, method:'session/prompt', params:{sessionId:b.sid, messageId:'mixed-nine', prompt}});
  const warnings = () => b.messages.filter(m => m.method === '_terminal_chat/notice' && m.params?.id === 'image-rejection-mixed-nine');
  const warning = await waitFor(() => warnings()[0], 'partial image warning');
  await waitFor(() => b.writes().some(w => w.data === '\r'), 'partial image paste and enter');
  assert.equal(warnings().length, 1);
  assert.equal(warning.params.level, 'warning');
  assert.match(warning.params.message, /已接受 6 张图片.*第 2 张.*第 5 张.*第 9 张.*其余内容会继续尝试发送.*只补发/);
  assert.ok(!warning.params.message.includes(b.root) && !warning.params.message.includes(fixtureImage.data));
  assert.equal(b.readDelivery().entries.filter(e => e.id === 'mixed-nine').length, 1);
  assert.equal(b.readDelivery().entries.find(e => e.id === 'mixed-nine').attachmentPaths.length, 6);
  assert.equal(b.writes().length, 2);
});

test('an uncertain image write keeps the transport path out of its host card and delivery diagnostic', {timeout: 20000}, async t => {
  const b = await spawnSteerBridge(t, {extraEnv:{STEER_REJECT_IMAGE_WRITE:'1'}});
  await loadBoundSession(b);
  b.send({id:2, method:'session/prompt', params:{sessionId:b.sid, messageId:'uncertain', prompt:imagePrompt}});
  const card = await waitFor(() => b.messages.find(m => m.params?.update?.toolCallId === 'delivery-uncertain' && m.params.update.status === 'failed'), 'unconfirmed image card');
  assert.match(card.params.update.title, /送达待核实/);
  assert.match(card.params.update.content[0].content.text, /先核对/);
  assert.ok(!JSON.stringify(card).includes('private transport detail'));
  const diagnostic = await waitFor(() => {
    const file = fs.readdirSync(b.root).find(n => n.startsWith('terminal-chat-bridge-') && n.endsWith('.ndjson'));
    if (!file) return undefined;
    const rows = fs.readFileSync(path.join(b.root, file),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    return rows.find(row => row.event === 'delivery-state' && row.id === 'uncertain' && row.state === 'unverified');
  }, 'unconfirmed image diagnostic');
  assert.ok(!JSON.stringify(diagnostic).includes('private transport detail'));
  assert.equal(b.writes().length, 0);
});

for (const reason of ['ttl', 'turn ended', 'permission', 'transport closed', 'cancelled prompt', 'empty prompt']) {
  test('rejected image save cleans up the manifest and images after '+reason, {timeout: 15000}, async t => {
    const b = await spawnSteerBridge(t, {gateAttachmentSave: true});
    const plainPrompt = reason.endsWith('prompt');
    const emptyPrompt = reason === 'empty prompt';
    let turnId;
    if (plainPrompt) {
      b.send({id: 1, method: 'session/load', params: {sessionId: b.sid, cwd: b.root, mcpServers: directServers(b.run.runtime.url, b.agentId)}});
      await waitFor(() => b.messages.find(m => m.method === '_terminal_chat/permission_bind'), 'bound');
    } else ({turnId} = await openAndStartTurn(b));
    const {files, checkSweep} = attachmentFixture(b);
    const gate = path.join(b.root, 'hold-attachment-save');
    fs.writeFileSync(gate, '');
    let reply;
    if (plainPrompt) {
      b.send({id: 12, method: 'session/prompt', params: {sessionId: b.sid, messageId: 'aborted-image', prompt: emptyPrompt ? [rejectedImage] : imagePrompt}});
    } else reply = sendSteer(b, turnId, 'blocked-image', reason === 'ttl' ? {ttlMs: 1000} : {});
    await waitFor(() => fs.existsSync(path.join(b.root, 'attachment-published')), 'manifest published');
    assert.equal(files().length, emptyPrompt ? 1 : 2);
    if (reason === 'ttl') {
      assert.match((await waitFor(reply, 'expired before save resumes')).reason, /超时/);
    } else if (reason === 'turn ended') {
      b.appendStreamHook({hook_event_name: 'Stop', turn_id: 'finished'});
      await waitFor(() => b.messages.find(m => m.id === 10 && m.result?.stopReason === 'end_turn'), 'foreground finished');
    } else if (reason === 'permission') {
      await atomicJson(path.join(b.root, 'interactions', b.initial.runId, 'pending.json'), {id: 'pending', state: 'pending'});
    } else if (reason === 'transport closed') {
      b.child.stdin.end();
      await delay(75);
    } else if (reason === 'cancelled prompt') {
      b.send({id: 13, method: 'session/cancel', params: {sessionId: b.sid}});
      await waitFor(() => b.messages.find(m => m.id === 13), 'cancel processed');
    }
    fs.unlinkSync(gate);
    if (reason === 'transport closed') {
      assert.equal((await b.exit)[0], 0);
    } else if (emptyPrompt) {
      assert((await waitFor(() => b.messages.find(m => m.id === 12), 'failed image prompt')).error);
    } else if (plainPrompt) {
      assert.equal((await waitFor(() => b.messages.find(m => m.id === 12), 'cancelled image prompt')).result?.stopReason, 'cancelled');
    } else assert.equal((await waitFor(reply, 'steer rejected')).accepted, false);
    await waitFor(() => files().length === 0, 'only this message files should be rolled back', 1500);
    await checkSweep();
    assert(!b.readDelivery().entries.some(e => ['blocked-image', 'aborted-image'].includes(e.id)));
  });
}

test('external turns from the visible terminal block hot upgrade until Stop or bridge exit', {timeout: 15000}, async t => {
  const b = await spawnSteerBridge(t, {hiddenTerminal: false, extraEnv: {TERMINAL_CHAT_HOT_STATE_ROOT: 'test'}});
  const {promptId} = await openAndStartTurn(b);
  b.appendStreamHook({hook_event_name: 'Stop', turn_id: 'finish-acp'});
  await waitFor(() => b.messages.find(m => m.id === promptId && m.result?.stopReason === 'end_turn'), 'ACP foreground ended');
  const folder = path.join(b.root, 'foreground');
  const files = () => fs.existsSync(folder) ? fs.readdirSync(folder).filter(n => n.endsWith('.json')) : [];
  for (const turn_id of ['manual-first', 'manual-second']) {
    b.appendStreamHook({hook_event_name: 'UserPromptSubmit', turn_id});
    await waitFor(() => b.messages.some(m => m.method === '_terminal_chat/turn' && m.params.turnId === 'work-'+turn_id && m.params.state === 'started'), 'external turn started');
    await waitFor(() => files().length === 1, 'external foreground marker');
    assert.deepEqual(await activeUpgradeWork(b.root), [{kind: 'foreground', id: files()[0]}]);
    if (turn_id === 'manual-first') {
      b.appendStreamHook({hook_event_name: 'Stop', turn_id});
      await waitFor(() => files().length === 0, 'external foreground marker removed on Stop');
    }
  }
  b.child.stdin.end();
  assert.equal((await b.exit)[0], 0);
  assert.deepEqual(files(), []);
});

test('retiring a visible terminal session removes its external foreground marker', {timeout: 15000}, async t => {
  const b = await spawnSteerBridge(t, {hiddenTerminal: false, extraEnv: {TERMINAL_CHAT_HOT_STATE_ROOT: 'test'}});
  const {promptId} = await openAndStartTurn(b);
  b.appendStreamHook({hook_event_name: 'Stop', turn_id: 'finish-acp'});
  await waitFor(() => b.messages.find(m => m.id === promptId && m.result?.stopReason === 'end_turn'), 'ACP foreground ended');
  b.appendStreamHook({hook_event_name: 'UserPromptSubmit', turn_id: 'retire'});
  await waitFor(() => b.messages.some(m => m.method === '_terminal_chat/turn' && m.params.turnId === 'work-retire'), 'external turn started');
  assert.equal((await activeUpgradeWork(b.root)).length, 1);
  b.send({id: 2, method: 'session/load', params: {sessionId: 'terminal-following-session', cwd: b.root, mcpServers: directServers(b.run.runtime.url, b.agentId)}});
  await waitFor(() => b.messages.find(m => m.id === 2), 'replacement session returned');
  assert.deepEqual(await activeUpgradeWork(b.root), []);
});

test('RW1-1 / B7 (bridge + server): timed-out steer produces zero terminal writes even after slow captureTerminal resumes', {timeout: 45000}, async t => {
  const bridge = await spawnSteerBridge(t);
  const {turnId} = await openAndStartTurn(bridge);
  const writesBefore = bridge.writes().length;
  const events = [];
  const steer = new SteerSession('rw1-host-session', event => events.push(event), {enabled: true});
  steer.open(bridge.sid, message => bridge.send(message));
  steer.observeTurn({type: 'session.turn', sessionId: 'rw1-host-session', state: 'started', turnId});

  const screenDelay = path.join(bridge.root, 'delay-capture');
  fs.writeFileSync(screenDelay, '5700');
  const text = 'rw1-timeout: must never reach the terminal';
  await steer.submit({prompt: {clientMessageId: 'rw1-late', input: {type: 'message', content: [{type: 'text', text}]}}});
  assert.equal(events.length, 1);
  assert.equal(events[0].result.type, 'failed');
  assert.equal(events[0].result.error.code, 'STEER_UNAVAILABLE');
  assert.match(events[0].result.error.message, /超时/);
  assert.equal(bridge.writes().length, writesBefore);
  fs.unlinkSync(screenDelay);

  const late = await waitFor(
    () => bridge.messages.find(m => m.method === '_terminal_chat/steer_result' && m.params.clientMessageId === 'rw1-late'),
    'late bridge steer_result',
    10000,
  );
  steer.receive(late.method, late.params);
  if (late.params.accepted) {
    await waitFor(() => bridge.writes().slice(writesBefore).some(w => w.data === '\r'), 'late terminal submit');
  } else {
    await delay(200);
  }
  const added = bridge.writes().slice(writesBefore);
  assert.equal(late.params.accepted, false, 'bridge must reject expired steer');
  assert.equal(events.length, 1, 'late steer_result must not emit a second prompt_result');
  assert.deepEqual(added, [], 'a timed-out steer must produce zero terminal writes');
  assert.equal(bridge.readDelivery().entries.some(e => e.id === 'rw1-late'), false, 'timed-out steer must not enqueue into DeliveryQueue');
});

test('RW1-2 / B2 (server + real bridge): queued follow-up bound to turn A fails with zero writes when turn switches to turn B', {timeout: 45000}, async t => {
  // Part A: server lane unit check — stale steer admitted in turn-A must not dispatch to turn-B
  const unitResults = [];
  const unitSends = [];
  const unitSteer = new SteerSession('rw1-unit-host', event => unitResults.push(event), {enabled: true});
  unitSteer.open('native-unit', message => unitSends.push(message.params));
  const unitTurn = (state, id) => unitSteer.observeTurn({type: 'session.turn', sessionId: 'rw1-unit-host', state, turnId: id});
  const unitSubmit = id => unitSteer.submit({prompt: {clientMessageId: id, input: {type: 'message', content: [{type: 'text', text: id}]}}});
  const unitReply = (id, accepted) => unitSteer.receive('_terminal_chat/steer_result', {sessionId: 'native-unit', clientMessageId: id, accepted});

  unitTurn('started', 'turn-A');
  const uFirst = unitSubmit('u-first');
  await waitFor(() => unitSends.length === 1, 'unit first dispatched');
  const uSecond = unitSubmit('u-second');
  unitTurn('completed', 'turn-A');
  unitTurn('started', 'turn-B');
  unitReply('u-first', false);
  await uFirst;
  await waitFor(() => unitSends.length === 2 || unitResults.length === 2, 'unit second settled or dispatched');
  if (unitSends.length === 2) unitReply('u-second', true);
  await uSecond;
  assert.equal(unitSends.length, 1, 'stale steer admitted during turn A must not dispatch to turn B');
  assert.deepEqual(
    unitResults.map(e => [e.clientMessageId, e.result.type, e.result.error?.code]),
    [['u-first', 'failed', 'STEER_UNAVAILABLE'], ['u-second', 'failed', 'STEER_UNAVAILABLE']],
  );

  // Part B: real bridge end-to-end wire check
  const bridge = await spawnSteerBridge(t);
  const {turnId, promptId} = await openAndStartTurn(bridge);
  const hostSession = 'rw1-wire-session';
  const results = [];
  const sends = [];
  const steer = new SteerSession(hostSession, event => results.push(event), {enabled: true});
  steer.open(bridge.sid, message => {
    sends.push(message.params);
    if (message.params.clientMessageId !== 'wire-first') bridge.send(message);
  });
  const turn = (state, id) => steer.observeTurn({type: 'session.turn', sessionId: hostSession, state, turnId: id});
  const submit = (id, text) => steer.submit({prompt: {clientMessageId: id, input: {type: 'message', content: [{type: 'text', text}]}}});

  turn('started', turnId);
  const first = submit('wire-first', 'held first request');
  await waitFor(() => sends.length === 1, 'wire first dispatched');
  const second = submit('wire-second', '指向上一轮的跟进');

  bridge.appendStreamHook({hook_event_name: 'Stop', turn_id: 'hook-old'});
  const finished = await waitFor(() => bridge.messages.find(message => message.id === promptId), 'turn A finished');
  assert.equal(finished.result?.stopReason, 'end_turn');
  turn('completed', turnId);

  const nextTurnId = 'acp:turn-new';
  bridge.send({id: 11, method: 'session/prompt', params: {sessionId: bridge.sid, messageId: 'turn-new', turnId: nextTurnId, prompt: [{type: 'text', text: '新一轮任务'}]}});
  await waitFor(
    () => bridge.writes().some(w => w.data.includes('新一轮任务')) && bridge.writes().filter(w => w.data === '\r').length === 2,
    'turn B starts and submits',
  );
  bridge.appendTranscript({
    type: 'user',
    uuid: 'u-turn-new',
    sessionId: bridge.claudeSessionId,
    timestamp: new Date().toISOString(),
    message: {role: 'user', content: '新一轮任务'},
  });
  await waitFor(() => bridge.readDelivery().entries.some(entry => entry.id === 'turn-new' && entry.state === 'delivered'), 'turn B delivered');
  turn('started', nextTurnId);

  const writesBefore = bridge.writes().length;
  steer.receive('_terminal_chat/steer_result', {sessionId: bridge.sid, clientMessageId: 'wire-first', accepted: false});
  await first;

  const reply = await waitFor(
    () => results.find(event => event.clientMessageId === 'wire-second')
      || bridge.messages.find(message => message.method === '_terminal_chat/steer_result' && message.params.clientMessageId === 'wire-second'),
    'wire second result',
  );
  if (reply.method) {
    steer.receive(reply.method, reply.params);
    if (reply.params.accepted) await waitFor(() => bridge.writes().slice(writesBefore).some(w => w.data === '\r'), 'wrong-turn submit');
  }
  await second;
  const added = bridge.writes().slice(writesBefore).map(w => w.data);
  assert.deepEqual(added, [], 'request originating in turn A must produce zero writes in turn B');
  assert.equal(results.find(event => event.clientMessageId === 'wire-second')?.result.type, 'failed');
  assert.equal(results.find(event => event.clientMessageId === 'wire-second')?.result.error?.code, 'STEER_UNAVAILABLE');
  assert.equal(bridge.readDelivery().entries.some(entry => entry.id === 'wire-second'), false, 'stale steer must not enqueue into turn B');
});

test('RW1-3 / D & C (activity): ordinary prompt StopFailure and Stop survive stale busy poll before delivery confirmation', {timeout: 10000}, async () => {
  // Subcase A: StopFailure on ordinary prompt
  {
    const failures = [];
    const returns = [];
    let now = 100;
    const entry = {id: 'ordinary-message', state: 'verifying', attemptAt: now};
    const queue = {
      state: {entries: [entry]},
      inspect: async () => ({busy: true}),
      resumeQueue() {},
      closeCards() {},
    };
    const activity = new Activity({
      queue, now: () => now, formal: true, pollMs: 60000, emit() {},
      result: (...args) => returns.push(args), fail: (...args) => failures.push(args),
    });
    try {
      activity.open('ordinary-rpc', [entry]);
      activity.hook({hook_event_name: 'UserPromptSubmit', turn_id: 'ordinary-hook-turn'});
      activity.hook({hook_event_name: 'StopFailure', turn_id: 'ordinary-hook-turn', error: 'terminal failed'});
      assert.equal(failures.length, 0);
      await activity.poll();
      now += 1;
      entry.state = 'delivered';
      entry.finishedAt = now;
      activity.checkDelivery();
      assert.deepEqual(failures, [['ordinary-rpc', {type: 'StopFailure', message: 'Claude 本轮出错。消息已送达，请查看终端后再继续。'}]]);
      assert.deepEqual(returns, []);
      assert.equal(activity.active, null);
    } finally {
      await activity.close();
    }
  }

  // Subcase B: Stop on ordinary prompt
  {
    const failures = [];
    const returns = [];
    let now = 200;
    const entry = {id: 'ordinary-stop-message', state: 'verifying', attemptAt: now};
    const queue = {
      state: {entries: [entry]},
      inspect: async () => ({busy: true}),
      resumeQueue() {},
      closeCards() {},
    };
    const activity = new Activity({
      queue, now: () => now, formal: true, pollMs: 60000, emit() {},
      result: (...args) => returns.push(args), fail: (...args) => failures.push(args),
    });
    try {
      activity.open('ordinary-stop-rpc', [entry]);
      activity.hook({hook_event_name: 'UserPromptSubmit', turn_id: 'ordinary-stop-turn'});
      activity.hook({hook_event_name: 'Stop', turn_id: 'ordinary-stop-turn'});
      assert.equal(returns.length, 0);
      await activity.poll();
      now += 1;
      entry.state = 'delivered';
      entry.finishedAt = now;
      activity.checkDelivery();
      assert.deepEqual(returns, [['ordinary-stop-rpc', 'end_turn']]);
      assert.deepEqual(failures, []);
      assert.equal(activity.active, null);
    } finally {
      await activity.close();
    }
  }
});
