import assert from 'node:assert/strict';
import {ChildProcess, execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash, randomUUID} from 'node:crypto';
import {createRequire, registerHooks} from 'node:module';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {after, test} from 'node:test';
import {disposeApply, disposePreview} from '../../deploy/maintenance/dispose.mjs';
import {classifyMaintenance} from '../../stage/terminal-chat/maintenance/index.mjs';
import {disposeApplyOnline, disposePreviewOnline, readServiceState} from '../../stage/terminal-chat/maintenance/dispose-core.mjs';
import {saveImages} from '../../stage/terminal-chat/attachments.mjs';
import {DeliveryQueue} from '../../stage/terminal-chat/delivery.mjs';
import {register} from '../../stage/terminal-chat/hook/register.mjs';
import {atomicJson, withRegistrationLock} from '../../stage/terminal-chat/registration.mjs';
import {AT, BODY_MARKER, createPf1Harness, createTemplatePool, payload, put, readJson} from './plugin-p1-pf1-fixtures.mjs';
import {cleanupAttachments as historicalCleanupAttachments} from './fixtures/historical/attachment-retention-9fef8bc.mjs';
import {HistoricalManagedOwnerMcp} from './fixtures/historical/managed-owner-mcp-availability-8961bec-parent.mjs';

const require = createRequire(new URL('../../deploy/plugin-p1/package.json', import.meta.url));
const packageUrls = new Map(['zod', '@getpaseo/plugin'].map(name => [name, pathToFileURL(require.resolve(name)).href]));
registerHooks({
  resolve(spec, context, next) {
    if (packageUrls.has(spec)) return {url: packageUrls.get(spec), shortCircuit: true};
    return next(spec, context);
  },
});
const service = await import('../../stage/terminal-chat/server/cleanup-service.mjs');
const {createCleanupHandlers, registerCleanupReadingsAndActions, spawnCleanupWorker} = service;

const execFileAsync = promisify(execFile);
const STAGE_DIR = path.resolve(import.meta.dirname, '../../stage/terminal-chat');
const PRELOAD_URL = pathToFileURL(path.join(import.meta.dirname, 'coordinator-flow-preload.mjs')).href;
const PNG_BLOCK = {type: 'image', mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j0F0AAAAASUVORK5CYII='};
const REDACT_MARKER = 'UI2B-SECRET-MARKER-5c71d2';
const SLOW = {timeout: 300000};
const pool = createTemplatePool();
after(() => pool.dispose());

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function treeHashes(root) {
  const out = {};
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (entry.isDirectory()) {out[rel + '/'] = 'dir'; walk(full); continue;}
      out[rel] = sha256(fs.readFileSync(full));
    }
  }
  walk(root);
  return out;
}

async function runCoordinatorOnce(h) {
  const runtimeFile = path.join(h.s.state, 'ui2b-coordinator-runtime.json');
  const sdkFile = path.join(h.s.state, 'ui2b-coordinator-sdk.json');
  await atomicJson(runtimeFile, {registry: h.s.registry, managedEnabled: true, hiddenTerminal: true, nativeMcpPrivateRoot: h.s.privateRoot});
  await atomicJson(sdkFile, {terminals: [], calls: path.join(h.s.state, 'ui2b-coordinator-calls.ndjson'), version: '0.16.2', agents: {}});
  const env = {
    SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: h.s.state, TMP: h.s.state,
    USERPROFILE: h.s.home, HOME: h.s.home, TERMINAL_CHAT_RUNTIME: runtimeFile, M6_COORDINATOR_FLOW_FIXTURE: sdkFile,
  };
  await execFileAsync(process.execPath, ['--import', PRELOAD_URL, path.join(STAGE_DIR, 'coordinator.mjs'), '--terminal-chat-direct-mcp',
    '--registry', h.s.registry, '--url', 'ws://127.0.0.1:1/ws', '--once'], {env, windowsHide: true, timeout: 15000});
}

async function rebuildBindings(h) {
  fs.writeFileSync(h.ledgerFile, '{"v":1,"bindings":{"old":"' + BODY_MARKER);
  await runCoordinatorOnce(h);
  const rebuilt = readJson(h.ledgerFile);
  assert.equal(rebuilt.unprovenBindings, true);
  for (const key of Object.keys(h.state)) delete h.state[key];
  Object.assign(h.state, rebuilt);
  return fs.readdirSync(h.s.registry).filter(name => /^bindings\.json\.corrupt-[a-f0-9-]+$/.test(name));
}

async function seedRealDeliveryEntries(h, session, {entries, replay = false}) {
  const {terminalId, runId} = session.binding;
  for (const spec of entries) {
    const queue = new DeliveryQueue({
      directory: h.s.registry, terminalId, runId, managed: true, retainCount: replay ? 0 : 500, now: Date.now, verifyMs: 60000,
      pause: async () => {},
      inspect: async () => ({ready: true, present: true, sessionId: session.claudeSessionId, transcriptPath: session.transcriptPath, awaitingTranscript: true}),
      write: async () => ({}), emit() {},
    });
    const text = BODY_MARKER + '-' + spec.mode;
    const [entry] = queue.enqueue({messageId: 'msg-' + spec.mode + '-' + randomUUID(), prompt: [{type: 'text', text}]}, 'turn');
    queue.settle(entry, spec.mode, text);
    await queue.close();
  }
}

async function evictManagedRecord(h, session) {
  const managedFile = h.registry('managed/' + session.sid + '.json');
  await atomicJson(managedFile, {...readJson(managedFile), terminalAt: '2020-01-01T00:00:00.000Z'});
}

async function seedLegacyUnverifiedRetiredAttachment(h, agentId) {
  const root = h.registry('attachments');
  await saveImages({agentId, messageKey: 'msg-legacy-' + agentId, blocks: [PNG_BLOCK]}, {root});
  const junctionTarget = path.join(h.s.state, 'junction-target-' + randomUUID());
  fs.mkdirSync(junctionTarget, {recursive: true});
  const junctionPath = path.join(root, 'aaa-interrupt-junction');
  fs.symlinkSync(junctionTarget, junctionPath, 'junction');
  let threw = false;
  try { await historicalCleanupAttachments(h.s.registry, {records: [], bindings: {}, retiredAgentIds: [agentId]}); }
  catch { threw = true; }
  finally { if (fs.existsSync(junctionPath)) fs.unlinkSync(junctionPath); }
  assert.equal(threw, true);
  assert.deepEqual(readJson(h.registry('attachment-retention.json')).agents[agentId.toLowerCase()], {managed: true, retired: true});
}

function clearReceipts(h, binding) {
  const dir = h.registry('launch');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => name.startsWith(binding.runId + '.' + binding.terminalId + '.clear-') && /\.clear-[0-9a-f]{16}\.json$/.test(name)).map(name => 'launch/' + name);
}

