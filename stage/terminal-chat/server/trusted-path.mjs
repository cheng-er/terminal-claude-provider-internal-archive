import {spawnSync} from 'node:child_process';
import path from 'node:path';

const checkAttributes = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$at = [Console]::In.ReadToEnd()
while ($at) {
  if ([IO.File]::GetAttributes($at) -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
  $at = [IO.Path]::GetDirectoryName($at)
}
`;

export function assertNoReparsePoint(file) {
  if (process.platform !== 'win32') return;
  const system = process.env.SystemRoot;
  if (!system || !path.isAbsolute(system)) throw Error('TRUSTED_ROOTS_OS_PATH');
  const powershell = path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const {status} = spawnSync(powershell, ['-NoLogo','-NonInteractive','-NoProfile','-Command',checkAttributes], {
    input:file, stdio:['pipe','ignore','ignore'], timeout:5000, windowsHide:true,
  });
  if (status !== 0) throw Error('TRUSTED_ROOTS_LINK');
}
