import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import timers from 'node:timers/promises';
import {syncBuiltinESMExports} from 'node:module';
import {mock} from 'node:test';
import {requestDirectExit as verify} from '../../../stage/terminal-chat/direct-mcp.mjs';
export * from '../../../stage/terminal-chat/direct-mcp.mjs';

export async function withManagedProcessProbe(identity, operation) {
  const original = childProcess.execFile;
  const probe = mock.method(childProcess, 'execFile', function(file, args, options, callback) {
    const pid = args?.at(-1)?.match(/Get-Process -Id (\d+)\b/)?.[1];
    if (path.win32.basename(file).toLowerCase() !== 'powershell.exe' || pid !== String(identity.pid)) {
      return original.apply(this, arguments);
    }
    queueMicrotask(() => callback(null, JSON.stringify(identity)));
  });
  syncBuiltinESMExports();
  try {
    return await operation();
  } finally {
    probe.mock.restore();
    syncBuiltinESMExports();
  }
}

export async function requestDirectExit(directory, binding, options) {
  const identity = JSON.parse(process.env.CLOSE_FIXTURE_IDENTITY);
  fs.appendFileSync(process.env.CLOSE_FIXTURE_TRACE, JSON.stringify({check:binding.runId}) + '\n');
  let now = Date.now();
  const clock = mock.method(Date, 'now', () => now);
  const wait = mock.method(timers, 'setTimeout', async ms => {now += ms;});
  try {
    return await withManagedProcessProbe(identity, () => verify(directory, binding, options));
  } finally {
    clock.mock.restore();
    wait.mock.restore();
    syncBuiltinESMExports();
  }
}