function sendHook(h, binding, hookEventName, sessionId, transcriptPath, extra = {}) {
  const input = JSON.stringify({hook_event_name: hookEventName, session_id: sessionId, cwd: h.s.home, transcript_path: transcriptPath, ...extra});
  return register(input, {
    PASEO_TERMINAL_ID: binding.terminalId,
    PASEO_WORKSPACE_ID: binding.terminalWorkspaceId ?? binding.workspaceId,
    TERMINAL_MIRROR_REGISTRY: h.s.registry,
    TERMINAL_CHAT_MANAGED_SESSION: binding.acpSessionId,
    TERMINAL_CHAT_MANAGED_AGENT: binding.agentId,
    TERMINAL_CHAT_MANAGED_RUN: binding.runId,
    TERMINAL_CHAT_LAUNCH_CWD: h.s.home,
    TERMINAL_CHAT_MANAGED_FRESH: binding.freshSession ? '1' : '',
  });
}

async function busyClearEnd(h, session) {
  const out = await withRegistrationLock(h.s.registry, session.binding.terminalId, () =>
    sendHook(h, session.binding, 'SessionEnd', session.claudeSessionId, session.transcriptPath, {reason: 'clear'}));
  assert.equal(out.written, false);
  const receipts = clearReceipts(h, session.binding);
  assert.equal(receipts.length, 1);
  return receipts[0];
}

async function seedCompletedClearResidue(h, session) {
  const receipt = await busyClearEnd(h, session);
  const nextSession = randomUUID(), nextTranscript = path.join(h.s.home, nextSession + '.jsonl');
  put(nextTranscript, '');
  const originalUnlink = fsp.unlink;
  fsp.unlink = async function (target, ...rest) {
    if (/\.clear-[0-9a-f]{16}\.json$/.test(String(target))) throw Object.assign(Error('busy'), {code: 'EBUSY'});
    return originalUnlink.call(this, target, ...rest);
  };
  let out;
  try { out = await sendHook(h, session.binding, 'SessionStart', nextSession, nextTranscript, {source: 'clear'}); }
  finally { fsp.unlink = originalUnlink; }
  assert.equal(out.written, true);
  assert.equal(readJson(h.registry('runs/' + session.binding.runId + '.json')).generation > readJson(h.registry(receipt)).generation, true);
  assert.deepEqual(clearReceipts(h, session.binding), [receipt]);
  return receipt;
}

async function seedEndedClearResidue(h, session, pid) {
  const receipt = await busyClearEnd(h, session);
  await h.hookEvent(session.binding, 'SessionEnd', session.claudeSessionId, session.transcriptPath, {reason: 'prompt_input_exit'});
  await h.stopRunningSession(session, {archive: true, pid, sendSessionEnd: false});
  assert.equal(readJson(h.registry('runs/' + session.binding.runId + '.json')).ended, true);
  assert.deepEqual(clearReceipts(h, session.binding), [receipt]);
  return receipt;
}

function setHistoricalMcp(row) {
  new HistoricalManagedOwnerMcp({mcp: null}).setMcpAvailability(row, 'EADDRINUSE');
  assert.equal(row.notice.kind, 'mcp-control-unavailable');
  assert.equal(row.mcpAvailability.source, 'native-mcp-control');
  return row;
}

async function buildMixed(h) {
  const evidence = await rebuildBindings(h);
  assert.equal(evidence.length, 1);

  const odl = await h.startSession({agentId: 'ds-odl', sid: 'terminal-ds-odl'});
  await seedRealDeliveryEntries(h, odl, {entries: [{mode: 'delivered'}], replay: true});
  await seedRealDeliveryEntries(h, odl, {entries: [{mode: 'delivered'}], replay: false});
  await h.stopRunningSession(odl, {archive: true, pid: 26001});
  const odu = await h.startSession({agentId: 'ds-odu', sid: 'terminal-ds-odu'});
  await seedRealDeliveryEntries(h, odu, {entries: [{mode: 'unverified'}], replay: true});
  await seedRealDeliveryEntries(h, odu, {entries: [{mode: 'unverified'}], replay: false});
  await h.stopRunningSession(odu, {archive: true, pid: 26002});
  const att = await h.startSession({agentId: 'ds-att-gone', sid: 'terminal-ds-att-gone'});
  await h.stopRunningSession(att, {archive: true, pid: 26007});
  await evictManagedRecord(h, odl);
  await evictManagedRecord(h, odu);
  await evictManagedRecord(h, att);
  await h.owner.cleanup(h.state, h.save, []);
  assert.equal(fs.existsSync(h.registry('managed/' + att.sid + '.json')), false);
  assert.equal(fs.existsSync(h.registry('managed/' + odl.sid + '.json')), false);
  assert.equal(fs.existsSync(h.registry('managed/' + odu.sid + '.json')), false);

  const rne = await h.startSession({agentId: 'ds-rne', sid: 'terminal-ds-rne'});
  await h.stopRunningSession(rne, {archive: true, pid: 26003, sendSessionEnd: false});
  const rnb = await h.startSession({agentId: 'ds-rnb', sid: 'terminal-ds-rnb'});
  await h.stopRunningSession(rnb, {archive: true, pid: 26004, sendSessionEnd: false});
  fs.unlinkSync(h.registry('launch/' + rnb.binding.runId + '.exit.json'));
  const live = h.currentProcessIdentity(process.pid);
  h.writeLaunchExit(rnb.binding, live.pid, {createdAt: live.createdAt, skipExit: true});

  await seedLegacyUnverifiedRetiredAttachment(h, 'ds-att-gone');

  const sic = await h.startSession({agentId: 'ds-sic', sid: 'terminal-ds-sic'});
  fs.renameSync(h.registry('intents/' + sic.sid + '.json'), h.registry('intents/' + sic.sid + '-moved.json'));

  const mcp = await h.startSession({agentId: 'ds-mcp', sid: 'terminal-ds-mcp'});
  await h.stopRunningSession(mcp, {archive: true, pid: 26005});
  const mcpFile = h.registry('managed/' + mcp.sid + '.json');
  await atomicJson(mcpFile, setHistoricalMcp(readJson(mcpFile)));
  const mcpRun = await h.startSession({agentId: 'ds-mcpr', sid: 'terminal-ds-mcpr'});
  const mcpRunFile = h.registry('managed/' + mcpRun.sid + '.json');
  await atomicJson(mcpRunFile, setHistoricalMcp(readJson(mcpRunFile)));

  const clearDone = await h.startSession({agentId: 'ds-clrd', sid: 'terminal-ds-clrd'});
  const doneReceipt = await seedCompletedClearResidue(h, clearDone);
  const clearEnded = await h.startSession({agentId: 'ds-clre', sid: 'terminal-ds-clre'});
  const endedReceipt = await seedEndedClearResidue(h, clearEnded, 26006);

  const evidenceDir = 'bindings.json.corrupt-' + randomUUID();
  fs.mkdirSync(h.registry(evidenceDir));
  put(h.registry('delivery/terminal-ui2b-unsettled.json'), {v: 1, runId: 'terminal-ui2b-unsettled', entries: [{state: 'queued'}]});

  return {
    evidence: evidence[0], evidenceDir,
    odl: {runId: odl.binding.runId, sid: odl.sid},
    odu: {runId: odu.binding.runId},
    rne: {runId: rne.binding.runId, terminalId: rne.binding.terminalId, sid: rne.sid},
    rnb: {runId: rnb.binding.runId},
    sic: {sid: sic.sid},
    mcp: {sid: mcp.sid}, mcpRun: {sid: mcpRun.sid},
    doneReceipt, endedReceipt,
  };
}

