import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

assert.ok(process.env.M5_3K_SUT, 'M5_3K_SUT must explicitly name the frozen SUT');
const sut = path.resolve(process.env.M5_3K_SUT);
const load = name => import(pathToFileURL(path.join(sut, name)).href);
const {promptDraft, stableExitDraft} = await load('exit-draft.mjs');
const {terminalState} = await load('delivery.mjs');
const {ManagedOwner} = await load('managed-owner.mjs');
const {TakeoverWorker} = await load('takeover-worker.mjs');
const {registrationPath} = await load('registration.mjs');
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/m5-5a-exit-draft.capture.json', import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
const real = fixture.lines;
const top = real.findIndex(l => /^─{8,}$/u.test(l));
assert.equal(real[top + 1], '❯\u00a0/exit');
const draft = lines => promptDraft(lines, terminalState({lines}));
const variant = (text, extra = []) => [...real.slice(0, top + 1), text, ...extra, ...real.slice(top + 2)];

test('real CC 2.1.319 NBSP /exit draft survives completion suggestions', () => {
  assert.deepEqual(terminalState({lines: real}), {ready: false, reason: 'draft', box: true, busy: false});
  assert.equal(draft(real), '/exit');
});
test('real fixture at 80 columns changes only border lengths', () => {
  const lines = real.map(l => /^─{8,}$/u.test(l) ? '─'.repeat(80) : l);
  assert.equal(draft(lines), '/exit');
});
test('ordinary space still recognizes /exit', () => assert.equal(draft(variant('❯ /exit')), '/exit'));
test('promptDraft retains optional separator', () => assert.equal(promptDraft(variant('❯/exit'), {reason: 'draft'}), '/exit'));
for (const [name, text, expected, extra] of [
  ['two NBSP', '❯\u00a0\u00a0/exit', '\u00a0/exit'],
  ['NBSP then space', '❯\u00a0 /exit', ' /exit'],
  ['two ordinary spaces', '❯  /exit', ' /exit'],
  ['space then NBSP', '❯ \u00a0/exit', '\u00a0/exit'],
  ['tab', '❯\t/exit', '\t/exit'],
  ['ideographic space', '❯\u3000/exit', '\u3000/exit'],
  ['suffix text', '❯\u00a0/exit x', '/exit x'],
  ['second input line', '❯\u00a0/exit', undefined, ['second line']],
]) test(`reject ${name}`, () => assert.equal(draft(variant(text, extra)), expected));
test('blank continuation lines retain existing behavior', () => assert.equal(draft(variant('❯\u00a0/exit', ['', '  '])), '/exit'));
test('non-draft frame is not parsed', () => assert.equal(promptDraft(real, {reason: 'menu'}), undefined));

async function stability(frames, timeoutMs) {
  let time = 0, calls = 0;
  const result = await stableExitDraft(async () => {
    const flags = frames[Math.min(calls++, frames.length - 1)];
    const f = terminalState({lines: real});
    return {...f, present: true, promptText: promptDraft(real, f), ...flags};
  }, {now: () => time, pause: async ms => {time += ms;}, timeoutMs});
  return {result, calls};
}
test('three consecutive real NBSP frames become stable exactly on frame 3', async () => {
  const {result, calls} = await stability([{}], 100);
  assert.equal(result.exitDraftStable, true);
  assert.equal(calls, 3);
});
for (const flag of ['busy', 'menu']) {
  test(`${flag} interrupts the three-frame streak`, async () => {
    const sequence = [{}, {}, {[flag]: true}, {}, {}, {}];
    assert.equal((await stability(sequence, 200)).result.exitDraftStable, false, 'two frames after interruption are insufficient');
    const {result, calls} = await stability(sequence, 250);
    assert.equal(result.exitDraftStable, true);
    assert.equal(calls, 6);
  });
}

