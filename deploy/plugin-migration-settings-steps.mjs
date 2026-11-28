import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {noLinks} from './engine.mjs';
import {migrationReviewHash} from './plugin-migration.mjs';
import {loadObject, storeObject} from './plugin-migration-data.mjs';
import {fail, sha} from './platform.mjs';

export const SETTINGS_KEYS = Object.freeze([
  'claudePath', 'claudeMinVersion', 'paseoInstallRoot', 'hookPort', 'nativeMcpHttpsPort', 'hiddenTerminal', 'idleCloseTerminal'
]);
export const RETIRED_SETTINGS_KEYS = Object.freeze(['nativeMcpHttpsPort']);

const limit = 64 * 1024;
const invalid = 'SETTINGS_EXPORT_INVALID';
const corrupt = 'SETTINGS_EXPORT_CORRUPT';
const exportDrift = 'SETTINGS_EXPORT_DRIFT';
const importDrift = 'SETTINGS_IMPORT_DRIFT';
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const encode = value => Buffer.from(JSON.stringify(value));
const hash = data => data === null ? null : sha(data);
const result = (ok, code) => ({ok, code:ok ? null : code});
const hostPath = spec => path.join(spec.home,'plugin-settings','terminal-claude-provider','runtime.json');
const runtimePath = spec => path.join(spec.registry,'terminal-chat-runtime.json');
const exportPath = spec => path.join(spec.evidence,'migration-settings-export.json');

function ioError(code, error) {
  throw Object.assign(Error(code), {code, detail:error?.code ?? null});
}

function read(file, code, max = limit, oversized = code) {
  let fd;
  try {
    noLinks(file);
    fd = fs.openSync(file,'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) fail(code);
    if (stat.size > max) fail(oversized);
    const data = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < data.length) {
      const n = fs.readSync(fd,data,count,data.length-count,null);
      if (!n) break;
      count += n;
    }
    if (count !== stat.size) fail(count > max ? oversized : code);
    return data.subarray(0,count);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    if (error.code === oversized || error.code === code) throw error;
    ioError(code,error);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function parse(data, code) {
  try {
    return JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data));
  } catch {
    fail(code);
  }
}

function settingsPath(value, code) {
  if (typeof value !== 'string' || value.length > 4096 || /\p{Cc}/u.test(value)) fail(code);
  const trimmed = value.trim(), normalized = trimmed.replace(/\//g,'\\');
  if (/^\\\\[?.]\\/.test(normalized) || !/^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+)/.test(normalized)) fail(code);
  return trimmed;
}

function normalizeValues(input, code) {
  if (!object(input)) fail(code);
  return Object.fromEntries(SETTINGS_KEYS.map(key => {
    let value = Object.hasOwn(input,key) ? input[key] : null;
    if (value !== null) {
      switch (key) {
        case 'claudePath':
        case 'paseoInstallRoot':
          value = settingsPath(value,code);
          break;
        case 'claudeMinVersion':
          if (typeof value !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value.trim())) fail(code);
          value = value.trim();
          break;
        case 'hiddenTerminal':
        case 'idleCloseTerminal':
          if (typeof value !== 'boolean') fail(code);
          break;
        default:
          if (!Number.isInteger(value) || value < 1 || value > 65535) fail(code);
      }
    }
    return [key,value];
  }));
}

function hostValues(row, code) {
  if (!object(row) || row.version !== 1 || !Object.hasOwn(row,'values')) fail(code);
  const values = row.values === null ? {} : row.values;
  if (!object(values)) fail(code);
  for (const key of Object.keys(values)) {
    if (!SETTINGS_KEYS.includes(key) && key !== '__proto__') fail(code);
  }
  return normalizeValues(values,code);
}

function windowsPathKey(value) {
  const normalized = path.win32.normalize(value).toLowerCase();
  return /^[a-z]:\\$/.test(normalized) ? normalized : normalized.replace(/\\$/,'');
}

function sourceRecord(spec) {
  const host = read(hostPath(spec),invalid,limit,'SETTINGS_EXPORT_TOO_LARGE');
  let values, hostFile = null, sourceSha256;
  if (host !== null) {
    values = hostValues(parse(host,invalid),invalid);
    sourceSha256 = sha(host);
    hostFile = {sha256:sourceSha256};
  } else {
    const bytes = read(runtimePath(spec),invalid,limit,'SETTINGS_EXPORT_TOO_LARGE');
    const runtime = parse(bytes,invalid);
    if (!object(runtime)) fail(invalid);
    values = normalizeValues(runtime,invalid);
    sourceSha256 = sha(bytes);
  }
  for (const key of ['claudePath','claudeMinVersion','paseoInstallRoot']) {
    if (values[key] === null || spec[key] == null) continue;
    const equal = key === 'claudeMinVersion' ? spec[key].trim() === values[key]
      : windowsPathKey(spec[key]) === windowsPathKey(values[key]);
    if (!equal) fail('SETTINGS_SPEC_CONFLICT');
  }
  const record = {version:1,kind:'terminal-chat-settings-export',operation:spec.operation,
    source:hostFile?'host-settings':'runtime-derived',settingsId:'runtime',schemaVersion:1,
    values,valuesSha256:sha(encode(values)),hostFile,revision:hostFile?.sha256 ?? 'missing'};
  return {record,sourceSha256,hostBytes:host};
}

