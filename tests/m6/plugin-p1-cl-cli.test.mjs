import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_PASEO_INSTALL_ROOT,
  PLUGIN_ID,
  TIMEOUTS,
  createPluginCli,
  defaultRun,
  pluginRevision,
} from '../../deploy/paseo-plugin-cli.mjs';

const VALID_REF = '0123456789abcdef0123456789abcdef01234567';
const FAKE_ROOT = path.resolve('D:\\fake-paseo-root');
const FAKE_HOME = path.resolve('D:\\fake-paseo-home');

function expectedPrefixArgs(root) {
  return [
    '--disable-warning=DEP0040',
    path.join(root, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js'),
    'node-script',
    path.join(root, 'resources', 'app.asar', 'node_modules', '@getpaseo', 'cli', 'dist', 'index.js'),
  ];
}

function serializeError(err) {
  return JSON.stringify({
    name: err?.name,
    message: err?.message,
    code: err?.code,
    detail: err?.detail,
    ...err,
  });
}

async function withEnv(overrides, fn) {
  const backup = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    backup.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, prev] of backup.entries()) {
      if (prev === undefined) delete process.env[key];
      else process.env[key] = prev;
    }
  }
}

test('exports PLUGIN_ID, DEFAULT_PASEO_INSTALL_ROOT, and TIMEOUTS constants', () => {
  assert.equal(PLUGIN_ID, 'terminal-claude-provider');
  assert.equal(DEFAULT_PASEO_INSTALL_ROOT, 'C:\\Program Files\\Paseo');
  assert.equal(TIMEOUTS.default, 60000);
  assert.equal(TIMEOUTS.install, 330000);
  assert.equal(TIMEOUTS.update, 330000);
  assert.equal(TIMEOUTS.daemonStart, 660000);
  assert.equal(TIMEOUTS.list, 60000);
  assert.equal(TIMEOUTS.disable, 60000);
  assert.equal(TIMEOUTS.enable, 60000);
  assert.equal(TIMEOUTS.remove, 60000);
  assert.equal(TIMEOUTS.configGet, 60000);
  assert.equal(TIMEOUTS.configSetJson, 60000);
  assert.equal(TIMEOUTS.daemonStatus, 60000);
  assert.equal(TIMEOUTS.daemonStop, 90000);
});

