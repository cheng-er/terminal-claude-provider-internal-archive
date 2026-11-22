import { spawn } from 'node:child_process';
import path from 'node:path';

export const PLUGIN_ID = 'terminal-claude-provider';
export const DEFAULT_PASEO_INSTALL_ROOT = 'C:\\Program Files\\Paseo';

export const TIMEOUTS = Object.freeze({
  default: 60000,
  list: 60000,
  disable: 60000,
  enable: 60000,
  remove: 60000,
  install: 330000,
  update: 330000,
  configGet: 60000,
  configSetJson: 60000,
  daemonStatus: 60000,
  daemonStop: 90000,
  daemonStart: 660000,
});

const ALLOWED_CONFIG_GET_PATHS = new Set(['agents.providers', 'pluginsEnabled']);
const ALLOWED_CONFIG_SET_PATHS = new Set(['pluginsEnabled']);
const FORBIDDEN_FLAGS = ['--force', '--keep-terminals', '--yes'];
const ALLOWED_ERROR_DETAILS = new Set([
  'DAEMON_NOT_RUNNING',
  'DAEMON_UNREACHABLE',
  'STOP_NOT_CONFIRMED',
  'CONFIG_SAVED_RELOAD_FAILED',
  'TARGET_AMBIGUOUS',
  'DAEMON_START_FAILED',
  'DAEMON_NOT_READY',
]);

function cliError(code, detail) {
  const err = new Error(code);
  err.code = code;
  if (detail !== undefined) err.detail = detail;
  return err;
}