export function readSettingsExport(spec) {
  const row = parse(read(exportPath(spec),corrupt,limit*3),corrupt);
  if (!object(row) || row.version !== 1 || row.kind !== 'terminal-chat-settings-export' ||
      row.operation !== spec.operation || row.settingsId !== 'runtime' || row.schemaVersion !== 1) fail(corrupt);
  const {source,valuesSha256,hostFile,revision} = row;
  const values = normalizeValues(row.values,corrupt);
  const storedValues = {...values};
  if (!Object.hasOwn(row.values,'idleCloseTerminal')) delete storedValues.idleCloseTerminal;
  if (!isDeepStrictEqual(row.values,storedValues) || sha(encode(storedValues)) !== valuesSha256) fail(corrupt);
  if (source === 'host-settings') {
    if (!object(hostFile) || Object.keys(hostFile).length !== 1 || typeof hostFile.sha256 !== 'string' || hostFile.sha256 !== revision) fail(corrupt);
    let data;
    try { data = loadObject(spec,hostFile.sha256); }
    catch { fail(corrupt); }
    if (data.length > limit || !isDeepStrictEqual(hostValues(parse(data,corrupt),corrupt),values)) fail(corrupt);
  } else if (source !== 'runtime-derived' || hostFile !== null || revision !== 'missing') fail(corrupt);
  return {source,values:storedValues,valuesSha256,hostFile,revision};
}

function replace(file, beforeSha, target, drift, max) {
  const targetSha = hash(target);
  const current = () => hash(read(file,drift,max));
  const initial = current();
  if (initial === targetSha) return result(true);
  if (initial !== beforeSha) return result(false,drift);
  let tmp;
  try {
    if (target !== null) {
      fs.mkdirSync(path.dirname(file),{recursive:true});
      const candidate = file + '.' + randomUUID() + '.tmp';
      const fd = fs.openSync(candidate,'wx',0o600);
      tmp = candidate;
      try { fs.writeFileSync(fd,target); } finally { fs.closeSync(fd); }
    }
    const latest = current();
    if (latest === targetSha) return result(true);
    if (latest !== beforeSha) return result(false,drift);
    if (target === null) fs.unlinkSync(file);
    else fs.renameSync(tmp,file);
    tmp = undefined;
    return result(true);
  } catch (error) {
    ioError(drift,error);
  } finally {
    if (tmp) fs.rmSync(tmp,{force:true});
  }
}

function exportStep(spec) {
  const file = exportPath(spec);
  function hasBackup(summary) {
    if (summary.source !== 'host-settings') return true;
    try {
      loadObject(spec,summary.hostFileSha256);
      return true;
    } catch {
      return false;
    }
  }
  const final = ({summary}) => result(hash(read(file,exportDrift,limit*3)) === summary.targetSha256 && hasBackup(summary),exportDrift);
  function sourceMatches(summary) {
    const host = read(hostPath(spec),exportDrift);
    if (summary.source === 'host-settings') return hash(host) === summary.sourceSha256;
    return host === null && hash(read(runtimePath(spec),exportDrift)) === summary.sourceSha256;
  }
  return {
    plan() {
      const {record,sourceSha256} = sourceRecord(spec);
      const before = read(file,invalid,limit*3);
      const summary = {source:record.source,valuesSha256:record.valuesSha256,hostFileSha256:record.hostFile?.sha256 ?? null,
        hasRetiredValue:RETIRED_SETTINGS_KEYS.some(k => record.values[k] !== null),sourceSha256,targetSha256:sha(encode(record))};
      return {summary,digest:migrationReviewHash(summary),restore:{exportFile:{existed:before !== null,sha256:hash(before)}}};
    },
    apply({summary,restore}) {
      if (!sourceMatches(summary)) return result(false,exportDrift);
      const {record,sourceSha256,hostBytes} = sourceRecord(spec), target = encode(record);
      if (sourceSha256 !== summary.sourceSha256 || sha(target) !== summary.targetSha256) return result(false,exportDrift);
      if (summary.source === 'host-settings') {
        try {
          if (storeObject(spec,hostBytes) !== summary.hostFileSha256) return result(false,exportDrift);
        } catch (error) {
          if (error.code === 'BACKUP_CORRUPT' || error.code === 'LINK_FORBIDDEN' || error.code === 'NON_REGULAR_FILE') {
            return result(false,exportDrift);
          }
          throw error;
        }
      }
      const write = replace(file,restore.exportFile.sha256,target,exportDrift,limit*3);
      return write.ok ? {journal:{sha256:summary.targetSha256}} : write;
    },
    verify(plan) { return result(final(plan).ok && sourceMatches(plan.summary),exportDrift); },
    final,
    rollback(journal,planResult) { return {ok:true,code:'SETTINGS_EXPORT_KEPT'}; }
  };
}