test('every CLI method builds exact file, argv, env, and timeoutMs', async () => {
  await withEnv(
    {
      PASEO_HOME: 'D:\\inherited-home',
      PASEO_HOST: 'http://127.0.0.1:19999',
      paseo_custom_flag: 'inherited',
      CL_KEEP_ENV: 'preserved',
    },
    async () => {
      const calls = [];
      const run = async (file, args, opts) => {
        calls.push({ file, args, opts });
        return { code: 0, stdout: JSON.stringify({ ok: true, count: calls.length }), stderr: '', timedOut: false };
      };
      const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
      const cases = [
        {
          call: () => cli.list(),
          subArgs: ['plugin', 'ls', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.disable(),
          subArgs: ['plugin', 'disable', PLUGIN_ID, '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.enable(),
          subArgs: ['plugin', 'enable', PLUGIN_ID, '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.remove(),
          subArgs: ['plugin', 'remove', PLUGIN_ID, '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () =>
            cli.install({
              remote: 'https://example.com/org/repo.git',
              ref: VALID_REF,
              pluginPath: 'stage/terminal-chat/provider',
            }),
          subArgs: [
            'plugin',
            'install',
            'https://example.com/org/repo.git',
            '--id',
            PLUGIN_ID,
            '--ref',
            VALID_REF,
            '--path',
            'stage/terminal-chat/provider',
            '--json',
            '--home',
            FAKE_HOME,
          ],
          timeoutMs: TIMEOUTS.install,
        },
        {
          call: () =>
            cli.install({
              remote: 'file:///D:/repos/local-plugin',
              ref: VALID_REF,
              pluginPath: 'stage/terminal-chat/provider',
            }),
          subArgs: [
            'plugin',
            'install',
            'file:///D:/repos/local-plugin',
            '--id',
            PLUGIN_ID,
            '--ref',
            VALID_REF,
            '--path',
            'stage/terminal-chat/provider',
            '--json',
            '--home',
            FAKE_HOME,
          ],
          timeoutMs: TIMEOUTS.install,
        },
        {
          call: () => cli.update({ ref: VALID_REF }),
          subArgs: ['plugin', 'update', PLUGIN_ID, '--ref', VALID_REF, '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.update,
        },
        {
          call: () => cli.configGet('agents.providers'),
          subArgs: ['daemon', 'config', 'get', 'agents.providers', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.configGet('pluginsEnabled'),
          subArgs: ['daemon', 'config', 'get', 'pluginsEnabled', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.configSetJson('pluginsEnabled', true),
          subArgs: ['daemon', 'config', 'set', 'pluginsEnabled', 'true', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.daemonStatus(),
          subArgs: ['daemon', 'status', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.default,
        },
        {
          call: () => cli.daemonStop(),
          subArgs: ['daemon', 'stop', '--timeout', '60', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.daemonStop,
        },
        {
          call: () => cli.daemonStart(),
          subArgs: ['daemon', 'start', '--json', '--home', FAKE_HOME],
          timeoutMs: TIMEOUTS.daemonStart,
        },
      ];

      const prefix = expectedPrefixArgs(FAKE_ROOT);
      const expectedFile = path.join(FAKE_ROOT, 'Paseo.exe');
      const expectedCliEnv = path.join(FAKE_ROOT, 'resources', 'bin', 'paseo.cmd');

      for (let i = 0; i < cases.length; i++) {
        const res = await cases[i].call();
        assert.deepEqual(res, { ok: true, count: i + 1 });
        const recorded = calls[i];
        assert.equal(recorded.file, expectedFile);
        assert.deepEqual(recorded.args, [...prefix, ...cases[i].subArgs]);
        assert.equal(recorded.opts.timeoutMs, cases[i].timeoutMs);
        assert.equal(recorded.opts.env.ELECTRON_RUN_AS_NODE, '1');
        assert.equal(recorded.opts.env.PASEO_NODE_ENV, 'production');
        assert.equal(recorded.opts.env.PASEO_CLI, expectedCliEnv);
        assert.equal(recorded.opts.env.CL_KEEP_ENV, 'preserved');
        const paseoKeys = Object.keys(recorded.opts.env).filter(k => /^paseo_/i.test(k)).sort();
        assert.deepEqual(paseoKeys, ['PASEO_CLI', 'PASEO_NODE_ENV']);
      }

      const defaultRootCalls = [];
      const defaultCli = createPluginCli({
        home: FAKE_HOME,
        run: async (file, args, opts) => {
          defaultRootCalls.push({ file, args, opts });
          return { code: 0, stdout: '[]', stderr: '', timedOut: false };
        },
      });
      await defaultCli.list();
      assert.equal(defaultRootCalls[0].file, path.join(DEFAULT_PASEO_INSTALL_ROOT, 'Paseo.exe'));
      assert.equal(
        defaultRootCalls[0].opts.env.PASEO_CLI,
        path.join(DEFAULT_PASEO_INSTALL_ROOT, 'resources', 'bin', 'paseo.cmd'),
      );
    },
  );
});

test('environment strips all PASEO_* keys case-insensitively', async () => {
  await withEnv(
    {
      PASEO_HOME: 'D:\\env-home',
      PASEO_HOST: 'http://127.0.0.1:18888',
      paseo_token: 'lower',
      PaSeO_DeBuG: 'mixed',
      PASEO_NODE_ENV: 'development',
      PASEO_CLI: 'D:\\wrong\\paseo.cmd',
    },
    async () => {
      let seenEnv = null;
      const cli = createPluginCli({
        paseoInstallRoot: FAKE_ROOT,
        home: FAKE_HOME,
        run: async (_file, _args, opts) => {
          seenEnv = opts.env;
          return { code: 0, stdout: '{}', stderr: '', timedOut: false };
        },
      });
      await cli.daemonStatus();
      assert.equal(seenEnv.ELECTRON_RUN_AS_NODE, '1');
      assert.equal(seenEnv.PASEO_NODE_ENV, 'production');
      assert.equal(seenEnv.PASEO_CLI, path.join(FAKE_ROOT, 'resources', 'bin', 'paseo.cmd'));
      for (const key of Object.keys(seenEnv)) {
        if (/^paseo_/i.test(key)) {
          assert.ok(key === 'PASEO_NODE_ENV' || key === 'PASEO_CLI', `unexpected env key: ${key}`);
        }
      }
      assert.equal(Object.hasOwn(seenEnv, 'PASEO_HOME'), false);
      assert.equal(Object.hasOwn(seenEnv, 'PASEO_HOST'), false);
      assert.equal(Object.hasOwn(seenEnv, 'paseo_token'), false);
      assert.equal(Object.hasOwn(seenEnv, 'PaSeO_DeBuG'), false);
    },
  );
});

test('rejects non-absolute home without calling run', () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  for (const badHome of ['relative/home', './home', 'C:rel', '', '   ', undefined, null]) {
    assert.throws(
      () => createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: badHome, run }),
      { code: 'PASEO_CLI_INVALID_INPUT' },
    );
  }
  assert.equal(called, 0);
});

test('rejects non-absolute paseoInstallRoot without calling run', () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  for (const badRoot of ['relative/paseo', './paseo', 'Paseo', 'C:Paseo', '', '   ', null]) {
    assert.throws(
      () => createPluginCli({ paseoInstallRoot: badRoot, home: FAKE_HOME, run }),
      { code: 'PASEO_CLI_INVALID_INPUT' },
    );
  }
  assert.equal(called, 0);
});

test('rejects invalid ref without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  const badRefs = [
    VALID_REF.slice(0, 39),
    VALID_REF + 'a',
    VALID_REF.toUpperCase(),
    ' ' + VALID_REF,
    VALID_REF + ' ',
    VALID_REF.slice(0, 20) + ' ' + VALID_REF.slice(21),
    'g'.repeat(40),
    '',
    undefined,
  ];
  for (const ref of badRefs) {
    await assert.rejects(
      () => cli.install({ remote: 'https://example.com/repo.git', ref, pluginPath: 'stage/terminal-chat/provider' }),
      { code: 'PASEO_CLI_INVALID_INPUT' },
    );
    await assert.rejects(() => cli.update({ ref }), { code: 'PASEO_CLI_INVALID_INPUT' });
  }
  assert.equal(called, 0);
});

test('rejects invalid remote without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  const badRemotes = [
    'git:D:\\repo',
    'http://example.com/repo.git',
    'relative/repo',
    './repo',
    'D:\\local\\repo',
    'ssh://git@example.com/repo.git',
    'file://host/share/repo',
    'file:///',
    'https://',
    'https://example.com/repo with space',
    '',
    undefined,
  ];
  for (const remote of badRemotes) {
    await assert.rejects(
      () => cli.install({ remote, ref: VALID_REF, pluginPath: 'stage/terminal-chat/provider' }),
      { code: 'PASEO_CLI_INVALID_INPUT' },
    );
  }
  assert.equal(called, 0);
});

test('rejects invalid pluginPath without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  const badPaths = [
    '../provider',
    'stage/../provider',
    '..',
    '/stage/provider',
    'stage\\provider',
    'stage//provider',
    'stage/provider/',
    'C:/provider',
    '',
    undefined,
  ];
  for (const pluginPath of badPaths) {
    await assert.rejects(
      () => cli.install({ remote: 'https://example.com/repo.git', ref: VALID_REF, pluginPath }),
      { code: 'PASEO_CLI_INVALID_INPUT' },
    );
  }
  assert.equal(called, 0);
});

