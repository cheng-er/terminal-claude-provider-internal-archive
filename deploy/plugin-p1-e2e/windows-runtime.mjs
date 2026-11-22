import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

export const windows = path.resolve(process.env.SystemRoot);
export const system32 = path.join(windows, 'System32');
export const powershell = path.join(system32, 'WindowsPowerShell/v1.0/powershell.exe');
export const cmd = path.join(system32, 'cmd.exe');
export const paseoRoot = 'C:\\Program Files\\Paseo';
export const git = 'C:\\Program Files\\Git\\cmd\\git.exe';
export const node = 'C:\\Program Files\\nodejs\\node.exe';
export const allowedExecutables = [paseoRoot, path.dirname(path.dirname(git)), path.dirname(node), system32];

export function windowsEnv(root) {
  for (const exe of [git, node, powershell, cmd]) {
    assert(fs.statSync(exe).isFile(), exe);
    assert.equal(fs.realpathSync.native(exe).toLowerCase(), exe.toLowerCase());
  }
  const env = {
    SystemRoot: windows, windir: windows, ComSpec: cmd, SystemDrive: path.parse(windows).root.slice(0, 2),
    PATH: [system32, windows, path.dirname(powershell), path.dirname(git), path.dirname(node)].join(path.delimiter),
  };
  for (const key of ['PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const profile = path.join(root, 'profile');
  const local = path.join(profile, 'Local');
  const roaming = path.join(profile, 'Roaming');
  const temp = path.join(profile, 'Temp');
  for (const dir of [profile, local, roaming, temp]) {
    const info = fs.lstatSync(dir, {throwIfNoEntry: false});
    if (info) assert(info.isDirectory() && !info.isSymbolicLink(), dir);
    else fs.mkdirSync(dir);
    assert.equal(fs.realpathSync.native(dir).toLowerCase(), dir.toLowerCase());
  }
  return Object.assign(env, {USERPROFILE: profile, HOME: profile, APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp});
}
