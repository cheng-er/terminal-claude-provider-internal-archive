import path from 'node:path';
import {fail} from './platform.mjs';

export const ROLLBACK_JOURNAL_KIND = 'terminal-chat-migration-rollback';
export const ROLLBACK_PREVIEW_PHASE = 'migration-rollback-preview';

export const FORWARD_STEPS = Object.freeze({
  'migrate-plugin': Object.freeze([
    'export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited',
    'snapshot-and-mark-maintenance', 'clear-provider-override', 'start-management-daemon',
    'remove-directory-plugin', 'install-git-plugin', 'verify-revision', 'import-settings',
    'publish-projections', 'stop-management-daemon', 'commit-activation'
  ]),
  'update-plugin': Object.freeze([
    'export-settings', 'disable-old-plugin', 'stop-daemon', 'verify-writers-exited',
    'snapshot-and-mark-maintenance', 'start-management-daemon', 'update-git-plugin',
    'verify-revision', 'import-settings', 'publish-projections', 'stop-management-daemon',
    'commit-activation'
  ])
});

function action(owner, step, needs, sets, keptCode = null) {
  return Object.freeze({owner, step, needs, sets, keptCode});
}

export const ROLLBACK_ACTIONS = Object.freeze({
  'start-daemon-for-rollback': action('engine', null, null, 'running'),
  'quiesce-disable-plugin': action('engine', 'disable-old-plugin', 'running', null),
  'quiesce-stop-daemon': action('engine', 'stop-daemon', 'running', 'stopped'),
  'quiesce-writers': action('engine', 'verify-writers-exited', 'stopped', null),
  'undo-commit-activation': action('config', 'commit-activation', 'stopped', null),
  'undo-stop-management-daemon': action('engine', 'stop-management-daemon', null, 'running'),
  'undo-publish-projections': action('engine', 'publish-projections', null, null),
  'undo-import-settings': action('engine', 'import-settings', 'running', null),
  'keep-verify-revision': action('engine', 'verify-revision', null, null, 'REVISION_CHECK_ONLY'),
  'undo-install-git-plugin': action('plugin', 'install-git-plugin', 'running', null),
  'reinstall-directory-plugin': action('plugin', 'remove-directory-plugin', 'running', null),
  'undo-start-management-daemon': action('engine', 'start-management-daemon', null, 'stopped'),
  'undo-clear-provider-override': action('config', 'clear-provider-override', 'stopped', null),
  'project-sessions': action('plugin', null, 'stopped', null),
  'keep-maintenance-snapshot': action('engine', 'snapshot-and-mark-maintenance', null, null, 'MAINTENANCE_SNAPSHOT_KEPT'),
  'undo-verify-writers-exited': action('engine', 'verify-writers-exited', 'stopped', null),
  'undo-stop-daemon': action('engine', 'stop-daemon', null, 'running'),
  'undo-disable-old-plugin': action('plugin', 'disable-old-plugin', 'running', null),
  'keep-settings-export': action('engine', 'export-settings', null, null, 'SETTINGS_EXPORT_KEPT'),
  'stop-daemon-after-rollback': action('engine', null, null, 'stopped'),
  'clear-maintenance': action('config', 'snapshot-and-mark-maintenance', null, null)
});

export const UNDO_BY_STEP = Object.freeze({
  'export-settings': 'keep-settings-export',
  'disable-old-plugin': 'undo-disable-old-plugin',
  'stop-daemon': 'undo-stop-daemon',
  'verify-writers-exited': 'undo-verify-writers-exited',
  'snapshot-and-mark-maintenance': 'keep-maintenance-snapshot',
  'clear-provider-override': 'undo-clear-provider-override',
  'start-management-daemon': 'undo-start-management-daemon',
  'remove-directory-plugin': 'reinstall-directory-plugin',
  'install-git-plugin': 'undo-install-git-plugin',
  'verify-revision': 'keep-verify-revision',
  'import-settings': 'undo-import-settings',
  'publish-projections': 'undo-publish-projections',
  'stop-management-daemon': 'undo-stop-management-daemon',
  'commit-activation': 'undo-commit-activation'
});

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function rollbackJournalFile(spec) {
  return path.join(spec.evidence, 'migration-rollback.json');
}

export function rollbackPreviewFile(spec) {
  return path.join(spec.evidence, 'migration-rollback-preview.json');
}

export function forwardTransactionFile(spec) {
  return path.join(spec.evidence, 'migration-transaction.json');
}

export function migrationAgentsRoot(spec) {
  return path.join(spec.home, 'agents');
}

export function rollbackActionMeta(id) {
  if (typeof id !== 'string' || !Object.hasOwn(ROLLBACK_ACTIONS, id)) fail('ROLLBACK_ACTION_UNKNOWN');
  return ROLLBACK_ACTIONS[id];
}

export function rollbackDaemonPause(needs) {
  const pause = needs === 'stopped' ? 'MIGRATION_DAEMON_RUNNING' : 'MIGRATION_DAEMON_NOT_RUNNING';
  return Object.assign(new Error('MIGRATION_DAEMON_STATE'), {pause});
}

export function touchedSteps(tx) {
  const names = isObject(tx) && Object.hasOwn(FORWARD_STEPS, tx.operation) ? FORWARD_STEPS[tx.operation] : null;
  if (!names || !Array.isArray(tx.steps) || tx.steps.length !== names.length) fail('MIGRATION_JOURNAL_INCOMPLETE');
  const touched = [];
  for (const [index, row] of tx.steps.entries()) {
    if (!isObject(row) || row.name !== names[index]) fail('MIGRATION_JOURNAL_INCOMPLETE');
    if (row.plan === null) {
      if (row.state !== 'pending') fail('MIGRATION_JOURNAL_INCOMPLETE');
      continue;
    }
    if (touched.length !== index || row.state === 'pending' || !isObject(row.plan)) fail('MIGRATION_JOURNAL_INCOMPLETE');
    touched.push(row.name);
  }
  return touched;
}

export function forwardRow(tx, name) {
  const row = isObject(tx) && Array.isArray(tx.steps)
    ? tx.steps.find(item => isObject(item) && item.name === name)
    : undefined;
  if (!row || !isObject(row.plan)) fail('MIGRATION_JOURNAL_INCOMPLETE');
  return row;
}

export function rollbackActionIds(tx, localDaemon) {
  const touched = touchedSteps(tx);
  if (touched.includes('update-git-plugin')) fail('ROLLBACK_UPDATE_SWITCHED_UNSUPPORTED');
  const chain = [];
  for (const name of [...touched].reverse()) {
    chain.push(UNDO_BY_STEP[name]);
    if (name === 'clear-provider-override' && touched.includes('install-git-plugin')) chain.push('project-sessions');
  }
  if (touched.includes('stop-daemon')) chain.push('stop-daemon-after-rollback');
  if (touched.includes('snapshot-and-mark-maintenance')) chain.push('clear-maintenance');
  const entry = chain.map(id => ROLLBACK_ACTIONS[id]).find(item => item.needs !== null || item.sets !== null);
  if (entry?.needs === 'stopped' && localDaemon === 'running') {
    chain.unshift('quiesce-disable-plugin', 'quiesce-stop-daemon', 'quiesce-writers');
  } else if (entry?.needs === 'running' && localDaemon !== 'running') {
    chain.unshift('start-daemon-for-rollback');
  }
  return chain;
}