test('rejects non-whitelisted config path without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  const badPaths = [
    'agents.providers.terminal-claude',
    'plugins',
    'plugins.terminal-claude-provider',
    'listen',
    '',
    undefined,
  ];
  for (const configPath of badPaths) {
    await assert.rejects(() => cli.configGet(configPath), { code: 'PASEO_CLI_INVALID_INPUT' });
    await assert.rejects(() => cli.configSetJson(configPath, {}), { code: 'PASEO_CLI_INVALID_INPUT' });
  }
  assert.equal(called, 0);
});

test('rejects agents.providers in configSetJson without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  await assert.rejects(() => cli.configSetJson('agents.providers', { other: { enabled: true } }), {
    code: 'PASEO_CLI_INVALID_INPUT',
  });
  assert.equal(called, 0);
});

test('configGet returns full official envelope including redacted value without unwrapping', async () => {
  const envelope = {
    source: 'configured',
    path: 'agents.providers',
    set: true,
    value: {
      claude: {
        env: { ANTHROPIC_API_KEY: '[redacted]' },
      },
    },
  };
  const cli = createPluginCli({
    paseoInstallRoot: FAKE_ROOT,
    home: FAKE_HOME,
    run: async () => ({ code: 0, stdout: JSON.stringify(envelope), stderr: '', timedOut: false }),
  });
  const result = await cli.configGet('agents.providers');
  assert.deepEqual(result, envelope);
});