async function buildLive(h) {
  const live = await h.startSession({agentId: 'ui2b-live', sid: 'terminal-ui2b-live'});
  const ended = await h.startSession({agentId: 'ui2b-ended', sid: 'terminal-ui2b-ended'});
  await h.stopRunningSession(ended, {archive: true, pid: 26011, sendSessionEnd: false});
  return {
    live: {sid: live.sid, runId: live.binding.runId, terminalId: live.binding.terminalId},
    ended: {sid: ended.sid, runId: ended.binding.runId, terminalId: ended.binding.terminalId},
  };
}

async function mixedClone(t) {
  const template = await pool.getTemplate('ui2b-mixed', buildMixed);
  return pool.cloneFrom(t, template);
}

async function liveClone(t) {
  const template = await pool.getTemplate('ui2b-live', buildLive);
  return pool.cloneFrom(t, template);
}

function activationFor(h) {
  const home = path.join(h.s.home, '.paseo');
  const installPath = STAGE_DIR;
  fs.mkdirSync(h.s.state, {recursive: true});
  fs.writeFileSync(path.join(h.s.state, 'terminal-chat-activation.json'), JSON.stringify({
    v: 1, kind: 'terminal-chat-activation', registry: h.s.registry, installPath, home,
  }));
  return {pluginRoot: installPath, registry: h.s.registry, protectedRoots: [h.s.privateRoot, h.s.registry, h.s.state]};
}

function handlersFor(h, options = {}) {
  const trusted = activationFor(h);
  return createCleanupHandlers({resolveRuntime: () => trusted, ...options});
}

function startService(h) {
  fs.writeFileSync(path.join(h.s.registry, 'coordinator.lock'), JSON.stringify({
    pid: process.pid, token: randomUUID(), startedAt: new Date().toISOString(),
  }));
}

function stopService(h) {
  try { fs.unlinkSync(path.join(h.s.registry, 'coordinator.lock')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function keysOf(preview, kinds = null) {
  return preview.groups.filter(group => !kinds || kinds.includes(group.kind)).flatMap(group => group.items.map(item => item.key));
}

function blockedKey(preview, reason) {
  return preview.blocked.find(item => item.reason === reason)?.key;
}

function fakeHost() {
  const handlers = new Map();
  return {handlers, handle(rpc, invoke) { handlers.set(rpc.name, invoke); }, registerSettings() {}};
}

const allKinds = ['run-not-ended', 'orphan-delivery-ledger', 'stale-intent-conflict', 'mcp-notice-residue', 'clear-receipt-residue', 'bindings-rebuild-residue', 'attachment-retention-unverified'];

function assertTemporaryHarness(h) {
  const root = h.s.rehearsalRoot;
  assert.ok(fs.existsSync(path.join(root, '.m6-d1-test-owner')));
  for (const target of [h.s.registry, h.s.state, h.agentsRoot]) {
    const relative = path.relative(root, target);
    assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative), target);
  }
}

test('R1 evidence requires selected bindings dependency', SLOW, async t => {
  const h = await mixedClone(t);
  assertTemporaryHarness(h);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const group = preview.groups.find(g => g.kind === 'bindings-rebuild-residue');
  const evidence = group.items.find(i => i.actions.some(a => a.action === 'remove-corrupt-bindings-evidence'));
  const dependency = group.items.find(i => i.actions.some(a => a.action === 'clear-unproven-bindings'));
  const before = treeHashes(h.s.registry);
  const result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [evidence.key], serviceRunning: false});
  assert.deepEqual(result, {ok: false, code: 'SELECTION_INVALID', missingKeys: [dependency.key]});
  const {cleanupSchemas} = await import('../../stage/terminal-chat/shared/cleanup-contract.ts');
  assert.equal(cleanupSchemas.apply.output.safeParse(result).success, true);
  assert.deepEqual(treeHashes(h.s.registry), before);
  const valid = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [evidence.key, dependency.key], serviceRunning: false});
  assert.equal(valid.ok, true, JSON.stringify(valid));
  assert.equal(fs.existsSync(h.registry(h.meta.evidence)), false);
  assert.equal(readJson(h.ledgerFile).unprovenBindings, undefined);
});

test('R2 receipt requires selected run end', SLOW, async t => {
  const h = createPf1Harness(t);
  assertTemporaryHarness(h);
  const session = await h.startSession({agentId: 'ui2b-r2', sid: 'terminal-ui2b-r2'});
  const receipt = await busyClearEnd(h, session);
  await h.stopRunningSession(session, {archive: true, pid: 26031, sendSessionEnd: false});
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const receiptItem = preview.groups.find(g => g.kind === 'clear-receipt-residue').items.find(i => i.actions[0].relativePath === receipt);
  const runItem = preview.groups.find(g => g.kind === 'run-not-ended').items.find(i => i.actions.some(a => a.relativePath === 'runs/' + session.binding.runId + '.json'));
  assert.ok(receiptItem && runItem);
  const before = treeHashes(h.s.registry);
  const result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [receiptItem.key], serviceRunning: false});
  assert.deepEqual(result, {ok: false, code: 'SELECTION_INVALID', missingKeys: [runItem.key]});
  assert.deepEqual(treeHashes(h.s.registry), before);
  const valid = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [receiptItem.key, runItem.key], serviceRunning: false});
  assert.equal(valid.ok, true, JSON.stringify(valid));
  assert.equal(fs.existsSync(h.registry(receipt)), false);
  assert.equal(readJson(h.registry('runs/' + session.binding.runId + '.json')).ended, true);
});

test('R3 stopped cleanup holds its coordinator lock during action', SLOW, async t => {
  const h = await mixedClone(t);
  assertTemporaryHarness(h);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const item = preview.groups.find(g => g.kind === 'stale-intent-conflict').items[0];
  let observed = false;
  const result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [item.key], serviceRunning: false,
    hooks: {withActionLock: async (action, run) => {
      const lock = readJson(h.registry('coordinator.lock'));
      assert.equal(lock.tool, 'plugin-cleanup');
      assert.equal(lock.pid, process.pid);
      assert.ok(lock.token && lock.startedAt);
      observed = true;
      return run();
    }}});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(observed, true);
  assert.equal(fs.existsSync(h.registry('coordinator.lock')), false);
});

test('R2 receipt rechecks the run under registration lock', SLOW, async t => {
  const h = await mixedClone(t);
  assertTemporaryHarness(h);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const item = preview.groups.find(g => g.kind === 'clear-receipt-residue').items.find(i => i.actions[0].relativePath === h.meta.endedReceipt);
  const receiptFile = h.registry(item.actions[0].relativePath);
  const runFile = h.registry('runs/' + readJson(receiptFile).runId + '.json');
  const original = readJson(runFile);
  assert.equal(original.ended, true);
  const result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [item.key], serviceRunning: false,
    hooks: {withActionLock: async (action, run) => {
      fs.writeFileSync(runFile, JSON.stringify({...original, ended: false}) + '\n');
      return run();
    }}});
  assert.deepEqual(result, {ok: false, code: 'STATE_DRIFT'});
  assert.equal(fs.existsSync(receiptFile), true);
});

