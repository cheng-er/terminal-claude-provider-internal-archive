import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const windows = path.resolve(process.env.SystemRoot);
export const system32 = path.join(windows, 'System32');
export const powershell = path.join(system32, 'WindowsPowerShell/v1.0/powershell.exe');
export const cmd = path.join(system32, 'cmd.exe');
export const paseoRoot = 'C:\\Program Files\\Paseo';
export const git = 'C:\\Program Files\\Git\\cmd\\git.exe';
export const node = 'C:\\Program Files\\nodejs\\node.exe';
const gitRoot = path.dirname(path.dirname(git));
export const gitDirectories = [path.join(gitRoot, 'cmd'), path.join(gitRoot, 'mingw64/bin'), path.join(gitRoot, 'mingw64/libexec/git-core')];
export const gitHelpers = path.join(gitRoot, 'usr/bin');
export const openssl = path.join(gitHelpers, 'openssl.exe');
export const opensslSha256 = '063e62dcc027fc5dbb1343de631f02a9291f8b1df0b4e37012e49a03d525aad4';
export const allowedExecutables = [paseoRoot, ...gitDirectories, openssl, node, system32];

export function verifyPinnedOpenSsl({read = fs.readFileSync} = {}) {
  let sha256;
  try {
    const stat = fs.lstatSync(openssl);
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1);
    assert.equal(fs.realpathSync.native(openssl).toLowerCase(), openssl.toLowerCase());
    sha256 = createHash('sha256').update(read(openssl)).digest('hex');
    assert.equal(sha256, opensslSha256);
  } catch (cause) {
    throw Object.assign(new Error(`OpenSSL pin rejected: ${openssl} (sha256 ${sha256 ?? 'unavailable'})`, {cause}),
      {code: 'EGRESS_BLOCKED', executable: openssl, expected: opensslSha256, observed: sha256});
  }
  return {executable: openssl, sha256};
}

export const pathNode = root => path.join(root, 'profile/bin/node.exe');
export const psModuleCachePath = root => path.join(root, 'profile', 'harness', 'ps-cache', 'ModuleAnalysisCache');

export function evidenceDirectory(root, override) {
  const kind = /^e2e[123](?=-)/i.exec(path.basename(root))?.[0]?.toLowerCase();
  assert(kind, 'Expected an isolation root name');
  return override ?? path.resolve(import.meta.dirname, '../../../runs', kind);
}

export function windowsEnv(root) {
  for (const exe of [git, node, powershell, cmd]) {
    assert(fs.statSync(exe).isFile(), exe);
    assert.equal(fs.realpathSync.native(exe).toLowerCase(), exe.toLowerCase());
  }
  const env = {
    SystemRoot: windows, windir: windows, ComSpec: cmd, SystemDrive: path.parse(windows).root.slice(0, 2),
    PATH: [system32, windows, path.dirname(powershell), path.dirname(git), path.dirname(pathNode(root))].join(path.delimiter),
  };
  for (const key of ['PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const profile = path.join(root, 'profile');
  const local = path.join(profile, 'Local');
  const roaming = path.join(profile, 'Roaming');
  const temp = path.join(profile, 'Temp');
  const cache = psModuleCachePath(root);
  for (const dir of [profile, local, roaming, temp, path.dirname(pathNode(root)), path.join(profile, 'harness'), path.dirname(cache)]) {
    const info = fs.lstatSync(dir, {throwIfNoEntry: false});
    if (info) assert(info.isDirectory() && !info.isSymbolicLink(), dir);
    else fs.mkdirSync(dir);
    assert.equal(fs.realpathSync.native(dir).toLowerCase(), dir.toLowerCase());
  }
  const copied = pathNode(root);
  try { fs.copyFileSync(node, copied, fs.constants.COPYFILE_EXCL); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = fs.lstatSync(copied);
  assert(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size === fs.statSync(node).size, copied);
  return Object.assign(env, {USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp,
    PSModuleAnalysisCachePath: cache});
}