test('rejects non-JSON-serializable value in configSetJson without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  const circular = {};
  circular.self = circular;
  for (const badValue of [undefined, () => {}, Symbol('s'), 1n, circular]) {
    await assert.rejects(() => cli.configSetJson('pluginsEnabled', badValue), {
      code: 'PASEO_CLI_INVALID_INPUT',
    });
  }
  assert.equal(called, 0);
});

test('rejects configSetJson value containing [redacted] without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  const redactedValues = [
    '[redacted]',
    { nested: { apiKey: '[redacted]' } },
    ['prefix-[redacted]-suffix'],
    { '[redacted]': true },
  ];
  for (const value of redactedValues) {
    await assert.rejects(() => cli.configSetJson('pluginsEnabled', value), {
      code: 'PASEO_CLI_INVALID_INPUT',
    });
  }
  assert.equal(called, 0);
});

test('rejects forbidden flags --force, --keep-terminals, --yes without calling run', async () => {
  let called = 0;
  const run = async () => {
    called++;
    return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  };
  const cli = createPluginCli({ paseoInstallRoot: FAKE_ROOT, home: FAKE_HOME, run });
  for (const flag of ['--force', '--keep-terminals', '--yes', '--force=true']) {
    await assert.rejects(
      () => cli.install({ remote: 'https://example.com/repo.git', ref: VALID_REF, pluginPath: flag }),
      { code: 'PASEO_CLI_INVALID_INPUT' },
    );
  }
  assert.equal(called, 0);
});

test('throws PASEO_CLI_TIMEOUT on timeout without leaking stderr or paths', async () => {
  const marker = 'MARKER_TIMEOUT_SECRET_991';
  const cli = createPluginCli({
    paseoInstallRoot: FAKE_ROOT,
    home: FAKE_HOME,
    run: async () => ({
      code: 1,
      stdout: '',
      stderr: `${marker} ${FAKE_HOME}`,
      timedOut: true,
    }),
  });
  let caught = null;
  try {
    await cli.daemonStatus();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.code, 'PASEO_CLI_TIMEOUT');
  const serialized = serializeError(caught);
  assert.equal(serialized.includes(marker), false);
  assert.equal(serialized.includes(FAKE_HOME), false);
});

for (const allowedCode of [
  'DAEMON_NOT_RUNNING',
  'DAEMON_UNREACHABLE',
  'STOP_NOT_CONFIRMED',
  'CONFIG_SAVED_RELOAD_FAILED',
  'TARGET_AMBIGUOUS',
  'DAEMON_START_FAILED',
  'DAEMON_NOT_READY',
]) {
  test(`throws PASEO_CLI_FAILED with whitelisted detail ${allowedCode} without leaking stderr`, async () => {
    const marker = `MARKER_WHITE_${allowedCode}`;
    const stderrPayload =
      allowedCode === 'DAEMON_NOT_RUNNING'
        ? 'Trusting plugin code: server code runs unsandboxed\n' +
          JSON.stringify({ error: { code: allowedCode, message: `${marker} ${FAKE_HOME}` } }, null, 2)
        : JSON.stringify({ error: { code: allowedCode, message: `${marker} ${FAKE_HOME}` } });
    const cli = createPluginCli({
      paseoInstallRoot: FAKE_ROOT,
      home: FAKE_HOME,
      run: async () => ({ code: 1, stdout: '', stderr: stderrPayload, timedOut: false }),
    });
    let caught = null;
    try {
      await cli.list();
    } catch (err) {
      caught = err;
    }
    assert.ok(caught);
    assert.equal(caught.code, 'PASEO_CLI_FAILED');
    assert.equal(caught.detail, allowedCode);
    const serialized = serializeError(caught);
    assert.equal(serialized.includes(marker), false);
    assert.equal(serialized.includes(FAKE_HOME), false);
  });
}