test('R4 lock busy reports completed and remaining selections and partial history', SLOW, async t => {
  const h = await mixedClone(t);
  assertTemporaryHarness(h);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const first = preview.groups.find(g => g.kind === 'stale-intent-conflict').items[0];
  const second = preview.groups.find(g => g.kind === 'clear-receipt-residue').items[0];
  const result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [first.key, second.key], serviceRunning: false,
    hooks: {withActionLock: async (action, run) => {
      if (action.action === 'remove-clear-receipt') throw Object.assign(Error('busy'), {code: 'REGISTER_LOCK_BUSY'});
      return run();
    }}});
  assert.equal(result.ok, false);
  assert.equal(result.code, 'LOCK_BUSY');
  assert.deepEqual(result.cleanedKeys, [first.key]);
  assert.deepEqual(result.remainingKeys, [second.key]);
  assert.equal(fs.existsSync(h.registry(first.actions[0].relativePath)), false);
  assert.equal(fs.existsSync(h.registry(second.actions[0].relativePath)), true);
  const {readCleanupHistory} = await import('../../stage/terminal-chat/server/cleanup-history.mjs');
  const history = readCleanupHistory(h.s.state);
  assert.equal(history[0].id, result.runId);
  assert.equal(history[0].status, 'partial');
  assert.equal(history[0].backupPath, result.backupPath);
  const handlers = handlersFor(h);
  const refreshed = await handlers.preview({refresh: true});
  assert.equal(refreshed.history[0].status, 'partial');
  const {cleanupSchemas} = await import('../../stage/terminal-chat/shared/cleanup-contract.ts');
  assert.equal(cleanupSchemas.preview.output.safeParse(refreshed).success, true);
  assert.equal(cleanupSchemas.apply.output.safeParse(result).success, true);
});

for (const [cause, code] of [['EBUSY', 'APPLY_FAILED'], ['EPERM', 'APPLY_FAILED'], ['EIO', 'APPLY_FAILED'],
  ['DISPOSE_STATE_DRIFT', 'STATE_DRIFT'], ['DISPOSE_BACKUP_CORRUPT', 'BACKUP_FAILED'],
  ['DISPOSE_RUN_PROCESS_ALIVE', 'RUN_PROCESS_ALIVE'], ['DISPOSE_LEASE_LOST', 'SERVICE_STATE_CHANGED']]) {
  test('M1 已落盘动作在 ' + cause + ' 后仍进入清理和版本历史', SLOW, async t => {
    const h = await mixedClone(t);
    const trusted = activationFor(h);
    const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
    const firstKind = cause === 'EIO' ? 'run-not-ended' : 'stale-intent-conflict';
    const first = preview.groups.find(g => g.kind === firstKind).items[0];
    const second = preview.groups.find(g => g.kind === 'clear-receipt-residue').items[0];
    const failedFile = h.registry(second.actions[0].relativePath);
    const readFile = fs.readFileSync;
    let result;
    try {
      result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
        reviewHash: preview.reviewHash, selectedKeys: [first.key, second.key], serviceRunning: false,
        hooks: {afterWrite: ({index}) => {
          if (index === 0 && cause === 'EIO') throw Object.assign(Error('after delete'), {code: cause});
        }, beforeWrite: ({index}) => {
          if (index !== 1) return;
          if (cause === 'DISPOSE_STATE_DRIFT') {
            fs.appendFileSync(failedFile, '\n');
            return;
          }
          if (cause === 'EBUSY' || cause === 'EPERM') {
            fs.readFileSync = (file, ...args) => {
              if (file === failedFile) throw Object.assign(Error('file busy'), {code: cause});
              return readFile(file, ...args);
            };
          }
          throw Object.assign(Error('action failed'), {code: cause});
        }}});
    } finally {
      fs.readFileSync = readFile;
    }
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.deepEqual(result.cleanedKeys, [first.key]);
    assert.deepEqual(result.remainingKeys, [second.key]);
    const partial = path.join(path.dirname(result.backupPath), 'partial.json');
    assert.deepEqual(readJson(partial).cleanedKeys, [first.key]);
    const {readCleanupHistory} = await import('../../stage/terminal-chat/server/cleanup-history.mjs');
    const {collectVersions} = await import('../../stage/terminal-chat/server/versions-read-model.mjs');
    for (const hasPartial of [true, false]) {
      if (!hasPartial) fs.unlinkSync(partial);
      assert.deepEqual(readCleanupHistory(h.s.state, {registry: h.s.registry}).map(row => [row.status, row.cleanedCount]),
        [['partial', 1]]);
      assert.deepEqual(collectVersions(trusted).backups.value.map(row => [row.status, row.itemCount]), [['partial', 1]]);
    }
  });
}

test('M1 清理锁建锁写入失败时关闭句柄并删除残留，可立即重试', SLOW, async t => {
  const h = await mixedClone(t);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const request = {registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [preview.groups[0].items[0].key], serviceRunning: false};
  const lock = path.join(h.s.state, 'cleanup', 'cleanup.lock');
  const writeFile = fs.writeFileSync;
  let fd;
  try {
    fs.writeFileSync = (file, data, ...args) => {
      if (typeof file === 'number' && typeof data === 'string' && data.includes('"tool":"plugin-cleanup"')) {
        fd = file;
        throw Object.assign(Error('write failed'), {code: 'ENOSPC'});
      }
      return writeFile(file, data, ...args);
    };
    assert.deepEqual(await disposeApplyOnline(request), {ok: false, code: 'APPLY_FAILED'});
  } finally {
    fs.writeFileSync = writeFile;
  }
  assert.equal(typeof fd, 'number');
  assert.throws(() => fs.fstatSync(fd), {code: 'EBADF'});
  assert.equal(fs.existsSync(lock), false);
  assert.equal((await disposeApplyOnline(request)).ok, true);
});

test('M1 新鲜空锁和硬链接保留，过期的损坏及空清理锁可自动回收', SLOW, async t => {
  const h = await mixedClone(t);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const request = {registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, serviceRunning: false};
  const lock = path.join(h.s.state, 'cleanup', 'cleanup.lock');
  fs.mkdirSync(path.dirname(lock), {recursive: true});
  const [first, second] = keysOf(preview);
  request.selectedKeys = [first];
  fs.writeFileSync(lock, '');
  assert.deepEqual(await disposeApplyOnline(request), {ok:false, code:'LOCK_BUSY'});
  for (const [index, body] of ['', '{'].entries()) {
    const current = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
    const old = new Date(Date.now() - 20000);
    fs.writeFileSync(lock, body);
    fs.utimesSync(lock, old, old);
    const alias = lock + '.alias';
    fs.linkSync(lock, alias);
    request.reviewHash = current.reviewHash;
    request.selectedKeys = [index === 0 ? first : second];
    assert.deepEqual(await disposeApplyOnline(request), {ok:false, code:'LOCK_BUSY'});
    fs.unlinkSync(alias);
    const result = await disposeApplyOnline(request);
    assert.equal(result.ok, true, JSON.stringify(result));
  }
});

