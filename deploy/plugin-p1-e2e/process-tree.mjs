import path from 'node:path';

const systemNames = new Set(['system', 'smss.exe', 'csrss.exe', 'wininit.exe', 'services.exe',
  'lsass.exe', 'winlogon.exe', 'svchost.exe']);

export function processName(row) {
  return path.win32.basename(row?.executable ?? row?.exe ?? row?.snapshotName ?? row?.name ?? '').toLowerCase();
}

export function systemProcess(row) {
  return systemNames.has(row?.snapshotName?.toLowerCase() ?? row?.name?.toLowerCase()) || systemNames.has(processName(row));
}

export function sameProcess(a, b) {
  return Boolean(a?.createdAt && Number.isFinite(Date.parse(a.createdAt)) && a.createdAt === b?.createdAt && a.pid === b?.pid);
}

function fraction(value) {
  return (value.match(/\.(\d+)Z$/i)?.[1] ?? '').padEnd(7, '0');
}

export function compareCreationTimes(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return NaN;
  const difference = Date.parse(left) - Date.parse(right);
  if (difference !== 0) return difference;
  const leftFraction = fraction(left);
  const rightFraction = fraction(right);
  if (leftFraction === rightFraction) return 0;
  return leftFraction < rightFraction ? -1 : 1;
}

export function isChildProcess(child, parent) {
  if (!parent || child?.parent !== parent.pid || child.pid === parent.pid) return false;
  if (!(compareCreationTimes(parent.createdAt, child.createdAt) <= 0)) return false;
  const exitedAt = typeof parent.exitedAt === 'number' ? parent.exitedAt : Date.parse(parent.exitedAt);
  return !Number.isFinite(exitedAt) || (typeof parent.exitedAt === 'string'
    ? compareCreationTimes(child.createdAt, parent.exitedAt) <= 0
    : Date.parse(child.createdAt) <= exitedAt);
}

export function processParents(start, owners) {
  const rows = [start];
  const seen = new Set([start.pid]);
  let child = start;
  for (;;) {
    const parent = owners.get(child.parent);
    if (!isChildProcess(child, parent) || seen.has(parent.pid)) return rows;
    rows.push(parent);
    seen.add(parent.pid);
    child = parent;
  }
}

export function isolationTree(processes, roots, preexisting = [], {rollback = false} = {}) {
  const existing = new Map(preexisting.map(row => [row.pid, row]));
  const eligibleProcess = row => {
    const baseline = existing.get(row.pid);
    const name = processName(row);
    const wasPresent = sameProcess(row, baseline) && (rollback || (name && name === processName(baseline)));
    return !systemProcess(row) && !wasPresent;
  };
  const tree = new Map(roots.filter(row => sameProcess(row, row) && eligibleProcess(row)).map(row => [row.pid, row]));
  const eligible = processes.filter(eligibleProcess);
  for (const parent of tree.values()) {
    for (const child of eligible) {
      if (!tree.has(child.pid) && isChildProcess(child, parent)) tree.set(child.pid, child);
    }
  }
  return [...tree.values()];
}

export function registeredRoots(state) {
  if (!state) return [];
  return [state.node, state, {pid: state.launcherPid, createdAt: state.launcherCreatedAt, exitedAt: state.launcherExitedAt},
    ...(state.runners ?? []), ...(state.drivers ?? []), ...(state.cli ?? []), ...(state.adopted ?? [])].filter(row =>
    row?.pid > 0 && sameProcess(row, row));
}
