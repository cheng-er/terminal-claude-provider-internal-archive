import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {resolveReviewedHost} from '../reviewed-paseo.mjs';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--install-root' || !path.isAbsolute(args[1])) {
  console.error('Usage: node deploy/host-compat/run.mjs --install-root "<absolute path>"');
  process.exit(64);
}
const installRoot = path.resolve(args[1]);
let version;
try {
  ({version} = resolveReviewedHost({paseoInstallRoot: installRoot, rehearsalRoot: path.dirname(installRoot)}));
} catch (error) {
  if (error.code !== 'REVIEWED_HOST_UNKNOWN') throw error;
  console.log(JSON.stringify({status: 'pending-review', code: 'NEW_HOST_PENDING_REVIEW'}));
  process.exit(0);
}

const cases = fs.readdirSync(import.meta.dirname)
  .filter(name => name.endsWith('.host-compat.mjs'))
  .sort()
  .map(name => path.join(import.meta.dirname, name));
if (!cases.length) throw new Error('NO_HOST_COMPAT_CASES');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'paseo-compat-'));
try {
  const host = path.join(root, 'host');
  fs.cpSync(installRoot, host, {recursive: true, errorOnExist: true, force: false});
  const copied = resolveReviewedHost({paseoInstallRoot: host, rehearsalRoot: root});
  if (copied.version !== version) throw new Error('REVIEWED_HOST_CHANGED');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(PASEO_|TERMINAL_CHAT_|CLAUDE_|NODE_TEST_|NODE_CHANNEL_|NODE_OPTIONS$|ELECTRON_RUN_AS_NODE$|T2_RUN_ROOT$|PLUGIN_P1_TEST_ROOT$|P3_HOST_COMPAT_ROOT$)/i.test(key)));
  for (const dir of ['home', 'appdata', 'localappdata', 'fixtures']) fs.mkdirSync(path.join(root, dir));
  Object.assign(env, {
    HOME: path.join(root, 'home'),
    USERPROFILE: path.join(root, 'home'),
    APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'),
    P3_HOST_COMPAT_ROOT: host,
    PLUGIN_P1_TEST_ROOT: path.join(root, 'fixtures')
  });
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', '--test-reporter=tap', ...cases],
    {cwd: path.resolve(import.meta.dirname, '../..'), env, stdio: 'inherit', windowsHide: true});
  if (result.error) throw result.error;
  const status = result.status === 0 ? 'passed' : 'failed';
  console.log(JSON.stringify({status, version}));
  process.exitCode = result.status ?? 1;
} finally {
  fs.rmSync(root, {recursive: true, force: true});
}
