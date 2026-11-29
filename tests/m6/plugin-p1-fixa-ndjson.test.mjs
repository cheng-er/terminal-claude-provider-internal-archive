import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {bridgeConnector} from '../../stage/terminal-chat/server/transport.mjs';
import {PromptBinding} from '../../stage/terminal-chat/server/prompt-binding.mjs';

const bridgePath = path.resolve(import.meta.dirname, '../../stage/terminal-chat/bridge.mjs');
const managedBridgePath = path.resolve(import.meta.dirname, '../../stage/terminal-chat/managed-bridge.mjs');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const within = (promise, ms, label) => {
  let timer;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(Error(`${label} timed out after ${ms} ms`)), ms);
    timer.unref();
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
};

async function makeRoot(t, prefix) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  return root;
}

async function bridgeEnvironment(root) {
  const runtime = path.join(root, 'runtime.json');
  await fs.writeFile(runtime, JSON.stringify({
    registry: root,
    managedEnabled: true,
    paseoInstallRoot: root,
    hiddenTerminal: true,
    nativeMcpPrivateRoot: path.join(root, 'keys'),
    url: 'ws://127.0.0.1:1/ws',
  }));
  const env = Object.fromEntries(Object.entries({
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
    ComSpec: process.env.ComSpec,
    PATHEXT: process.env.PATHEXT,
    PATH: process.env.PATH,
    USERPROFILE: root,
    HOME: root,
    PASEO_HOME: root,
    CLAUDE_CONFIG_DIR: root,
    PASEO_AGENT_ID: 'agent-fixa',
    TERMINAL_CHAT_RUNTIME: runtime,
    TERMINAL_CHAT_REGISTRY: root,
    TERMINAL_CHAT_LOG_DIR: root,
    TERMINAL_CHAT_PASEO_CONFIG: path.join(root, 'absent.json'),
    TERMINAL_CHAT_NO_WATCH: '1',
  }).filter(([, value]) => value !== undefined));
  return env;
}

async function spawnBridge(t, root, {preload, env} = {}) {
  const base = await bridgeEnvironment(root);
  const args = [];
  if (preload) args.push('--import', pathToFileURL(preload).href);
  args.push(bridgePath, '--terminal-chat-direct-mcp');
  const child = spawn(process.execPath, args, {
    cwd: root,
    env: {...base, ...env},
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await Promise.race([once(child, 'close'), delay(3000)]);
    }
  });
  return {
    child,
    output: () => stdout,
    errors: () => stderr,
  };
}

async function waitClose(child, ms = 30000) {
  const timer = setTimeout(() => child.kill(), ms);
  try {
    return await once(child, 'close');
  } finally {
    clearTimeout(timer);
  }
}

function jsonLines(text) {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\r?\n/).map(line => JSON.parse(line)) : [];
}

async function bridgeExitRows(root) {
  let names;
  try {
    names = await fs.readdir(root);
  } catch {
    return [];
  }
  const rows = [];
  for (const name of names.filter(name => name.endsWith('.ndjson')).sort()) {
    const text = await fs.readFile(path.join(root, name), 'utf8');
    for (const line of text.trim().split(/\r?\n/).filter(Boolean)) {
      const row = JSON.parse(line);
      if (row.event === 'bridge-exit') rows.push(row.message);
    }
  }
  return rows;
}

async function waitForFile(file, ms = 3000) {
  const end = Date.now() + ms;
  for (;;) {
    try {
      await fs.access(file);
      return;
    } catch {
      if (Date.now() >= end) throw Error(`missing ${file}`);
      await delay(25);
    }
  }
}