test('throws PASEO_CLI_FAILED with detail UNKNOWN for non-whitelisted error code or plain stderr', async () => {
  const markerA = 'MARKER_NONWHITE_CODE_404';
  const markerB = 'MARKER_PLAIN_STDERR_505';
  const cliA = createPluginCli({
    paseoInstallRoot: FAKE_ROOT,
    home: FAKE_HOME,
    run: async () => ({
      code: 1,
      stdout: '',
      stderr: JSON.stringify({ error: { code: 'SOME_OTHER_CODE', message: `${markerA} ${FAKE_HOME}` } }),
      timedOut: false,
    }),
  });
  let errA = null;
  try {
    await cliA.list();
  } catch (err) {
    errA = err;
  }
  assert.ok(errA);
  assert.equal(errA.code, 'PASEO_CLI_FAILED');
  assert.equal(errA.detail, 'UNKNOWN');
  assert.equal(serializeError(errA).includes(markerA), false);
  assert.equal(serializeError(errA).includes(FAKE_HOME), false);

  const cliB = createPluginCli({
    paseoInstallRoot: FAKE_ROOT,
    home: FAKE_HOME,
    run: async () => ({ code: 1, stdout: '', stderr: `fatal: ${markerB} ${FAKE_ROOT}`, timedOut: false }),
  });
  let errB = null;
  try {
    await cliB.remove();
  } catch (err) {
    errB = err;
  }
  assert.ok(errB);
  assert.equal(errB.code, 'PASEO_CLI_FAILED');
  assert.equal(errB.detail, 'UNKNOWN');
  assert.equal(serializeError(errB).includes(markerB), false);
  assert.equal(serializeError(errB).includes(FAKE_ROOT), false);
});

test('throws PASEO_CLI_BAD_JSON when exit code is 0 but stdout is invalid JSON', async () => {
  const marker = 'MARKER_BAD_JSON_707';
  const cli = createPluginCli({
    paseoInstallRoot: FAKE_ROOT,
    home: FAKE_HOME,
    run: async () => ({
      code: 0,
      stdout: `{broken ${marker}`,
      stderr: `stderr-${marker}`,
      timedOut: false,
    }),
  });
  let caught = null;
  try {
    await cli.list();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught);
  assert.equal(caught.code, 'PASEO_CLI_BAD_JSON');
  const serialized = serializeError(caught);
  assert.equal(serialized.includes(marker), false);
});

test('ignores install trust warning on stderr when exit code is 0', async () => {
  const expected = { id: PLUGIN_ID, enabled: true, status: 'running' };
  const cli = createPluginCli({
    paseoInstallRoot: FAKE_ROOT,
    home: FAKE_HOME,
    run: async () => ({
      code: 0,
      stdout: JSON.stringify(expected),
      stderr:
        'Trusting plugin code: server code and preparation commands run unsandboxed on the daemon host; client code runs inside Paseo.\n',
      timedOut: false,
    }),
  });
  const result = await cli.install({
    remote: 'https://example.com/org/repo.git',
    ref: VALID_REF,
    pluginPath: 'stage/terminal-chat/provider',
  });
  assert.deepEqual(result, expected);
});

test('pluginRevision handles directory plugin entry', () => {
  const listResult = [
    {
      id: 'other-plugin',
      path: 'D:\\fake\\other',
      enabled: true,
      status: 'running',
      installation: { identity: { kind: 'directory', path: 'D:\\fake\\other' } },
    },
    {
      id: PLUGIN_ID,
      path: 'D:\\fake\\terminal-chat\\provider',
      enabled: true,
      status: 'running',
      name: 'Terminal Claude Provider',
      installation: {
        identity: { kind: 'directory', path: 'D:\\fake\\terminal-chat\\provider' },
      },
    },
  ];
  assert.deepEqual(pluginRevision(listResult), {
    found: true,
    enabled: true,
    status: 'running',
    kind: 'directory',
    currentRevision: null,
  });
});

test('pluginRevision handles git plugin entry', () => {
  const listResult = [
    {
      id: PLUGIN_ID,
      path: 'D:\\fake-home\\plugins\\terminal-claude-provider\\uuid\\checkout\\stage\\terminal-chat\\provider',
      enabled: true,
      status: 'running',
      source: 'git',
      remote: 'file:///D:/repos/plugin-repo',
      commit: VALID_REF,
      installation: {
        identity: {
          kind: 'git',
          remote: 'file:///D:/repos/plugin-repo',
          pluginPath: 'stage/terminal-chat/provider',
        },
        currentRevision: VALID_REF,
      },
    },
  ];
  assert.deepEqual(pluginRevision(listResult), {
    found: true,
    enabled: true,
    status: 'running',
    kind: 'git',
    currentRevision: VALID_REF,
  });
});