test('M1 在线清理锁换所有者后拒绝写入并保留替换锁', SLOW, async t => {
  const h = await mixedClone(t);
  startService(h);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const item = preview.groups.find(group => group.kind === 'stale-intent-conflict').items[0];
  const lock = path.join(h.s.state, 'cleanup', 'cleanup.lock');
  const result = await disposeApplyOnline({registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, serviceRunning: true, selectedKeys: [item.key],
    hooks: {beforeWrite: () => fs.writeFileSync(lock, JSON.stringify({...readJson(lock), token:'replaced'}))}});
  assert.deepEqual(result, {ok:false, code:'SERVICE_STATE_CHANGED'});
  assert.equal(readJson(lock).token, 'replaced');
  assert.equal(fs.existsSync(h.registry(item.actions[0].relativePath)), true);
});

test('在线预览在后台运行中只放行 1-5 类，清理按勾选子集完成', SLOW, async t => {
  const h = await mixedClone(t);
  startService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  assert.equal(preview.serviceRunning, true);
  assert.deepEqual(preview.groups.map(group => group.kind).sort(), ['clear-receipt-residue', 'mcp-notice-residue', 'orphan-delivery-ledger', 'run-not-ended', 'stale-intent-conflict']);
  assert.equal(preview.cleanableCount, 7);
  const selected = keysOf(preview);
  const before = treeHashes(h.s.registry);
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: selected});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.cleanedCount, 7);
  assert.ok(result.skipped.some(item => item.reason === 'SERVICE_RUNNING_GLOBAL_LEDGER'));
  const after = treeHashes(h.s.registry);
  const changed = Object.keys(before).filter(key => before[key] !== after[key] && !key.endsWith('/')).sort();
  assert.deepEqual(changed, [
    'delivery-replay/' + h.meta.odl.runId + '.json',
    'delivery/' + h.meta.odl.runId + '.json',
    'intents/' + h.meta.sic.sid + '-moved.json',
    'launch/' + path.basename(h.meta.doneReceipt),
    'launch/' + path.basename(h.meta.endedReceipt),
    'managed/' + h.meta.mcp.sid + '.json',
    'runs/' + h.meta.rne.runId + '.json',
    h.meta.rne.terminalId + '.json',
  ].sort());
  for (const file of ['attachment-retention.json', 'bindings.json', h.meta.evidenceDir]) {
    assert.equal(after[file], before[file], file);
  }
});

test('后台运行中第 6-8 类归入暂时不能清理，伪造选择键被拒绝且文件不变', SLOW, async t => {
  const h = await mixedClone(t);
  startService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  const globalKeys = preview.blocked.filter(item => item.reason === 'SERVICE_RUNNING_GLOBAL_LEDGER').map(item => item.key);
  assert.equal(globalKeys.length, 3);
  const before = treeHashes(h.s.registry);
  for (const key of globalKeys) {
    const current = await handlers.preview({refresh: true});
    const result = await handlers.apply({reviewHash: current.reviewHash, selectedKeys: [key]});
    assert.deepEqual(result, {ok: false, code: 'SELECTION_INVALID'});
  }
  const after = treeHashes(h.s.registry);
  for (const file of ['attachment-retention.json', 'bindings.json', h.meta.evidenceDir]) assert.equal(after[file], before[file], file);
});

test('后台未运行时短持 coordinator.lock 清理全部 8 类，结束后释放', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  assert.equal(preview.serviceRunning, false);
  assert.deepEqual(preview.groups.map(group => group.kind).sort(), [...allKinds].sort());
  assert.equal(preview.cleanableCount, 10);
  const before = treeHashes(h.s.registry);
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: keysOf(preview)});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fs.existsSync(path.join(h.s.registry, 'coordinator.lock')), false);
  const after = treeHashes(h.s.registry);
  const changed = Object.keys(before).filter(key => before[key] !== after[key] && !key.endsWith('/')).sort();
  assert.equal(changed.length, 11);
  assert.ok(changed.includes('attachment-retention.json'));
  assert.ok(changed.includes('bindings.json'));
  assert.ok(changed.some(key => key.startsWith('bindings.json.corrupt-')));
});

test('清理锁元数据标明是清理工具，不把清理锁当作后台在运行', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const lock = path.join(h.s.registry, 'coordinator.lock');
  fs.writeFileSync(lock, JSON.stringify({tool: 'plugin-cleanup', pid: process.pid, token: randomUUID(), startedAt: new Date().toISOString()}));
  assert.deepEqual(readServiceState(h.s.registry), {running: false});
  const home = path.join(h.s.home, '.paseo');
  assert.equal(fs.existsSync(path.join(home, 'agents')), true);
  fs.unlinkSync(lock);
});

test('细粒度锁被占时拒绝清理且原文件不被破坏', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  const runItem = preview.groups.find(group => group.kind === 'run-not-ended').items[0];
  const lease = path.join(h.s.registry, 'terminal-writes', 'recovery-' + h.meta.rne.sid + '.lock');
  fs.mkdirSync(path.dirname(lease), {recursive: true});
  fs.writeFileSync(lease, JSON.stringify({pid: process.pid, token: 'held'}));
  const before = treeHashes(h.s.registry);
  const leaseResult = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: [runItem.key]});
  assert.deepEqual(leaseResult, {ok: false, code: 'LOCK_BUSY'});
  assert.deepEqual(treeHashes(h.s.registry), before);
  fs.unlinkSync(lease);

  const refreshed = await handlers.preview({refresh: true});
  const receiptItem = refreshed.groups.find(group => group.kind === 'clear-receipt-residue').items[0];
  const receipt = readJson(h.registry(receiptItem.actions[0].relativePath));
  const registrationLock = path.join(h.s.registry, receipt.terminalId + '.update-lock');
  fs.writeFileSync(registrationLock, '');
  const beforeReceipt = treeHashes(h.s.registry);
  const registrationResult = await handlers.apply({reviewHash: refreshed.reviewHash, selectedKeys: [receiptItem.key]});
  assert.deepEqual(registrationResult, {ok: false, code: 'LOCK_BUSY'});
  assert.deepEqual(treeHashes(h.s.registry), beforeReceipt);
  fs.unlinkSync(registrationLock);
});

test('预览后文件被改返回 STALE_PREVIEW，登记目录保持改动后的字节', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  const item = preview.groups.find(group => group.kind === 'mcp-notice-residue').items[0];
  const file = h.registry(item.actions[0].relativePath);
  const original = readJson(file);
  fs.writeFileSync(file, JSON.stringify({...original, title: 'changed'}) + '\n');
  const before = treeHashes(h.s.registry);
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: [item.key]});
  assert.deepEqual(result, {ok: false, code: 'STALE_PREVIEW'});
  assert.deepEqual(treeHashes(h.s.registry), before);
});

