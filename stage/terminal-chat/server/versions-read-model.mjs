import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {versionsRpc, versionsSchema} from '../shared/versions-contract.ts';
import {registerReadModel} from './diagnostic-outlet.ts';

function readRecordBytes(file) {
  const resolved = path.resolve(file);
  if (fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) throw new TypeError();
  const before = fs.lstatSync(resolved);
  if (!before.isFile() || before.nlink !== 1) throw new TypeError();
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
    if (record.v === 1 && record.kind === 'terminal-chat-activation' &&
        path.isAbsolute(record.registry) && path.relative(record.registry, trusted.registry) === '' &&
        path.isAbsolute(record.installPath) && path.relative(record.installPath, trusted.pluginRoot) === '') return record;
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

const reading = (value, reason) => value === null ? {value, reason} : {value, reason: null};

export function collectVersions(trusted) {
  const stateRoot = trusted?.protectedRoots?.[2];
  const permit = stateRoot ? activation(trusted, stateRoot) : null;
  const commit = typeof permit?.commit === 'string' && /^[a-f0-9]{40}$/.test(permit.commit) ? permit.commit : null;
  const installedAt = Number.isSafeInteger(permit?.committedAt) && permit.committedAt >= 0 &&
    permit.committedAt <= 8640000000000000 ? permit.committedAt : null;
  const change = permit?.operation === 'migrate-plugin' ? 'installed' : permit?.operation === 'update-plugin' ? 'updated' : null;
  const latestChange = commit !== null && installedAt !== null ? change : null;
  const rollback = latestChange && matchesMaintenance(permit, stateRoot)
    ? latestChange === 'updated' ? 'switched' : 'available'
    : null;
  return {
    commit: reading(commit, 'COMMIT_UNAVAILABLE'),
    installedAt: reading(installedAt, 'INSTALL_TIME_UNAVAILABLE'),
    rollback: reading(rollback, 'ROLLBACK_UNDETERMINED'),
    latestChange: reading(latestChange, 'CHANGE_RECORD_UNAVAILABLE'),
    backups: reading(null, 'BACKUP_RECORDS_UNAVAILABLE'),
  };
}

export function registerVersionsReadModel(host, resolveRuntime) {
  registerReadModel(host, versionsRpc, versionsSchema, () => collectVersions(resolveRuntime()));
}
