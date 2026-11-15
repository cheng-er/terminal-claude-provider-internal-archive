import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {spawn, execFileSync} from 'node:child_process';

const PASEO_EXE = 'C:/Program Files/Paseo/Paseo.exe';
const PASEO_RUNNER = 'C:/Program Files/Paseo/resources/app.asar.unpacked/dist/daemon/node-entrypoint-runner.js';
const DRIVER = path.resolve('tests/m6-popup-e2e-driver.mjs');
const TMP_PARENT = 'D:/CCSwitch/tmp';

function killTree(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], {stdio: 'ignore', windowsHide: true});
    } else {
      process.kill(pid, 'SIGKILL');
    }
  } catch {
    // exited
  }
}

test('replica daemon E2E: hidden terminal-claude emits 0 terminal activity, all 4 Agent notifications work, and ordinary terminal still reports', {timeout: 120000}, async () => {
  await fs.mkdir(TMP_PARENT, {recursive: true});
  const root = await fs.mkdtemp(path.join(TMP_PARENT, 'popup-e2e-'));
  await fs.writeFile(path.join(root, 'owner.json'), JSON.stringify({owner: 'm6-popup-e2e', pid: process.pid, createdAt: new Date().toISOString()}, null, 2));
  const env = {...process.env};
  delete env.NODE_OPTIONS;
  env.ELECTRON_RUN_AS_NODE = '1';
  env.M6_POPUP_ROOT = root;
  env.M6_SYSTEM_NODE = process.execPath;

  let child = null;
  try {
    const result = await new Promise((resolve, reject) => {
      child = spawn(PASEO_EXE, ['--disable-warning=DEP0040', PASEO_RUNNER, 'node-script', DRIVER], {
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => stdout += d);
      child.stderr.on('data', d => stderr += d);
      child.once('error', reject);
      child.once('close', code => resolve({code, stdout, stderr}));
    });
    assert.equal(result.code, 0, `Driver failed (${result.code}):\nSTDOUT:\n${result.stdout}\nSTDERR:\n${result.stderr}`);
    const evidence = JSON.parse(await fs.readFile(path.resolve('artifacts/m6-popup/e2e-results.json'), 'utf8'));
    assert.equal(evidence.passed, true);
    assert.equal(evidence.hiddenTerminalHttpCalls, 0);
    assert.equal(evidence.hiddenTerminalAttentionEvents, 0);
    assert.equal(evidence.agentAttentionScenarios.d_autonomousWakeup.reason, 'finished');
    assert.equal(evidence.agentAttentionScenarios.d_autonomousWakeup.shouldNotify, true);
  } finally {
    if (child?.pid) killTree(child.pid);
    const ledgerPath = path.join(root, 'pids.json');
    if (existsSync(ledgerPath)) {
      try {
        const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
        for (const pid of ledger.pids ?? []) killTree(pid);
      } catch {}
    }
    await new Promise(r => setTimeout(r, 500));
    await fs.rm(root, {recursive: true, force: true, maxRetries: 10, retryDelay: 250}).catch(() => {});
  }
});
