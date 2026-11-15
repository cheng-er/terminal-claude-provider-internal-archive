import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {buildLaunchSpec} from '../stage/terminal-chat/launch-spec.mjs';
import {defaults} from '../stage/terminal-chat/managed-contract.mjs';
import {nativeEnvironment} from '../stage/terminal-chat/native-identity.mjs';
import {wrapFakeCli} from './m6-cli-admission-fixture.mjs';

const REAL_PASEO_CLI = JSON.parse(readFileSync(path.resolve('artifacts/m6-b/supplement3-production-pin.json'), 'utf8'));
const PASEO_HOOK_CMD = 'C:\\Program Files\\Paseo\\resources\\bin\\paseo.cmd';
const TMP_PARENT = 'D:/CCSwitch/tmp';

function spawnAsync(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, options);
    let stdout = '', stderr = '';
    child.stdout?.on('data', d => stdout += d);
    child.stderr?.on('data', d => stderr += d);
    child.once('error', reject);
    child.once('close', (status, signal) => resolve({status, signal, stdout, stderr}));
  });
}

async function withSpyServer(run) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      requests.push({
        method: req.method,
        url: req.url,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.statusCode = 204;
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const url = `http://127.0.0.1:${addr.port}/api/terminal-activity`;
  try {
    return await run({url, requests});
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function createJob(dir, {visible, fakeScript, paseoCli}) {
  const job = await buildLaunchSpec({
    directory: dir,
    binding: {
      agentId: 'agent-popup-strip',
      state: 'running',
      workspaceId: 'project-ws',
      terminalWorkspaceId: visible ? 'project-ws' : 'hidden-ws',
      cwd: dir,
      runId: visible ? 'run-visible' : 'run-hidden',
      acpSessionId: 'terminal-session-strip',
      effectiveOptions: defaults(),
    },
    runtime: {
      claudePath: process.execPath,
      claudeArgs: [fakeScript],
      url: 'ws://127.0.0.1:12345/ws',
      daemonEnv: {
        PASEO_AGENT_ID: 'agent-popup-strip',
        PASEO_WORKSPACE_ID: 'project-ws',
        PASEO_AGENT_CWD: dir,
      },
      paseoCli,
    },
    visible,
  });
  await fs.mkdir(path.join(job.registry, 'launch'), {recursive: true});
  await fs.mkdir(path.join(job.registry, 'managed'), {recursive: true});
  const jobFile = path.join(job.registry, 'launch', job.runId + '.json');
  await fs.writeFile(jobFile, JSON.stringify(job));
  await fs.writeFile(path.join(job.registry, 'managed', job.acpSessionId + '.json'), JSON.stringify({...job, state: 'running'}));
  return {job, jobFile};
}

test('hidden managed launch strips activity token and url (case-insensitively), blocks real Paseo Stop/Notification hooks, and keeps identity/CLI + visible takeover intact', async () => {
  await fs.mkdir(TMP_PARENT, {recursive: true});
  const root = await fs.mkdtemp(path.join(TMP_PARENT, 'popup-strip-'));
  try {
    await withSpyServer(async ({url, requests}) => {
      const hiddenDir = path.join(root, 'hidden');
      const visibleDir = path.join(root, 'visible');
      const cliDir = path.join(root, 'cli-send');
      await fs.mkdir(hiddenDir, {recursive: true});
      await fs.mkdir(visibleDir, {recursive: true});
      await fs.mkdir(cliDir, {recursive: true});

      const hookProbeBody = `
import {spawnSync} from 'node:child_process';
const tokenKeys = Object.keys(process.env).filter(k => /^PASEO_ACTIVITY_TOKEN$/i.test(k));
const urlKeys = Object.keys(process.env).filter(k => /^PASEO_TERMINAL_ACTIVITY_URL$/i.test(k));
const hookCmdStop = 'if defined PASEO_TERMINAL_ID (if defined PASEO_HOOK_CLI ("%PASEO_HOOK_CLI%" hooks claude Stop) else (paseo hooks claude Stop)) else (exit /b 0)';
const hookCmdIdle = 'if defined PASEO_TERMINAL_ID (if defined PASEO_HOOK_CLI ("%PASEO_HOOK_CLI%" hooks claude Notification) else (paseo hooks claude Notification)) else (exit /b 0)';
const rStop = spawnSync('cmd.exe', ['/d', '/s', '/c', '"' + hookCmdStop + '"'], {
  env: process.env,
  input: JSON.stringify({hook_event_name: 'Stop'}),
  encoding: 'utf8',
  windowsVerbatimArguments: true,
  windowsHide: true,
});
const rIdle = spawnSync('cmd.exe', ['/d', '/s', '/c', '"' + hookCmdIdle + '"'], {
  env: process.env,
  input: JSON.stringify({hook_event_name: 'Notification', notification_type: 'idle_prompt'}),
  encoding: 'utf8',
  windowsVerbatimArguments: true,
  windowsHide: true,
});
console.log('PROBE:' + JSON.stringify({
  tokenPresent: tokenKeys.length > 0,
  urlPresent: urlKeys.length > 0,
  terminalId: process.env.PASEO_TERMINAL_ID ?? null,
  workspaceId: process.env.PASEO_WORKSPACE_ID ?? null,
  agentId: process.env.PASEO_AGENT_ID ?? null,
  stopStatus: rStop.status,
  idleStatus: rIdle.status,
}));
`;
      const hiddenFake = path.join(hiddenDir, 'fake.mjs');
      const visibleFake = path.join(visibleDir, 'fake.mjs');
      await fs.writeFile(hiddenFake, hookProbeBody);
      await fs.writeFile(visibleFake, hookProbeBody);

      const hidden = await createJob(hiddenDir, {visible: false, fakeScript: hiddenFake, paseoCli: REAL_PASEO_CLI});
      const baseAmbient = {
        ...process.env,
        PASEO_AGENT_ID: 'creator-polluted',
        PASEO_TERMINAL_ID: 'term-hidden-1',
        PASEO_WORKSPACE_ID: 'hidden-ws',
        PASEO_ACTIVITY_TOKEN: 'synthetic-secret-token',
        PASEO_TERMINAL_ACTIVITY_URL: url,
        PASEO_HOOK_CLI: PASEO_HOOK_CMD,
      };

      // nativeEnvironment direct contract remains preserved per existing tests
      const directEnv = nativeEnvironment(hidden.job, baseAmbient);
      assert.equal(directEnv.PASEO_ACTIVITY_TOKEN, 'synthetic-secret-token');
      assert.equal(directEnv.PASEO_TERMINAL_ACTIVITY_URL, url);

      // 1) Hidden launch MUST strip activity token and URL from Claude child (even with mixed-case keys)
      const mixedAmbient = {...baseAmbient};
      delete mixedAmbient.PASEO_ACTIVITY_TOKEN;
      delete mixedAmbient.PASEO_TERMINAL_ACTIVITY_URL;
      mixedAmbient.paseo_activity_token = 'synthetic-secret-token';
      mixedAmbient.Paseo_Terminal_Activity_Url = url;

      const hiddenRun = await spawnAsync(process.execPath, [
        path.resolve('stage/terminal-chat/managed-launcher.mjs'),
        hidden.jobFile,
      ], {encoding: 'utf8', timeout: 25000, env: mixedAmbient, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
      assert.equal(hiddenRun.status, 0, hiddenRun.stderr);
      const hiddenProbeLine = hiddenRun.stdout.split(/\r?\n/).find(l => l.startsWith('PROBE:'));
      assert.ok(hiddenProbeLine, 'Expected PROBE output: ' + hiddenRun.stdout);
      const hiddenProbe = JSON.parse(hiddenProbeLine.slice(6));
      assert.equal(hiddenProbe.tokenPresent, false, 'Hidden Claude must NOT receive PASEO_ACTIVITY_TOKEN');
      assert.equal(hiddenProbe.urlPresent, false, 'Hidden Claude must NOT receive PASEO_TERMINAL_ACTIVITY_URL');
      assert.equal(hiddenProbe.terminalId, 'term-hidden-1');
      assert.equal(hiddenProbe.workspaceId, 'hidden-ws');
      assert.equal(hiddenProbe.agentId, 'agent-popup-strip');
      assert.equal(hiddenProbe.stopStatus, 0);
      assert.equal(hiddenProbe.idleStatus, 0);
      assert.equal(requests.length, 0, 'Hidden terminal Stop/Notification hooks must emit 0 terminal-activity HTTP requests');

      // 2) Managed CLI (paseo send --no-wait) continues working normally under hidden launch
      const sendFake = path.join(cliDir, 'fake-send.mjs');
      await fs.writeFile(sendFake, `
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
const d = JSON.parse(fs.readFileSync(process.env.TERMINAL_CHAT_PASEO_COMMAND_FILE, 'utf8'));
const r = spawnSync(d.program, [...d.args, 'send', '--no-wait', 'target', 'hello'], {
  env: {...process.env, ...d.env},
  encoding: 'utf8',
  shell: false,
});
console.log('SEND:' + JSON.stringify({status: r.status, out: r.stdout.trim(), err: r.stderr.trim()}));
`);
      const wrappedCli = await wrapFakeCli({
        program: process.execPath,
        args: ['-e', 'console.log(JSON.stringify({agent:process.env.PASEO_AGENT_ID,workspace:process.env.PASEO_WORKSPACE_ID,args:process.argv.slice(1)}))', '--'],
      }, cliDir);
      const sendJob = await createJob(cliDir, {visible: false, fakeScript: sendFake, paseoCli: wrappedCli});
      const sendRun = await spawnAsync(process.execPath, [
        path.resolve('stage/terminal-chat/managed-launcher.mjs'),
        sendJob.jobFile,
      ], {encoding: 'utf8', timeout: 20000, env: baseAmbient, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']});
      assert.equal(sendRun.status, 0, sendRun.stderr);
      const sendInfo = JSON.parse(sendRun.stdout.split(/\r?\n/).find(l => l.startsWith('SEND:')).slice(5));
      assert.equal(sendInfo.status, 0, sendInfo.err);
      assert.equal(JSON.parse(sendInfo.out).workspace, 'project-ws');
      assert.equal(JSON.parse(sendInfo.out).agent, 'agent-popup-strip');

      // 3) Visible launch (e.g. /take-over) MUST preserve activity reporting
      const visible = await createJob(visibleDir, {visible: true, fakeScript: visibleFake, paseoCli: REAL_PASEO_CLI});
      const visibleRun = await spawnAsync(process.execPath, [
        path.resolve('stage/terminal-chat/managed-launcher.mjs'),
        visible.jobFile,
      ], {
        encoding: 'utf8',
        timeout: 25000,
        env: {
          ...baseAmbient,
          PASEO_TERMINAL_ID: 'term-visible-1',
          PASEO_WORKSPACE_ID: 'project-ws',
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.equal(visibleRun.status, 0, visibleRun.stderr);
      const visibleProbeLine = visibleRun.stdout.split(/\r?\n/).find(l => l.startsWith('PROBE:'));
      assert.ok(visibleProbeLine, 'Expected visible PROBE output: ' + visibleRun.stdout);
      const visibleProbe = JSON.parse(visibleProbeLine.slice(6));
      assert.equal(visibleProbe.tokenPresent, true, 'Visible takeover launch must preserve PASEO_ACTIVITY_TOKEN');
      assert.equal(visibleProbe.urlPresent, true, 'Visible takeover launch must preserve PASEO_TERMINAL_ACTIVITY_URL');
      assert.equal(visibleProbe.stopStatus, 0);
      assert.equal(visibleProbe.idleStatus, 0);
      assert.equal(requests.length, 2, 'Visible terminal Stop + Notification hooks must report to /api/terminal-activity');
      assert.deepEqual(requests.map(r => JSON.parse(r.body)), [
        {terminalId: 'term-visible-1', token: 'synthetic-secret-token', state: 'idle'},
        {terminalId: 'term-visible-1', token: 'synthetic-secret-token', state: 'needs-input'},
      ]);
    });
  } finally {
    await fs.rm(root, {recursive: true, force: true});
  }
});
