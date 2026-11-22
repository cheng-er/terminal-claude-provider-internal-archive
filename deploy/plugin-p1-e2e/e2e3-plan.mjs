const actions = [
  ['quiesce-disable-plugin', 'apply-exit'],
  ['quiesce-stop-daemon', 'apply-exit'],
  ['quiesce-writers', 'apply-entry'],
  ['undo-commit-activation', 'apply-entry', 'P-R2', 'running'],
  ['undo-stop-management-daemon', 'apply-exit'],
  ['undo-publish-projections', 'verify-entry'],
  ['undo-import-settings', 'apply-entry', 'P-R1', 'stopped'],
  ['keep-verify-revision'],
  ['undo-install-git-plugin', 'apply-exit'],
  ['reinstall-directory-plugin', 'apply-exit'],
  ['undo-start-management-daemon', 'verify-entry'],
  ['undo-clear-provider-override', 'apply-exit'],
  ['project-sessions', 'verify-entry'],
  ['keep-maintenance-snapshot'],
  ['undo-verify-writers-exited', 'apply-entry'],
  ['undo-stop-daemon', 'apply-exit'],
  ['undo-disable-old-plugin', 'verify-entry'],
  ['keep-settings-export'],
  ['stop-daemon-after-rollback', 'apply-exit'],
  ['clear-maintenance', 'apply-exit'],
];

export const full = actions.map(([name]) => name);
export const partial = full.slice(8);
export const early = ['start-daemon-for-rollback', 'undo-disable-old-plugin', 'keep-settings-export'];
export const beforeUpdate = [
  'undo-start-management-daemon', 'keep-maintenance-snapshot', 'undo-verify-writers-exited',
  'undo-stop-daemon', 'undo-disable-old-plugin', 'keep-settings-export', 'stop-daemon-after-rollback', 'clear-maintenance',
];
export const cuts = actions.filter(([, at]) => at).map(([name, at], i) => ({
  id: 'R1-' + String(i + 1).padStart(2, '0'), cut: {kind: 'action', name, at, occurrence: 1},
}));
export const pauses = actions.filter(([, , id]) => id).map(([name, at, id, daemon]) => ({
  id, daemon, cut: {kind: 'action', name, at, occurrence: 1},
  code: daemon === 'running' ? 'MIGRATION_DAEMON_RUNNING' : 'MIGRATION_DAEMON_NOT_RUNNING',
}));
export const worldA = ['A0', 'A1', 'M1', 'M2', 'R7', 'R0a', 'R0b', 'R0c', 'R0d', 'R0e', 'R2', 'R6-start', 'R3b', 'ART', 'R6'];
export const worldB = ['B0', 'R3a', 'B1', ...cuts.flatMap(row => [
  ...pauses.filter(pause => pause.cut.name === row.cut.name).map(pause => pause.id), row.id,
]), 'R1e', 'B2', 'R4', 'R5a', 'R5b'];
