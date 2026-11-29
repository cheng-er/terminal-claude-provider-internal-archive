import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {versionsRpc, versionsSchema} from '../shared/versions-contract.ts';
import {readCleanupHistory} from './cleanup-history.mjs';
import {registerReadModel} from './diagnostic-outlet.ts';
import {usesManagedShims} from './plugin-shims.mjs';
import {matchesActivationRegistry, readCurrentCommit} from './plugin-version-record.mjs';

const RECORD_LIMIT = 1024 * 1024;
const LIST_LIMIT = 20;
const commitPattern = /^[a-f0-9]{40}$/;

function readRecordBytes(file) {
  const resolved = path.resolve(file);
  if (fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) throw new TypeError();
  const before = fs.lstatSync(resolved);
  if (before.isSymbolicLink() || !before.isFile() || before.nlink !== 1 || before.size > RECORD_LIMIT) throw new TypeError();
  const fd = fs.openSync(resolved, 'r');
  try {
    const opened = fs.fstatSync(fd);
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1) throw new TypeError();
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function activation(trusted, stateRoot) {
  try {
    const record = JSON.parse(readRecordBytes(path.join(stateRoot, 'terminal-chat-activation.json')).toString('utf8'));
    if (matchesActivationRegistry(trusted, record)) return record;
  } catch {}
  return null;
}

function matchesMaintenance(permit, stateRoot) {
  try {
    const bytes = readRecordBytes(path.join(stateRoot, 'terminal-chat-maintenance.json'));
    return createHash('sha256').update(bytes).digest('hex') === permit.markerSha256;
  } catch {
    return false;
  }
}

const commitOrNull = value => typeof value === 'string' && commitPattern.test(value) ? value : null;

function readHotUpdateRows(stateRoot) {
  let rows;
  try {
    rows = JSON.parse(readRecordBytes(path.join(stateRoot, 'hot-update-history.json')).toString('utf8'));
  } catch (error) {
    return error?.code === 'ENOENT' ? [] : null;
  }
  return Array.isArray(rows) ? rows : null;
}

const hasRollbackTarget = rows => rows.some(row => row && typeof row === 'object' && row.action === 'update' &&
  commitOrNull(row.fromCommit) !== null);

function displayHistory(rows) {
  const entries = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !['update', 'rollback'].includes(row.action)) continue;
    const at = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
    if (!Number.isSafeInteger(at) || at < 0 || at > 8640000000000000) continue;
    entries.push({at, action: row.action, fromCommit: commitOrNull(row.fromCommit), toCommit: commitOrNull(row.toCommit)});
  }
  return entries.sort((left, right) => right.at - left.at).slice(0, LIST_LIMIT);
}

export function readHotUpdateHistory(stateRoot) {
  const rows = readHotUpdateRows(stateRoot);
  return rows === null ? null : displayHistory(rows);
}

function readBackups(stateRoot, registry) {
  try {
    return readCleanupHistory(stateRoot, {limit: LIST_LIMIT, registry})
      .filter(entry => typeof entry.backupPath === 'string' && path.isAbsolute(entry.backupPath) && entry.backupPath.length <= 4096)
      .map(entry => ({id: entry.id, kind: 'cleanup', createdAt: entry.completedAt, itemCount: entry.cleanedCount,
        status: entry.status === 'partial' ? 'partial' : 'done', path: entry.backupPath}));
  } catch {
    return null;
  }
}

function hotUpgradeReady(trusted, stateRoot) {
  try {
    if (usesManagedShims(trusted.pluginRoot)) return true;
  } catch {}
  try {
    const pointer = JSON.parse(readRecordBytes(path.join(stateRoot, 'current-plugin.json')).toString('utf8'));
    return pointer?.v === 1 && typeof pointer.pluginRoot === 'string' && path.isAbsolute(pointer.pluginRoot) &&
      commitPattern.test(pointer.commit ?? '');
  } catch {
    return false;
  }
}

const reading = (value, reason) => value === null ? {value, reason} : {value, reason: null};

export function collectVersions(trusted) {
  const stateRoot = trusted?.protectedRoots?.[2];
  const permit = stateRoot ? activation(trusted, stateRoot) : null;
  const commit = readCurrentCommit(trusted, file => JSON.parse(readRecordBytes(file).toString('utf8'))) ??
    (typeof permit?.commit === 'string' && commitPattern.test(permit.commit) ? permit.commit : null);
  const installedAt = Number.isSafeInteger(permit?.committedAt) && permit.committedAt >= 0 &&
    permit.committedAt <= 8640000000000000 ? permit.committedAt : null;
  const change = permit?.operation === 'migrate-plugin' ? 'installed' : permit?.operation === 'update-plugin' ? 'updated' : null;
  const latestChange = commit !== null && installedAt !== null ? change : null;
  const rows = stateRoot ? readHotUpdateRows(stateRoot) : null;
  const history = rows === null ? null : displayHistory(rows);
  const ready = stateRoot ? hotUpgradeReady(trusted, stateRoot) : false;
  const canHotRollback = ready && rows !== null && hasRollbackTarget(rows);
  const rollback = canHotRollback ? 'available' : latestChange && matchesMaintenance(permit, stateRoot)
    ? latestChange === 'updated' ? 'switched' : 'available'
    : null;
  return {
    commit: reading(commit, 'COMMIT_UNAVAILABLE'),
    installedAt: reading(installedAt, 'INSTALL_TIME_UNAVAILABLE'),
    rollback: reading(rollback, 'ROLLBACK_UNDETERMINED'),
    latestChange: reading(latestChange, 'CHANGE_RECORD_UNAVAILABLE'),
    backups: reading(stateRoot ? readBackups(stateRoot, trusted.registry) : null, 'BACKUP_RECORDS_UNAVAILABLE'),
    history: reading(history, 'HISTORY_UNAVAILABLE'),
    hotUpgradeReady: ready,
  };
}

export function registerVersionsReadModel(host, resolveRuntime) {
  registerReadModel(host, versionsRpc, versionsSchema, () => collectVersions(resolveRuntime()));
}