test('pluginRevision returns not-found shape when plugin is absent', () => {
  const absent = {
    found: false,
    enabled: null,
    status: null,
    kind: null,
    currentRevision: null,
  };
  assert.deepEqual(pluginRevision([]), absent);
  assert.deepEqual(
    pluginRevision([
      {
        id: 'unrelated-plugin',
        path: 'D:\\fake\\unrelated',
        enabled: false,
        status: 'disabled',
        installation: { identity: { kind: 'directory', path: 'D:\\fake\\unrelated' } },
      },
    ]),
    absent,
  );
});

test('default runner spawns fake Paseo.exe and returns parsed JSON with exact argv and env', async t => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paseo-cl-fake-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const fakeExe = path.join(tmpRoot, 'Paseo.exe');
  const fakeRunner = path.join(
    tmpRoot,
    'resources',
    'app.asar.unpacked',
    'dist',
    'daemon',
    'node-entrypoint-runner.js',
  );
  fs.mkdirSync(path.dirname(fakeRunner), { recursive: true });
  fs.copyFileSync(process.execPath, fakeExe);
  fs.writeFileSync(
    fakeRunner,
    `process.stdout.write(JSON.stringify({
      argv: process.argv.slice(2),
      env: {
        ELECTRON_RUN_AS_NODE: process.env.ELECTRON_RUN_AS_NODE ?? null,
        PASEO_NODE_ENV: process.env.PASEO_NODE_ENV ?? null,
        PASEO_CLI: process.env.PASEO_CLI ?? null,
        paseoKeys: Object.keys(process.env).filter(k => /^paseo_/i.test(k)).sort(),
      },
    }));\n`,
    'utf8',
  );

  await withEnv({ PASEO_HOME: 'D:\\must-be-stripped', PASEO_HOST: 'http://127.0.0.1:1' }, async () => {
    const cli = createPluginCli({ paseoInstallRoot: tmpRoot, home: FAKE_HOME });
    const result = await cli.daemonStatus();
    assert.deepEqual(result.argv, [
      'node-script',
      path.join(tmpRoot, 'resources', 'app.asar', 'node_modules', '@getpaseo', 'cli', 'dist', 'index.js'),
      'daemon',
      'status',
      '--json',
      '--home',
      FAKE_HOME,
    ]);
    assert.equal(result.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(result.env.PASEO_NODE_ENV, 'production');
    assert.equal(result.env.PASEO_CLI, path.join(tmpRoot, 'resources', 'bin', 'paseo.cmd'));
    assert.deepEqual(result.env.paseoKeys, ['PASEO_CLI', 'PASEO_NODE_ENV']);
  });
});

test('default runner kills sleeping child process on timeout', async t => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paseo-cl-sleep-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const fakeExe = path.join(tmpRoot, 'Paseo.exe');
  const fakeRunner = path.join(
    tmpRoot,
    'resources',
    'app.asar.unpacked',
    'dist',
    'daemon',
    'node-entrypoint-runner.js',
  );
  const pidFile = path.join(tmpRoot, 'child.pid');
  fs.mkdirSync(path.dirname(fakeRunner), { recursive: true });
  fs.copyFileSync(process.execPath, fakeExe);
  fs.writeFileSync(
    fakeRunner,
    `const fs = require('node:fs');
fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
setInterval(() => {}, 1000);\n`,
    'utf8',
  );

  const cli = createPluginCli({
    paseoInstallRoot: tmpRoot,
    home: FAKE_HOME,
    run: (file, args, opts) => defaultRun(file, args, { ...opts, timeoutMs: 800 }),
  });

  await assert.rejects(() => cli.daemonStatus(), { code: 'PASEO_CLI_TIMEOUT' });

  assert.equal(fs.existsSync(pidFile), true);
  const childPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isSafeInteger(childPid) && childPid > 0);
  let alive = true;
  try {
    process.kill(childPid, 0);
  } catch (err) {
    if (err.code === 'ESRCH') alive = false;
  }
  assert.equal(alive, false);
});