test('RUN_NOT_ENDED 的进程还活着返回 RUN_PROCESS_ALIVE，文件不变', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  const item = preview.groups.find(group => group.kind === 'run-not-ended').items[0];
  const exitFile = path.join(h.s.registry, 'launch', h.meta.rne.runId + '.exit.json');
  fs.unlinkSync(exitFile);
  const live = h.currentProcessIdentity(process.pid);
  h.writeLaunchExit({runId: h.meta.rne.runId, agentId: 'ds-rne', terminalId: h.meta.rne.terminalId}, live.pid, {createdAt: live.createdAt, skipExit: true});
  const before = treeHashes(h.s.registry);
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: [item.key]});
  assert.deepEqual(result, {ok: false, code: 'RUN_PROCESS_ALIVE'});
  assert.deepEqual(treeHashes(h.s.registry), before);
});

test('写前摘要漂移返回 STATE_DRIFT，动作不落地', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const trusted = activationFor(h);
  const preview = await disposePreviewOnline({registry: h.s.registry, agentsRoot: h.agentsRoot});
  const item = preview.groups.find(group => group.kind === 'stale-intent-conflict').items[0];
  const target = h.registry(item.actions[0].relativePath);
  const result = await disposeApplyOnline({
    registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: preview.reviewHash, selectedKeys: [item.key], serviceRunning: preview.serviceRunning,
    hooks: {withActionLock: async (action, run) => { fs.writeFileSync(target, '{"drift":true}\n'); return run(); }},
  });
  assert.deepEqual(result, {ok: false, code: 'STATE_DRIFT'});
  assert.equal(fs.readFileSync(target, 'utf8'), '{"drift":true}\n');
});

test('在线遇到 block 项只清安全子集，结果逐条列出跳过项', SLOW, async t => {
  const h = await liveClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  assert.ok(preview.blocked.some(item => item.reason === 'SESSION_RUNNING'));
  const runItem = preview.groups.find(group => group.kind === 'run-not-ended').items[0];
  const before = treeHashes(h.s.registry);
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: [runItem.key]});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.skipped.some(item => item.reason === 'SESSION_RUNNING'), true);
  const after = treeHashes(h.s.registry);
  assert.equal(after['managed/terminal-ui2b-live.json'], before['managed/terminal-ui2b-live.json']);
  assert.notEqual(after['runs/' + h.meta.ended.runId + '.json'], before['runs/' + h.meta.ended.runId + '.json']);
});

test('备份含改前原字节，journal 四字段 done，meta 与历史可读回', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  const before = treeHashes(h.s.registry);
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: keysOf(preview)});
  assert.equal(result.ok, true, JSON.stringify(result));
  const after = treeHashes(h.s.registry);
  const changed = Object.keys(before).filter(key => before[key] !== after[key] && !key.endsWith('/')).sort();
  const runDir = path.dirname(result.backupPath);
  const journal = readJson(path.join(runDir, 'journal.json'));
  assert.deepEqual(Object.keys(journal).sort(), ['entries', 'reviewHash', 'status', 'version']);
  assert.equal(journal.status, 'done');
  assert.equal(journal.entries.length, changed.length);
  assert.equal(journal.entries.every(entry => entry.state === 'applied'), true);
  const objects = path.join(result.backupPath, 'objects');
  for (const file of changed) {
    const object = path.join(objects, before[file] + '.bin');
    assert.equal(fs.existsSync(object), true, file);
    assert.equal(sha256(fs.readFileSync(object)), before[file], file);
  }
  const meta = readJson(path.join(runDir, 'meta.json'));
  assert.deepEqual(Object.keys(meta).sort(), ['actionCount', 'backupDir', 'cleanedCount', 'completedAt', 'id', 'mode', 'reviewHash', 'v']);
  assert.equal(meta.id, result.runId);
  assert.equal(meta.backupDir, result.backupPath);
  assert.equal(meta.cleanedCount, result.cleanedCount);
  assert.equal(meta.mode, 'online-stopped');
  const again = await handlers.preview({refresh: true});
  assert.equal(again.history[0].id, result.runId);
  assert.equal(again.history[0].cleanedCount, result.cleanedCount);
  assert.equal(again.history[0].backupPath, result.backupPath);
  assert.equal(again.history[0].completedAt, meta.completedAt);
});

test('预览与清理输出、备份与记录不含正文标记和模拟密钥', SLOW, async t => {
  const h = await mixedClone(t);
  assertTemporaryHarness(h);
  stopService(h);
  const titleFile = h.registry('managed/' + h.meta.mcpRun.sid + '.json');
  const titleRow = readJson(titleFile);
  titleRow.title = ' ' + BODY_MARKER + '\u0001' + REDACT_MARKER + ' '.repeat(90);
  fs.writeFileSync(titleFile, JSON.stringify(titleRow) + '\n');
  const ledger = readJson(h.ledgerFile);
  ledger.note = REDACT_MARKER;
  fs.writeFileSync(h.ledgerFile, JSON.stringify(ledger) + '\n');
  const mcpFile = h.registry('managed/' + h.meta.mcp.sid + '.json');
  const mcpRow = readJson(mcpFile);
  mcpRow.notice.detail = REDACT_MARKER;
  fs.writeFileSync(mcpFile, JSON.stringify(mcpRow) + '\n');
  const deliveryFile = h.registry('delivery/' + h.meta.odl.runId + '.json');
  const delivery = readJson(deliveryFile);
  delivery.marker = REDACT_MARKER;
  fs.writeFileSync(deliveryFile, JSON.stringify(delivery) + '\n');
  fs.writeFileSync(h.registry('unrelated.json'), JSON.stringify({body: REDACT_MARKER, marker: BODY_MARKER}));

  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: keysOf(preview)});
  assert.equal(result.ok, true, JSON.stringify(result));
  const runDir = path.dirname(result.backupPath);
  const outputs = [
    JSON.stringify(preview, (key, value) => key === 'sessionTitle' ? undefined : value),
    JSON.stringify(result, (key, value) => key === 'sessionTitle' ? undefined : value),
    fs.readFileSync(path.join(result.backupPath, 'preview.json'), 'utf8'),
    fs.readFileSync(path.join(runDir, 'journal.json'), 'utf8'),
    fs.readFileSync(path.join(runDir, 'meta.json'), 'utf8'),
  ];
  const titles = [...preview.blocked, ...result.skipped].map(item => item.sessionTitle).filter(Boolean);
  assert.ok(titles.includes((' ' + BODY_MARKER + REDACT_MARKER + ' '.repeat(90)).slice(0, 80)));
  for (const title of titles) assert.ok(title.length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/.test(title));
  for (const output of outputs) {
    assert.equal(output.includes(REDACT_MARKER), false);
    assert.equal(output.includes(BODY_MARKER), false);
  }
});

