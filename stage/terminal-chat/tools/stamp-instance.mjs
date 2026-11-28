import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {assertNoReparsePoint} from '../server/trusted-path.mjs';

export const stampInstanceFile = 'tools/stamp-instance.mjs';

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
const root = path.resolve(import.meta.dirname, '..');
const staging = path.join(process.env.PASEO_HOME || path.join(os.homedir(), '.paseo'), 'plugins', '.staging');
const relative = path.relative(staging, root).split(path.sep);
if (relative.length !== 4 || !/^[\da-f-]{36}$/i.test(relative[0]) ||
    relative.slice(1).join('/') !== 'checkout/stage/terminal-chat') {
  throw Error('Instance stamping requires managed plugin staging');
}
assertNoReparsePoint(root);
const git = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: root, encoding: 'utf8', windowsHide: true});
const hash = git.stdout?.trim();
const commit = git.status === 0 && /^[a-f0-9]{40}$/.test(hash) ? hash : null;
const nonce = randomBytes(32).toString('hex');
const pluginFiles = ['sdk.mjs', 'vendor-version.mjs', 'vendor-sync.mjs', 'provisional-title.mjs'];
for (const file of pluginFiles) {
  fs.copyFileSync(path.join(root, 'tools/plugin-files', file), path.join(root, file));
}
fs.writeFileSync(path.join(root, 'server', 'trusted-roots-location.ts'), 'export const description: string | null = null;\n', {flag: 'wx'});
fs.writeFileSync(path.join(root, 'server', 'build-instance.ts'),
  `export const INSTANCE_NONCE: string | null = ${JSON.stringify(nonce)};\nexport const INSTANCE_COMMIT: string | null = ${JSON.stringify(commit)};\n`);
fs.writeFileSync(path.join(root, '.instance-nonce.json'), JSON.stringify({v: 1, nonce, commit}) + '\n', {flag: 'wx'});
}