test('scenario 1: bridgeConnector reads raw U+2028 and U+2029 from plugin stdout and keeps the connection open', async () => {
  const script = String.raw`
    const readline = require('node:readline');
    const rl = readline.createInterface({input: process.stdin});
    rl.on('line', line => {
      const message = JSON.parse(line);
      const reply = JSON.stringify({jsonrpc: '2.0', id: message.id, result: {echo: message.params.text, raw: 'a\u2028b\u2029c'}});
      process.stdout.write(reply + '\n');
    });
  `;
  const connector = bridgeConnector({command: process.execPath, args: ['-e', script, '--'], env: process.env}, {}, new PromptBinding());
  const stream = await connector();
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  try {
    await writer.write({jsonrpc: '2.0', id: 1, method: 'echo', params: {text: 'plain'}});
    const first = await within(reader.read(), 15000, 'scenario 1 first read');
    assert.equal(first.done, false);
    assert.equal(first.value.id, 1);
    assert.equal(first.value.result.raw, 'a\u2028b\u2029c');
    await writer.write({jsonrpc: '2.0', id: 2, method: 'echo', params: {text: 'after'}});
    const second = await within(reader.read(), 15000, 'scenario 1 second read');
    assert.equal(second.done, false);
    assert.equal(second.value.id, 2);
    assert.equal(second.value.result.echo, 'after');
  } finally {
    await writer.close().catch(() => {});
    await reader.cancel().catch(() => {});
    await connector.shutdown().catch(() => {});
  }
});

test('scenario 2: bridge stdin accepts raw U+2028 and U+2029 and replies', async t => {
  const root = await makeRoot(t, 'fixa-stdin-raw-');
  const env = await bridgeEnvironment(root);
  const request = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {note: 'x\u2028y\u2029z'}});
  const result = spawnSync(process.execPath, [bridgePath, '--terminal-chat-direct-mcp'], {
    env,
    input: request + '\n',
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
  const replies = jsonLines(result.stdout);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, 1);
  assert.equal(replies[0].result.protocolVersion, 1);
});

test('scenario 3: bridge output escapes U+2028 and U+2029 in every JSON line', async t => {
  const root = await makeRoot(t, 'fixa-stdin-encode-');
  const preload = path.join(root, 'inject.mjs');
  await fs.writeFile(preload, String.raw`
    const original = JSON.stringify;
    JSON.stringify = function (value, ...rest) {
      const text = original.call(this, value, ...rest);
      return typeof text === 'string'
        ? text.replaceAll('FIXA_LS_MARKER', '\u2028').replaceAll('FIXA_PS_MARKER', '\u2029')
        : text;
    };
  `);
  const {child, output, errors} = await spawnBridge(t, root, {preload});
  child.stdin.end(JSON.stringify({jsonrpc: '2.0', id: 'FIXA_LS_MARKER-FIXA_PS_MARKER', method: 'initialize'}));
  const [status] = await waitClose(child);
  assert.equal(status, 0, errors());
  const stdout = output();
  assert.equal(stdout.includes('\u2028'), false);
  assert.equal(stdout.includes('\u2029'), false);
  assert.equal(stdout.includes('\\u2028'), true);
  assert.equal(stdout.includes('\\u2029'), true);
  const replies = jsonLines(stdout);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, '\u2028-\u2029');
  assert.equal(replies[0].result.protocolVersion, 1);
});