function isolated(t) {
  const parent = path.resolve(import.meta.dirname, '../tmp');
  fs.mkdirSync(parent, {recursive: true});
  const directory = fs.mkdtempSync(path.join(parent, 'owned-'));
  t.after(() => {
    assert.equal(path.dirname(directory), parent);
    assert.ok(path.basename(directory).startsWith('owned-'));
    fs.rmSync(directory, {recursive: true});
    if (fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
  });
  const b = {agentId: 'agent', acpSessionId: 'terminal-test', runId: 'run', terminalId: 'terminal', workspaceId: 'project', terminalWorkspaceId: 'hidden', cwd: directory, claudeSessionId: 'uuid', state: 'running'};
  const reg = {v: 1, terminalId: b.terminalId, managedAgentId: b.agentId, managedSessionId: b.acpSessionId, runId: b.runId, sessionId: b.claudeSessionId, workspaceId: 'hidden', cwd: directory, transcriptPath: path.join(directory, 'transcript.jsonl')};
  const write = (file, data) => {fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, JSON.stringify(data));};
  write(path.join(directory, 'managed', b.acpSessionId + '.json'), b);
  write(registrationPath(directory, b.terminalId), reg);
  write(registrationPath(directory, b.terminalId, b.runId), reg);
  fs.writeFileSync(reg.transcriptPath, '');
  return {directory, b, reg};
}
test('takeover-worker real adapter writes one Enter and reuses its durable receipt', async t => {
  const {directory, b} = isolated(t);
  const inputs = [];
  const client = {
    listTerminals: async () => ({terminals: [{id: b.terminalId, workspaceId: 'hidden'}]}),
    captureTerminal: async () => ({lines: real}),
    sendTerminalInput: async (id, input) => {inputs.push({id, ...input});},
  };
  const worker = new TakeoverWorker({directory, runtime: {}, log() {}});
  const source = {...b, sessionId: b.claudeSessionId};
  const row = {source, effects: {'1:exit-text': {status: 'done'}}};
  const ctx = {key: b.acpSessionId, epoch: 1, operationId: 'operation:1:exit-enter', assertCurrent: async () => row};
  const api = worker.api(client, {bindings: {}}, async () => {});
  const arg = {terminalId: b.terminalId, runId: b.runId, input: {kind: 'enter'}};
  await api.d.terminal.write(ctx, arg);
  await api.d.terminal.write(ctx, arg);
  assert.deepEqual(inputs, [{id: b.terminalId, type: 'input', data: '\r'}]);
  await worker.close();
});
test('managed-owner NBSP restart submits one Enter without closeHidden', async t => {
  const {directory, b} = isolated(t);
  let present = true, kills = 0, time = 0;
  const inputs = [], events = [];
  const client = {
    isConnected: true,
    listTerminals: async () => ({terminals: present ? [{id: b.terminalId, workspaceId: 'hidden'}] : []}),
    captureTerminal: async () => ({lines: real}),
    sendTerminalInput: async (id, {data}) => {inputs.push(data); if (data === '\r') present = false;},
    killTerminal: async () => {kills++; present = false; return {};},
  };
  const owner = new ManagedOwner({directory, runtime: {hiddenTerminal: true}, log: name => events.push(name)});
  owner.now = () => time;
  owner.pause = async ms => {time += ms;};
  await owner.stop(client, b, [{id: b.terminalId}], {explicitRestart: true});
  await owner.drain();
  assert.equal(b.state, 'archived');
  assert.deepEqual(inputs, ['\r']);
  assert.equal(kills, 0);
  assert.equal(events.includes('managed-restart-closed'), false);
  assert.equal(b.pendingRestartNotice, undefined);
});

test('managed-owner queued NBSP /exit submits exactly one Enter without forced restart', async t => {
  const {directory, b, reg} = isolated(t);
  let present = true, text = '', kills = 0, exitTimer, observedPendingDraft = 0;
  const inputs = [], events = [];
  let pasteObserved;
  const pasted = new Promise(resolve => {pasteObserved = resolve;});
  t.after(() => clearTimeout(exitTimer));
  const leaseFile = path.join(directory, 'terminal-writes', b.terminalId + '.lock');
  const client = {
    isConnected: true,
    listTerminals: async () => ({terminals: present ? [{id: b.terminalId, workspaceId: 'hidden'}] : []}),
    captureTerminal: async () => {
      if (text && !inputs.includes('\r')) {
        assert.equal(fs.existsSync(leaseFile), true, 'queue still owns its paste/Enter lease');
        observedPendingDraft++;
      }
      return {lines: ['─'.repeat(80), '❯\u00a0' + text, '─'.repeat(80), '']};
    },
    sendTerminalInput: async (id, {data}) => {
      inputs.push(data);
      if (data.startsWith('\x1b[200~')) {text = data.slice(6, -6); pasteObserved();}
      if (data === '\r' && !exitTimer) {
        fs.appendFileSync(reg.transcriptPath, JSON.stringify({type: 'user', uuid: 'exit-receipt', sessionId: reg.sessionId, message: {role: 'user', content: '/exit'}}) + '\n');
        // Retain the submitted draft beyond the owner's three-frame stability window.
        exitTimer = setTimeout(() => {present = false;}, 450);
      }
    },
    killTerminal: async () => {kills++; present = false; return {};},
  };
  const owner = new ManagedOwner({directory, runtime: {hiddenTerminal: true}, log: name => events.push(name)});
  let firstPause = true;
  owner.pause = async ms => {
    if (firstPause) {
      firstPause = false;
      await pasted;
      assert.deepEqual(inputs, ['\x1b[200~/exit\x1b[201~'], 'owner resumes while the queue Enter is pending under its lease');
      return;
    }
    await new Promise(resolve => setTimeout(resolve, ms));
  };
  await owner.stop(client, b, [{id: b.terminalId}], {explicitRestart: true});
  await owner.drain();
  const summary = {inputs, enterCount: inputs.filter(x => x === '\r').length, kills, forced: events.includes('managed-restart-closed'), notice: b.pendingRestartNotice?.kind, observedPendingDraft};
  console.log('QUEUED_NBSP_RESULT ' + JSON.stringify(summary));
  assert.ok(observedPendingDraft > 0, 'owner observed the queued NBSP draft before the queue Enter');
  assert.equal(summary.enterCount, 1);
  assert.equal(kills, 0);
  assert.equal(summary.forced, false);
  assert.equal(b.pendingRestartNotice, undefined);
  assert.deepEqual(inputs, ['\x1b[200~/exit\x1b[201~', '\r']);
  assert.equal(b.state, 'archived');
});