test('并发预览只启动一个 worker，刷新和清理后缓存立即失效', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  let spawns = 0;
  const handlers = handlersFor(h, {spawnWorker: input => { spawns++; return spawnCleanupWorker(input); }});
  const [left, right] = await Promise.all([handlers.preview({}), handlers.preview({})]);
  assert.equal(spawns, 1);
  assert.equal(left.reviewHash, right.reviewHash);
  await handlers.preview({});
  assert.equal(spawns, 1);
  await handlers.preview({refresh: true});
  assert.equal(spawns, 2);
  const preview = await handlers.preview({refresh: true});
  assert.equal(spawns, 3);
  const item = preview.groups.find(group => group.kind === 'run-not-ended').items[0];
  const result = await handlers.apply({reviewHash: preview.reviewHash, selectedKeys: [item.key]});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(spawns, 4);
  await handlers.preview({});
  assert.equal(spawns, 5);
});

test('M1 apply、刷新、重置和上下文切换隔离在途预览', SLOW, async t => {
  const h = await mixedClone(t);
  const other = await mixedClone(t);
  const first = activationFor(h), second = activationFor(other);
  let trusted = first, clock = 0;
  const requests = [];
  const handlers = createCleanupHandlers({resolveRuntime: () => trusted, now: () => clock,
    spawnWorker: input => input.op === 'apply' ? Promise.resolve({ok: false, code: 'APPLY_FAILED'}) :
      new Promise(resolve => requests.push({input, reply: label => resolve({ok:true, preview:{reviewHash:label}})}))});
  const seed = handlers.preview();
  requests[0].reply('seed');
  await seed;
  clock = 20000;
  const old = handlers.preview();
  await handlers.apply({reviewHash:'seed', selectedKeys:[]});
  const refreshed = handlers.preview({refresh:true});
  assert.equal(requests.length, 3);
  requests[2].reply('after-apply');
  assert.equal((await refreshed).reviewHash, 'after-apply');
  requests[1].reply('before-apply');
  await old;
  assert.equal((await handlers.preview()).reviewHash, 'after-apply');

  const resetOld = handlers.preview({refresh:true});
  handlers.reset();
  const resetNew = handlers.preview();
  const manual = handlers.preview({refresh:true});
  trusted = second;
  const otherContext = handlers.preview();
  assert.equal(requests.length, 7);
  assert.equal(requests[6].input.registry, second.registry);
  requests[6].reply('other');
  assert.equal((await otherContext).reviewHash, 'other');
  requests[5].reply('manual');
  requests[4].reply('reset');
  requests[3].reply('before-reset');
  await Promise.all([resetOld, resetNew, manual]);
  assert.equal((await handlers.preview()).reviewHash, 'other');
});

test('worker 超时或崩溃时返回明确错误并清掉半途锁', SLOW, async t => {
  const h = await mixedClone(t);
  const timeoutStub = path.join(h.s.state, 'timeout-worker.mjs');
  fs.writeFileSync(timeoutStub, `
import fs from 'node:fs';
import path from 'node:path';
process.once('message', message => {
  fs.mkdirSync(message.registry, {recursive: true});
  fs.writeFileSync(path.join(message.registry, 'coordinator.lock'), JSON.stringify({tool: 'plugin-cleanup', pid: process.pid, token: 'stub', startedAt: new Date().toISOString()}));
  if (message.stateRoot) {
    fs.mkdirSync(path.join(message.stateRoot, 'cleanup'), {recursive: true});
    fs.writeFileSync(path.join(message.stateRoot, 'cleanup', 'cleanup.lock'), JSON.stringify({tool: 'plugin-cleanup', pid: process.pid, token: 'stub', startedAt: new Date().toISOString()}));
  }
  setInterval(() => {}, 1000);
});
`);
  const timeout = await spawnCleanupWorker({op: 'preview', registry: h.s.registry, stateRoot: h.s.state}, {timeoutMs: 300, workerPath: timeoutStub});
  assert.deepEqual(timeout, {ok: false, code: 'WORKER_TIMEOUT'});
  assert.equal(fs.existsSync(path.join(h.s.registry, 'coordinator.lock')), false);
  assert.equal(fs.existsSync(path.join(h.s.state, 'cleanup', 'cleanup.lock')), false);

  const crashStub = path.join(h.s.state, 'crash-worker.mjs');
  fs.writeFileSync(crashStub, `
import fs from 'node:fs';
import path from 'node:path';
process.once('message', message => {
  fs.mkdirSync(message.registry, {recursive: true});
  fs.writeFileSync(path.join(message.registry, 'coordinator.lock'), JSON.stringify({tool: 'plugin-cleanup', pid: process.pid, token: 'stub', startedAt: new Date().toISOString()}));
  if (message.stateRoot) {
    fs.mkdirSync(path.join(message.stateRoot, 'cleanup'), {recursive: true});
    fs.writeFileSync(path.join(message.stateRoot, 'cleanup', 'cleanup.lock'), JSON.stringify({tool: 'plugin-cleanup', pid: process.pid, token: 'stub', startedAt: new Date().toISOString()}));
  }
  process.exit(1);
});
`);
  const crash = await spawnCleanupWorker({op: 'preview', registry: h.s.registry, stateRoot: h.s.state}, {timeoutMs: 5000, workerPath: crashStub});
  assert.deepEqual(crash, {ok: false, code: 'WORKER_FAILED'});
  assert.equal(fs.existsSync(path.join(h.s.registry, 'coordinator.lock')), false);
  assert.equal(fs.existsSync(path.join(h.s.state, 'cleanup', 'cleanup.lock')), false);
});

for (const exitInTime of [true, false]) {
  test('M1 超时 Worker ' + (exitInTime ? '确认退出后才清锁' : '无法确认退出时保留清理锁'), SLOW, async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui2b-worker-exit-'));
    t.after(() => fs.rmSync(root, {recursive:true, force:true}));
    const workerPath = path.join(root, 'worker.mjs');
    const lock = path.join(root, 'coordinator.lock');
    fs.writeFileSync(workerPath, `
import fs from 'node:fs';
import path from 'node:path';
process.once('message', ({registry}) => {
  fs.writeFileSync(path.join(registry, 'coordinator.lock'), JSON.stringify({tool:'plugin-cleanup', pid:process.pid, token:'worker', startedAt:new Date().toISOString()}));
  setInterval(() => {}, 1000);
});
`);
    const kill = ChildProcess.prototype.kill;
    let worker, lockWhileAlive, exited;
    t.mock.method(ChildProcess.prototype, 'kill', function (...args) {
      worker = this;
      exited = once(this, 'exit');
      if (exitInTime) setTimeout(() => {
        lockWhileAlive = fs.existsSync(lock);
        kill.apply(this, args);
      }, 100);
      return true;
    });
    try {
      const reply = await spawnCleanupWorker({op:'preview', registry:root}, {workerPath, timeoutMs:600});
      assert.ok(worker);
      assert.deepEqual(reply, {ok:false, code:'WORKER_TIMEOUT'});
      if (exitInTime) assert.equal(lockWhileAlive, true);
      assert.equal(fs.existsSync(lock), !exitInTime);
    } finally {
      if (worker && worker.exitCode === null && worker.signalCode === null) {
        kill.call(worker);
        await exited;
      }
    }
  });
}

