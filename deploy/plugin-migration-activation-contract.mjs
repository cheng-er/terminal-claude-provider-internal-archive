import path from 'node:path';
import {desiredProvider} from './engine.mjs';
import {fail, sha} from './platform.mjs';
import {PLUGIN_ID} from './paseo-plugin-cli.mjs';
import {maintenanceMarkerFile, readOrdinary} from './plugin-migration-data.mjs';

export const ACTIVATION_PERMIT_KIND = 'terminal-chat-activation';
export const PROJECTIONS_RECORD_KIND = 'terminal-chat-projections';
export const LOCATOR_RELATIVE = 'server/trusted-roots-location.ts';
export const RETIRED_RUNTIME_KEYS = Object.freeze(['nativeMcpHttpsPort', 'nativeMcpTlsRef', 'claudeSha256']);

export function activationPermitFile(spec) {
  return path.join(spec.stateRoot, 'terminal-chat-activation.json');
}

export function projectionsRecordFile(spec) {
  return path.join(spec.evidence, 'migration-projections.json');
}

export function pluginInstallPath(spec, row) {
  if (row?.id !== PLUGIN_ID || row.installation?.identity?.kind !== 'git' ||
      typeof row.path !== 'string' || !path.isAbsolute(row.path)) {
    fail('PLUGIN_INSTALL_PATH_INVALID');
  }
  const installPath = path.normalize(row.path);
  const relative = path.relative(path.join(spec.home, 'plugins', PLUGIN_ID), installPath);
  const parts = relative.split(path.sep);
  const tail = ['checkout', ...spec.pluginPath.split('/')];
  const matches = relative !== '' && !path.isAbsolute(relative) && parts[0] !== '..' &&
    parts.length === tail.length + 1 &&
    tail.every((part, index) => parts[index + 1].toLowerCase() === part.toLowerCase());
  if (!matches) fail('PLUGIN_INSTALL_PATH_INVALID');
  return installPath;
}

export function pluginProvider(spec, runtime, installPath) {
  return desiredProvider({...spec, install: installPath}, runtime);
}

export function maintenanceInProgress(spec) {
  const marker = readOrdinary(maintenanceMarkerFile(spec));
  if (marker === null) return false;
  const permit = readOrdinary(activationPermitFile(spec));
  if (permit === null) return true;
  let row;
  try {
    row = JSON.parse(permit.toString('utf8'));
  } catch {
    return true;
  }
  return !(row?.v === 1 && row.kind === ACTIVATION_PERMIT_KIND && row.markerSha256 === sha(marker));
}