function assertAbsolutePath(value) {
  if (typeof value !== 'string' || !value || value !== value.trim() || /[\0\r\n]/.test(value)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  if (!path.isAbsolute(value)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return value;
}

function assertRef(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return value;
}

function assertRemote(value) {
  if (typeof value !== 'string' || !value || /[\s\0-\x1f]/.test(value)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  const isHttps = value.startsWith('https://');
  const isFile = value.startsWith('file:///');
  if (!isHttps && !isFile) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  if (isHttps && (parsed.protocol !== 'https:' || !parsed.hostname)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  if (isFile && (parsed.protocol !== 'file:' || !parsed.pathname.replace(/^\/+/, ''))) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return value;
}

function assertPluginPath(value) {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    /[\0\r\n\\:]/.test(value) ||
    value.startsWith('/') ||
    value.includes('..')
  ) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  if (value !== '.' && value.split('/').some(seg => !seg || seg === '.')) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return value;
}

function assertConfigGetPath(value) {
  if (typeof value !== 'string' || !ALLOWED_CONFIG_GET_PATHS.has(value)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return value;
}

function assertConfigSetPath(value) {
  if (typeof value !== 'string' || !ALLOWED_CONFIG_SET_PATHS.has(value)) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return value;
}

function serializeConfigValue(value) {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  if (typeof serialized !== 'string') {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  if (serialized.includes('[redacted]')) {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  return serialized;
}

function assertNoForbiddenFlags(args) {
  for (const arg of args) {
    if (FORBIDDEN_FLAGS.some(flag => arg === flag || arg.startsWith(flag + '='))) {
      throw cliError('PASEO_CLI_INVALID_INPUT');
    }
  }
}

function buildEnv(root, baseEnv = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (/^paseo_/i.test(key)) continue;
    if (/^electron_run_as_node$/i.test(key)) continue;
    if (value !== undefined) env[key] = value;
  }
  env.ELECTRON_RUN_AS_NODE = '1';
  env.PASEO_NODE_ENV = 'production';
  env.PASEO_CLI = path.join(root, 'resources', 'bin', 'paseo.cmd');
  return env;
}

function parseErrorDetail(stderr) {
  if (typeof stderr !== 'string' || !stderr.trim()) return 'UNKNOWN';
  const text = stderr.trim();
  const tryExtract = candidate => {
    try {
      const parsed = JSON.parse(candidate);
      const code = parsed?.error?.code;
      return typeof code === 'string' && ALLOWED_ERROR_DETAILS.has(code) ? code : null;
    } catch {
      return null;
    }
  };
  const direct = tryExtract(text);
  if (direct) return direct;
  let index = text.indexOf('{');
  while (index !== -1) {
    const found = tryExtract(text.slice(index));
    if (found) return found;
    index = text.indexOf('{', index + 1);
  }
  return 'UNKNOWN';
}

export function defaultRun(file, args, { env, timeoutMs }) {
  return new Promise(resolve => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    const child = spawn(file, args, {
      env,
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const finish = code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill();
      } catch {}
      child.stdout?.destroy();
      child.stderr?.destroy();
    }, timeoutMs);
    timer.unref?.();
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', chunk => {
      stdout += chunk;
    });
    child.stderr?.on('data', chunk => {
      stderr += chunk;
    });
    child.on('error', () => finish(1));
    child.on('close', code => finish(code === null ? 1 : code));
  });
}

export function createPluginCli(options = {}) {
  if (!options || typeof options !== 'object') {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  const { paseoInstallRoot = DEFAULT_PASEO_INSTALL_ROOT, home, run = defaultRun } = options;
  const validatedRoot = assertAbsolutePath(paseoInstallRoot);
  const validatedHome = assertAbsolutePath(home);
  if (typeof run !== 'function') {
    throw cliError('PASEO_CLI_INVALID_INPUT');
  }
  const file = path.join(validatedRoot, 'Paseo.exe');
  const prefixArgs = [
    '--disable-warning=DEP0040',
    path.join(validatedRoot, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js'),
    'node-script',
    path.join(validatedRoot, 'resources', 'app.asar', 'node_modules', '@getpaseo', 'cli', 'dist', 'index.js'),
  ];

  async function invoke(subArgs, timeoutMs) {
    assertNoForbiddenFlags(subArgs);
    const args = [...prefixArgs, ...subArgs];
    const env = buildEnv(validatedRoot);
    const result = await run(file, args, { env, timeoutMs });
    if (result?.timedOut === true) {
      throw cliError('PASEO_CLI_TIMEOUT');
    }
    if (result?.code !== 0) {
      throw cliError('PASEO_CLI_FAILED', parseErrorDetail(result?.stderr));
    }
    if (typeof result.stdout !== 'string') {
      throw cliError('PASEO_CLI_BAD_JSON');
    }
    try {
      return JSON.parse(result.stdout);
    } catch {
      throw cliError('PASEO_CLI_BAD_JSON');
    }
  }

  return {
    async list() {
      return invoke(['plugin', 'ls', '--json', '--home', validatedHome], TIMEOUTS.list);
    },
    async disable() {
      return invoke(['plugin', 'disable', PLUGIN_ID, '--json', '--home', validatedHome], TIMEOUTS.disable);
    },
    async enable() {
      return invoke(['plugin', 'enable', PLUGIN_ID, '--json', '--home', validatedHome], TIMEOUTS.enable);
    },
    async remove() {
      return invoke(['plugin', 'remove', PLUGIN_ID, '--json', '--home', validatedHome], TIMEOUTS.remove);
    },
    async install(input) {
      if (!input || typeof input !== 'object') {
        throw cliError('PASEO_CLI_INVALID_INPUT');
      }
      const remote = assertRemote(input.remote);
      const ref = assertRef(input.ref);
      const pluginPath = assertPluginPath(input.pluginPath);
      return invoke(
        ['plugin', 'install', remote, '--id', PLUGIN_ID, '--ref', ref, '--path', pluginPath, '--json', '--home', validatedHome],
        TIMEOUTS.install,
      );
    },
    async installDirectory(dir) {
      const directory = assertAbsolutePath(dir);
      if (!/^[A-Za-z]:\\/.test(directory)) throw cliError('PASEO_CLI_INVALID_INPUT');
      return invoke(
        ['plugin', 'install', directory, '--id', PLUGIN_ID, '--json', '--home', validatedHome],
        TIMEOUTS.install,
      );
    },
    async update(input) {
      if (!input || typeof input !== 'object') {
        throw cliError('PASEO_CLI_INVALID_INPUT');
      }
      const ref = assertRef(input.ref);
      return invoke(
        ['plugin', 'update', PLUGIN_ID, '--ref', ref, '--json', '--home', validatedHome],
        TIMEOUTS.update,
      );
    },
    async configGet(configPath) {
      const validPath = assertConfigGetPath(configPath);
      return invoke(['daemon', 'config', 'get', validPath, '--json', '--home', validatedHome], TIMEOUTS.configGet);
    },
    async configSetJson(configPath, value) {
      const validPath = assertConfigSetPath(configPath);
      const serialized = serializeConfigValue(value);
      return invoke(
        ['daemon', 'config', 'set', validPath, serialized, '--json', '--home', validatedHome],
        TIMEOUTS.configSetJson,
      );
    },
    async daemonStatus() {
      return invoke(['daemon', 'status', '--json', '--home', validatedHome], TIMEOUTS.daemonStatus);
    },
    async daemonStop() {
      return invoke(['daemon', 'stop', '--timeout', '60', '--json', '--home', validatedHome], TIMEOUTS.daemonStop);
    },
    async daemonStart() {
      return invoke(['daemon', 'start', '--json', '--home', validatedHome], TIMEOUTS.daemonStart);
    },
  };
}

export function pluginRevision(listResult) {
  const entry = Array.isArray(listResult)
    ? listResult.find(item => item && typeof item === 'object' && item.id === PLUGIN_ID)
    : undefined;
  if (!entry) {
    return {
      found: false,
      enabled: null,
      status: null,
      kind: null,
      currentRevision: null,
    };
  }
  return {
    found: true,
    enabled: typeof entry.enabled === 'boolean' ? entry.enabled : null,
    status: typeof entry.status === 'string' ? entry.status : null,
    kind: typeof entry.installation?.identity?.kind === 'string' ? entry.installation.identity.kind : null,
    currentRevision:
      typeof entry.installation?.currentRevision === 'string' ? entry.installation.currentRevision : null,
  };
}