function importTarget(spec) {
  const {hostFile,values} = readSettingsExport(spec);
  const clearedKeys = RETIRED_SETTINGS_KEYS.filter(k => values[k] !== null);
  for (const key of clearedKeys) values[key] = null;
  let target;
  if (hostFile && !clearedKeys.length) {
    try { target = loadObject(spec,hostFile.sha256); }
    catch { fail(corrupt); }
  } else {
    target = encode({version:1,values});
  }
  return {target,clearedKeys};
}

function settingsSnapshot(before) {
  if (before === null) return {existed:false,base64:null};
  const row = parse(before,invalid);
  hostValues(row,invalid);
  const known = Object.keys(row).every(k => k === 'version' || k === 'values') &&
    Object.keys(row.values ?? {}).every(k => SETTINGS_KEYS.includes(k));
  if (known && before.equals(encode(row))) return {existed:true,base64:before.toString('base64')};
  return {existed:true,sha256:sha(before)};
}

function importStep(spec) {
  const file = hostPath(spec);
  return {
    plan() {
      const {target,clearedKeys} = importTarget(spec);
      const before = read(file,invalid);
      const settingsFile = settingsSnapshot(before);
      const summary = {beforeSha256:hash(before),targetSha256:sha(target),clearedKeys};
      return {summary,digest:migrationReviewHash(summary),restore:{settingsFile}};
    },
    apply({summary,restore}) {
      const {target} = importTarget(spec);
      if (sha(target) !== summary.targetSha256) return result(false,corrupt);
      if (Object.hasOwn(restore.settingsFile,'sha256')) {
        if (restore.settingsFile.sha256 !== summary.beforeSha256 || !/^[a-f0-9]{64}$/.test(summary.beforeSha256)) {
          return result(false,importDrift);
        }
        const current = read(file,importDrift);
        try {
          if (hash(current) === summary.beforeSha256) {
            if (storeObject(spec,current) !== summary.beforeSha256) return result(false,importDrift);
          } else if (hash(current) !== summary.targetSha256 || sha(loadObject(spec,summary.beforeSha256)) !== summary.beforeSha256) {
            return result(false,importDrift);
          }
        } catch (error) {
          if (error.code === 'BACKUP_CORRUPT' || error.code === 'LINK_FORBIDDEN' || error.code === 'NON_REGULAR_FILE') {
            return result(false,importDrift);
          }
          throw error;
        }
      }
      const write = replace(file,summary.beforeSha256,target,importDrift,limit);
      return write.ok ? {journal:{sha256:summary.targetSha256}} : write;
    },
    verify({summary,restore}) {
      const code = 'SETTINGS_IMPORT_READBACK_MISMATCH';
      if (Object.hasOwn(restore.settingsFile,'sha256') && summary.beforeSha256 !== summary.targetSha256) {
        if (restore.settingsFile.sha256 !== summary.beforeSha256 || !/^[a-f0-9]{64}$/.test(summary.beforeSha256)) {
          return result(false,importDrift);
        }
        try { loadObject(spec,summary.beforeSha256); }
        catch { return result(false,code); }
      }
      return result(hash(read(file,code)) === summary.targetSha256,code);
    },
    rollback(journal,{summary,restore}) {
      const {existed,base64} = restore.settingsFile;
      let before = null;
      if (Object.hasOwn(restore.settingsFile,'sha256')) {
        if (restore.settingsFile.sha256 !== summary.beforeSha256 || !/^[a-f0-9]{64}$/.test(summary.beforeSha256)) {
          return result(false,importDrift);
        }
        if (hash(read(file,importDrift)) === summary.beforeSha256) return result(true);
        try { before = loadObject(spec,summary.beforeSha256); }
        catch (error) {
          if (error.code === 'BACKUP_CORRUPT' || error.code === 'LINK_FORBIDDEN' || error.code === 'NON_REGULAR_FILE') {
            return result(false,importDrift);
          }
          throw error;
        }
      } else if (existed) {
        before = Buffer.from(base64,'base64');
      }
      if (hash(before) !== summary.beforeSha256) return result(false,importDrift);
      return replace(file,summary.targetSha256,before,importDrift,limit);
    }
  };
}

function daemonPause() {
  return Object.assign(new Error('MIGRATION_DAEMON_STATE'),{pause:'MIGRATION_DAEMON_NOT_RUNNING'});
}

export function settingsStepFactory(name,{spec,deps}) {
  if (name !== 'export-settings' && name !== 'import-settings') return null;
  const step = name === 'export-settings' ? exportStep(spec) : importStep(spec);
  const guarded = {name};
  for (const [method,run] of Object.entries(step)) {
    guarded[method] = async (...args) => {
      let status;
      try { status = await deps.pluginCli.daemonStatus(); }
      catch { throw daemonPause(); }
      if (status?.localDaemon !== 'running') throw daemonPause();
      try {
        return run(...args);
      } catch (error) {
        if ([exportDrift,importDrift,'SETTINGS_IMPORT_READBACK_MISMATCH'].includes(error.code)) {
          return result(false,error.code);
        }
        if (typeof error.syscall === 'string') ioError('SETTINGS_IO_ERROR',error);
        throw error;
      }
    };
  }
  return guarded;
}