test('scenario 4a: bridgeConnector reassembles split UTF-8, CRLF, a final line without LF, and a 1 MB line', async () => {
  const script = String.raw`
    const message1 = JSON.stringify({jsonrpc: '2.0', id: 1, result: {text: '汉字🙂尾'}}) + '\n';
    const message2 = JSON.stringify({jsonrpc: '2.0', id: 2, result: {text: 'crlf'}}) + '\r\n';
    const message3 = JSON.stringify({jsonrpc: '2.0', id: 3, result: {text: 'L'.repeat(1024 * 1024)}});
    const first = Buffer.from(message1, 'utf8');
    const emoji = Buffer.from('🙂', 'utf8');
    const at = first.indexOf(emoji) + 1;
    const second = Buffer.from(message2, 'utf8');
    const parts = [first.subarray(0, at), first.subarray(at), second.subarray(0, second.length - 1), second.subarray(second.length - 1), Buffer.from(message3, 'utf8')];
    let index = 0;
    const next = () => {
      if (index >= parts.length) {
        setTimeout(() => process.exit(0), 50);
        return;
      }
      process.stdout.write(parts[index++]);
      setTimeout(next, 20);
    };
    next();
  `;
  const connector = bridgeConnector({command: process.execPath, args: ['-e', script, '--'], env: process.env}, {}, new PromptBinding());
  const stream = await connector();
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  try {
    const first = await within(reader.read(), 20000, 'scenario 4a first read');
    const second = await within(reader.read(), 20000, 'scenario 4a second read');
    const third = await within(reader.read(), 20000, 'scenario 4a third read');
    assert.equal(first.done, false);
    assert.equal(second.done, false);
    assert.equal(third.done, false);
    assert.equal(first.value.id, 1);
    assert.equal(first.value.result.text, '汉字🙂尾');
    assert.equal(second.value.id, 2);
    assert.equal(second.value.result.text, 'crlf');
    assert.equal(third.value.id, 3);
    assert.equal(third.value.result.text.length, 1024 * 1024);
    assert.equal(third.value.result.text, 'L'.repeat(1024 * 1024));
  } finally {
    await writer.close().catch(() => {});
    await reader.cancel().catch(() => {});
    await connector.shutdown().catch(() => {});
  }
});

test('scenario 4b: bridge stdin reassembles split UTF-8, CRLF, a final line without LF, and a 1 MB line', async t => {
  const root = await makeRoot(t, 'fixa-stdin-chunks-');
  const {child, output, errors} = await spawnBridge(t, root);
  const first = Buffer.from(JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize', params: {note: '汉字🙂尾'}}) + '\n', 'utf8');
  const emoji = Buffer.from('🙂', 'utf8');
  const at = first.indexOf(emoji) + 1;
  child.stdin.write(first.subarray(0, at));
  await delay(40);
  child.stdin.write(first.subarray(at));
  const second = Buffer.from(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'unknown/method', params: {text: 'crlf'}}) + '\r\n', 'utf8');
  child.stdin.write(second.subarray(0, second.length - 1));
  await delay(40);
  child.stdin.write(second.subarray(second.length - 1));
  await delay(40);
  child.stdin.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'unknown/method', params: {text: 'L'.repeat(1024 * 1024)}}));
  child.stdin.end();
  const [status] = await waitClose(child);
  assert.equal(status, 0, errors());
  const replies = jsonLines(output());
  assert.equal(replies.length, 3);
  assert.equal(replies.find(reply => reply.id === 1)?.result?.protocolVersion, 1);
  assert.equal(replies.find(reply => reply.id === 2)?.error?.code, -32601);
  assert.equal(replies.find(reply => reply.id === 3)?.error?.code, -32601);
});

async function runBridgeExitCase(t, expected, throwCode) {
  const root = await makeRoot(t, `fixa-exit-${expected}-`);
  let options = {};
  if (throwCode) {
    const preload = path.join(root, 'close-failure.mjs');
    await fs.writeFile(preload, [
      "import {pathToFileURL} from 'node:url';",
      "const {ManagedBridge} = await import(pathToFileURL(process.env.FIXA_MANAGED_BRIDGE).href);",
      "ManagedBridge.prototype.closeDirect = async function () { throw Object.assign(Error('fixture close failure'), {code: process.env.FIXA_CLOSE_THROW}); };",
      '',
    ].join('\n'));
    options = {preload, env: {FIXA_CLOSE_THROW: throwCode, FIXA_MANAGED_BRIDGE: managedBridgePath}};
  }
  const {child, output, errors} = await spawnBridge(t, root, options);
  const tail = throwCode
    ? JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize'}) + '\n' + JSON.stringify({jsonrpc: '2.0', method: '_terminal_chat/close'})
    : JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize'});
  child.stdin.end(tail);
  const [status] = await waitClose(child);
  assert.equal(status, expected, errors());
  const replies = jsonLines(output());
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, 1);
  assert.equal(replies[0].result.protocolVersion, 1);
  assert.deepEqual(await bridgeExitRows(root), [{code: expected, reason: 'transport-closed'}]);
}