test('agentsRoot 缺失或核验不过时预览和清理都不可用且不读不写', SLOW, async t => {
  const h = await mixedClone(t);
  const trusted = activationFor(h);
  fs.rmSync(path.join(h.s.home, '.paseo', 'agents'), {recursive: true, force: true});
  let spawns = 0;
  const handlers = createCleanupHandlers({resolveRuntime: () => trusted, spawnWorker: async () => { spawns++; return {ok: false, code: 'PROBE_FAILED'}; }});
  const registryBefore = treeHashes(h.s.registry);
  const stateBefore = treeHashes(h.s.state);
  await assert.rejects(handlers.preview({}), /CLEANUP_UNAVAILABLE/);
  await assert.rejects(handlers.apply({reviewHash: 'a'.repeat(64), selectedKeys: ['b'.repeat(64)]}), /CLEANUP_UNAVAILABLE/);
  assert.equal(spawns, 0);
  assert.deepEqual(treeHashes(h.s.registry), registryBefore);
  assert.deepEqual(treeHashes(h.s.state), stateBefore);

  const host = fakeHost();
  registerCleanupReadingsAndActions(host, () => trusted);
  assert.deepEqual(await host.handlers.get('cleanup.preview')({}, {}), {code: 'PROBE_FAILED', message: 'Probe failed'});
  assert.deepEqual(await host.handlers.get('cleanup.apply')({reviewHash: 'a'.repeat(64), selectedKeys: ['b'.repeat(64)]}, {}), {code: 'PROBE_FAILED', message: 'Probe failed'});
});

test('分组键与已知分类对应，未确认投递归入暂时不能清理', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const handlers = handlersFor(h);
  const preview = await handlers.preview({refresh: true});
  assert.deepEqual(preview.groups.map(group => group.kind).sort(), [...allKinds].sort());
  assert.equal(preview.groups.reduce((sum, group) => sum + group.count, 0), preview.cleanableCount);
  const orphan = preview.groups.find(group => group.kind === 'orphan-delivery-ledger');
  assert.equal(orphan.count, 2);
  assert.equal(orphan.items.every(item => item.actions.every(action => action.action === 'remove-orphan-ledger')), true);
  const unsettled = preview.blocked.filter(item => item.reason === 'DELIVERY_UNCONFIRMED');
  assert.equal(unsettled.length >= 1, true);
  assert.equal(preview.blocked.some(item => item.reason === 'PROCESS_ALIVE_OR_UNCONFIRMED'), true);
  assert.equal(preview.blocked.some(item => item.reason === 'SERVICE_RUNNING_GLOBAL_LEDGER'), false);
  assert.equal(preview.groups.find(group => group.kind === 'bindings-rebuild-residue').count, 2);
});

test('打包后的影子目录里 worker 不依赖工作区 deploy 完成预览和清理', SLOW, async t => {
  const h = await mixedClone(t);
  stopService(h);
  const shadow = path.join(h.s.state, 'shadow-plugin');
  const {stagePlugin} = await import('../../stage/terminal-chat/tools/stage-plugin.mjs');
  stagePlugin(STAGE_DIR, shadow);
  assert.equal(fs.existsSync(path.join(shadow, 'maintenance', 'worker.mjs')), true);
  const workerPath = path.join(shadow, 'maintenance', 'worker.mjs');
  const previewReply = await spawnCleanupWorker({op: 'preview', registry: h.s.registry, agentsRoot: h.agentsRoot}, {workerPath});
  assert.equal(previewReply.ok, true, JSON.stringify(previewReply));
  const item = previewReply.preview.groups.find(group => group.kind === 'run-not-ended').items[0];
  const result = await spawnCleanupWorker({
    op: 'apply', registry: h.s.registry, agentsRoot: h.agentsRoot, stateRoot: h.s.state,
    reviewHash: previewReply.preview.reviewHash, selectedKeys: [item.key], serviceRunning: previewReply.preview.serviceRunning,
  }, {workerPath, timeoutMs: 60000});
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(readJson(path.join(h.s.registry, 'runs', h.meta.rne.runId + '.json')).ended, true);
});

test('M1 历史回退合并 run 和当前指针，区分相同 runId 的两条投递记录', async t => {
  const {readCleanupHistory} = await import('../../stage/terminal-chat/server/cleanup-history.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui2b-history-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  const runs = path.join(root, 'cleanup', 'runs');
  const make = (id, meta) => {
    const dir = path.join(runs, id);
    fs.mkdirSync(path.join(dir, 'backup', 'objects'), {recursive: true});
    if (meta) fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
    return dir;
  };
  const id1 = '20261125-010101-aaaaaaaa';
  make(id1, {v: 1, id: id1, completedAt: 100, cleanedCount: 2, actionCount: 3, reviewHash: 'a'.repeat(64), backupDir: path.join(runs, id1, 'backup'), mode: 'online-stopped'});
  const id2 = '20261124-010101-bbbbbbbb';
  const dir2 = make(id2, null);
  fs.writeFileSync(path.join(dir2, 'journal.json'), JSON.stringify({version: 1, reviewHash: 'b'.repeat(64), status: 'done', entries: []}));
  fs.writeFileSync(path.join(dir2, 'backup', 'preview.json'), JSON.stringify({version: 1, reviewHash: 'b'.repeat(64), actions: [
    {class:'RUN_NOT_ENDED', action:'end-run', path:'runs/x.json', id:'x'},
    {class:'RUN_NOT_ENDED', action:'end-run-current', path:'pty.json', id:'x', summary:{sameAs:'runs/x.json'}},
    {class:'ORPHAN_DELIVERY_LEDGER', path:'delivery/x.json', id:'x'},
    {class:'ORPHAN_DELIVERY_LEDGER', path:'delivery-replay/x.json', id:'x'},
  ]}));
  const old = new Date('1970-01-01T00:00:00.000Z');
  fs.utimesSync(path.join(dir2, 'journal.json'), old, old);
  const id3 = '20261123-010101-cccccccc';
  make(id3, {v: 1, id: id3, completedAt: 50, cleanedCount: 1, actionCount: 1, reviewHash: 'c'.repeat(64), backupDir: 'C:/elsewhere', mode: 'online-stopped'});
  const history = readCleanupHistory(root);
  assert.deepEqual(history.map(entry => entry.id), [id1, id2]);
  assert.deepEqual(history[1].cleanedCount, 3);
});

test('M1 仅可在状态页处理的阻塞项提供跳转', SLOW, async t => {
  const h = await mixedClone(t);
  startService(h);
  for (const running of [true, false]) {
    if (!running) stopService(h);
    const preview = await disposePreviewOnline({registry:h.s.registry, agentsRoot:h.agentsRoot});
    const flags = new Map(preview.blocked.map(item => [item.reason, item.canOpenSessions]));
    assert.equal(flags.get('SESSION_RUNNING'), running);
    assert.equal(flags.get('PROCESS_ALIVE_OR_UNCONFIRMED'), false);
  }
});
