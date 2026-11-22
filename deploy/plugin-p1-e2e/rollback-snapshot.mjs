import {compareSnapshots} from './snapshot.mjs';

const pointer = name => name.replaceAll('~', '~0').replaceAll('/', '~1');

export function compareRollback(before, after, {daemon}) {
  const allow = [];
  const addedState = [];
  for (const field of ['state', 'stateBytes']) {
    for (const name of Object.keys(after[field] ?? {})) {
      if (Object.hasOwn(before[field] ?? {}, name)) continue;
      allow.push('/' + field + '/' + pointer(name));
      if (field === 'state' && !name.endsWith('/')) addedState.push(name);
    }
  }
  if (before.daemon === 'running' && daemon === 'stopped' && after.daemon === 'stopped') {
    allow.push('/daemon');
    if (after.plugin === null) allow.push('/plugin');
  }
  const comparison = compareSnapshots(before, after, {allow});
  const found = after.config?.plugins?.['terminal-claude-provider'];
  const checks = {
    daemon: after.daemon === daemon,
    plugin: daemon === 'stopped' ? after.plugin === null :
      after.plugin?.identity?.kind === 'directory' && after.plugin.enabled === true && after.plugin.status === 'running',
    directoryConfig: before.config?.plugins === undefined ||
      (found?.enabled === true && found.path === before.plugin?.path),
    cleared: ['maintenance', 'permit', 'projections', 'gitInstall'].every(key => after[key] === null) && !after.gitInstallPresent,
  };
  return {...comparison, equal: comparison.equal && Object.values(checks).every(Boolean), checks, addedState: addedState.sort()};
}

export function mutationCounts(runs) {
  const counts = {};
  for (const run of runs) {
    for (const row of run.audit ?? []) {
      if (row.mutating) counts[row.step ?? '<unattributed>'] = (counts[row.step ?? '<unattributed>'] ?? 0) + 1;
    }
  }
  return counts;
}