test('scenario 5a: stdin end processes the tail once and exits 0 on the normal path', async t => {
  await runBridgeExitCase(t, 0);
});

test('scenario 5b: stdin end preserves exit 73 for DIRECT_MCP_EXIT_UNCONFIRMED', async t => {
  await runBridgeExitCase(t, 73, 'DIRECT_MCP_EXIT_UNCONFIRMED');
});

test('scenario 5c: stdin end preserves exit 73 for DIRECT_MCP_PENDING_LAUNCHER_GONE', async t => {
  await runBridgeExitCase(t, 73, 'DIRECT_MCP_PENDING_LAUNCHER_GONE');
});

test('scenario 5d: stdin end preserves exit 1 for other close failures', async t => {
  await runBridgeExitCase(t, 1, 'FIXTURE_CLOSE_FAILURE');
});

test('scenario 6: stdin close without end matches readline and does nothing', async t => {
  const root = await makeRoot(t, 'fixa-stdin-close-');
  const marker = path.join(root, 'stdin-event.txt');
  const preload = path.join(root, 'fake-stdin.mjs');
  await fs.writeFile(preload, String.raw`
    import {writeFileSync} from 'node:fs';
    import {Readable} from 'node:stream';
    const fake = new Readable({read() {}});
    Object.defineProperty(process, 'stdin', {value: fake, configurable: true});
    const marker = process.env.FIXA_STDIN_MARKER;
    fake.on('end', () => writeFileSync(marker, 'end'));
    fake.on('close', () => writeFileSync(marker, 'close'));
    fake.on('newListener', event => {
      if (event !== 'data') return;
      setImmediate(() => {
        fake.push(process.env.FIXA_STDIN_TAIL);
        setImmediate(() => fake.destroy());
      });
    });
  `);
  const {child, output} = await spawnBridge(t, root, {
    preload,
    env: {
      FIXA_STDIN_MARKER: marker,
      FIXA_STDIN_TAIL: JSON.stringify({jsonrpc: '2.0', id: 6, method: 'initialize'}),
    },
  });
  let exited = false;
  const closed = once(child, 'close').then(result => { exited = true; return result; });
  await Promise.race([closed, delay(1500)]);
  await waitForFile(marker);
  assert.equal(await fs.readFile(marker, 'utf8'), 'close');
  assert.equal(output(), '');
  assert.deepEqual(await bridgeExitRows(root), []);
  if (!exited) {
    child.kill();
    await once(child, 'close');
  }
});

test('scenario 7a: bridge stdin ignores blank lines', async t => {
  const root = await makeRoot(t, 'fixa-stdin-blank-');
  const env = await bridgeEnvironment(root);
  const request = JSON.stringify({jsonrpc: '2.0', id: 1, method: 'initialize'});
  const result = spawnSync(process.execPath, [bridgePath, '--terminal-chat-direct-mcp'], {
    env,
    input: '\n\n' + request + '\n',
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });
  assert.equal(result.status, 0, result.stderr);
  const replies = jsonLines(result.stdout);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].id, 1);
  assert.equal(replies[0].result.protocolVersion, 1);
});

test('scenario 7b: bridgeConnector reports an unparseable plugin line and closes the connection', async () => {
  const script = String.raw`
    process.stdin.resume();
    process.stdout.write('not-json\n');
    process.stdin.on('end', () => process.exit(0));
  `;
  const connector = bridgeConnector({command: process.execPath, args: ['-e', script, '--'], env: process.env}, {}, new PromptBinding());
  const stream = await connector();
  const reader = stream.readable.getReader();
  try {
    await assert.rejects(within(reader.read(), 15000, 'scenario 7b read'), SyntaxError);
  } finally {
    await reader.cancel().catch(() => {});
    await connector.shutdown().catch(() => {});
  }
  assert.equal(connector.exitStatus()?.code, 0);
});
