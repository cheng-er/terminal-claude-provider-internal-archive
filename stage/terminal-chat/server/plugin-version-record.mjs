import fs from 'node:fs';
import path from 'node:path';

export function readCurrentCommit(trusted, readRecord) {
  const isCommit = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
  if (isCommit(trusted?.pluginCommit)) return trusted.pluginCommit;
  try {
    const row = readRecord(path.join(trusted.protectedRoots[2], 'current-plugin.json'));
    if (row.v === 1 && path.isAbsolute(row.pluginRoot) && path.relative(row.pluginRoot, trusted.pluginRoot) === '' &&
        isCommit(row.commit)) return row.commit;
  } catch {}
  return null;
}

export function matchesActivationRegistry(trusted, value) {
  if (value?.v !== 1 || value.kind !== 'terminal-chat-activation' ||
      typeof value.registry !== 'string' || !path.isAbsolute(value.registry) ||
      path.relative(value.registry, trusted.registry) !== '') return false;
  const stat = fs.lstatSync(trusted.registry);
  return stat.isDirectory() && !stat.isSymbolicLink() &&
    path.relative(fs.realpathSync.native(trusted.registry), trusted.registry) === '';
}
