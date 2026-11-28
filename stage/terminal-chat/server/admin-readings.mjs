import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {readClaudeFileVersion, readClaudePackageVersion} from './claude-version.mjs';
import {registerReadModel} from './diagnostic-outlet.ts';
import {matchesActivationRegistry, readCurrentCommit} from './plugin-version-record.mjs';
import {candidateVersionRpc, candidateVersionSchema, overviewRpc, overviewSchema, overviewStatus, TESTED_PASEO_VERSIONS} from '../shared/admin-contract.ts';

function ordinary(file) {
  const resolved = path.resolve(file);
  if (fs.realpathSync.native(resolved).toLowerCase() !== resolved.toLowerCase()) throw new TypeError();
  const stat = fs.lstatSync(resolved);
  if (!stat.isFile() || stat.nlink !== 1) throw new TypeError();
  return stat;
}

function record(file) {
  const before = ordinary(file);
  const fd = fs.openSync(file, 'r');
  try {
    const stat = fs.fstatSync(fd);
    if (before.ino !== stat.ino || before.dev !== stat.dev || stat.nlink !== 1) throw new TypeError();
    return {value: JSON.parse(fs.readFileSync(fd, 'utf8')), stat};
  } finally {
    fs.closeSync(fd);
  }
}

function versionOf(file) {
  if (!file || !path.isAbsolute(file)) return null;
  try {
    ordinary(file);
    return readClaudeFileVersion(file) ?? readClaudePackageVersion(file);
  } catch {
    return null;
  }
}

export function candidateVersion(selected, entries, protectedRoots) {
  const missing = {version:null, reason:'VERSION_UNAVAILABLE'};
  if (!protectedRoots || !path.isAbsolute(selected)) return missing;
  const resolved = path.resolve(selected);
  const name = path.basename(resolved);
  if (!/^claude(?:\.exe|\.cmd|\.bat)?$/i.test(name)) return missing;
  if (!entries.some(dir => path.isAbsolute(dir) && path.relative(path.resolve(dir),path.dirname(resolved)) === '')) return missing;
  if (protectedRoots.some(root => {
    const rel = path.relative(root,resolved);
    return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+path.sep));
  })) return missing;
  const version = versionOf(resolved);
  return version ? {version, reason:null} : missing;
}

function meetsMinimum(actual, minimum) {
  if (!actual || typeof minimum !== 'string' || !/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(minimum)) return false;
  const a=actual.split('.').map(Number), b=minimum.split('.').map(Number);
  for (let i=0;i<Math.max(a.length,b.length);i++) {
    const diff=(a[i] ?? 0)-(b[i] ?? 0);
    if (diff) return diff>0;
  }
  return true;
}

function readClaude(trusted) {
  try {
    const {value} = record(trusted.runtimeFile);
    const version = versionOf(value.claudePath);
    return {version,usable:meetsMinimum(version,value.claudeMinVersion)};
  } catch {
    return {version:null,usable:false};
  }
}

function readService(trusted, now) {
  const unknown = {running:null,since:null};
  if (!trusted) return unknown;
  const lock = path.join(trusted.registry,'coordinator.lock');
  try {
    const {stat,value} = record(lock);
    const since = Date.parse(value.startedAt);
    if (!Number.isSafeInteger(value.pid) || value.pid <= 0 || !value.token || typeof value.token !== 'string' ||
        !Number.isFinite(since) || since < 0 || since > now || stat.mtimeMs <= now - 15000) return unknown;
    process.kill(value.pid,0);
    if (value.tool === "plugin-cleanup") return {running:false,since:null};
    return {running:true,since};
  } catch (error) {
    if (error?.code === 'ENOENT') {
      try {
        if (fs.realpathSync.native(trusted.registry).toLowerCase() === path.resolve(trusted.registry).toLowerCase() &&
            fs.lstatSync(trusted.registry).isDirectory() && !fs.lstatSync(lock,{throwIfNoEntry:false})) {
          return {running:false,since:null};
        }
      } catch {
        return unknown;
      }
    }
    return unknown;
  }
}

function readPlugin(trusted) {
  const commit = readCurrentCommit(trusted, file => record(file).value);
  try {
    const {value} = record(path.join(trusted.protectedRoots[2],'terminal-chat-activation.json'));
    if (matchesActivationRegistry(trusted, value)) {
      return {commit:commit ?? (/^[a-f0-9]{40}$/.test(value.commit) ? value.commit : null),
        installedAt:Number.isSafeInteger(value.committedAt) && value.committedAt>=0 ? value.committedAt : null};
    }
  } catch {}
  return {commit,installedAt:null};
}

function readSessions(trusted) {
  try {
    const dir = path.join(trusted.registry,'managed');
    let names;
    try {
      if (fs.realpathSync.native(dir).toLowerCase() !== path.resolve(dir).toLowerCase()) return null;
      names=fs.readdirSync(dir).filter(name=>/^terminal-[a-zA-Z0-9-]+\.json$/.test(name));
    } catch (error) {
      if (error.code==='ENOENT' && fs.statSync(trusted.registry).isDirectory()) return 0;
      throw error;
    }
    if (!names.length) return 0;
    const {bindings} = record(path.join(trusted.registry,'bindings.json')).value;
    if (!bindings || typeof bindings!=='object' || Array.isArray(bindings)) return null;
    let count = 0;
    for (const name of names) {
      try {
        const row=record(path.join(dir,name)).value;
        if (name!==row.acpSessionId+'.json' || !['starting','running'].includes(row.state) ||
            ![row.agentId,row.runId,row.terminalId].every(id=>typeof id==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))) continue;
        const binding=bindings[row.terminalId];
        if (binding && (binding.managed!==true || binding.archived)) continue;
        const reg=record(path.join(trusted.registry,row.terminalId+'.json')).value;
        if (reg.v===1 && reg.ended===false && reg.terminalId===row.terminalId && reg.runId===row.runId &&
            reg.managedAgentId===row.agentId && reg.managedSessionId===row.acpSessionId &&
            reg.workspaceId===(row.terminalWorkspaceId ?? row.workspaceId)) count++;
      } catch (error) {
        if (error.code!=='ENOENT') throw error;
      }
    }
    return count;
  } catch {
    return null;
  }
}

export function collectOverview(trusted, version, available) {
  const checkedAt=Date.now();
  const paseo={version,tested:TESTED_PASEO_VERSIONS.includes(version)};
  const claude=readClaude(trusted);
  const service=readService(trusted,checkedAt);
  const reasons=[];
  if (!paseo.tested) reasons.push('PASEO_UNTESTED');
  if (!claude.usable) reasons.push('CLAUDE_UNUSABLE');
  if (service.running === false) reasons.push('SERVICE_DOWN');
  if (service.running === null) reasons.push('SERVICE_STATUS_UNAVAILABLE');
  if (!available) reasons.push('PROVIDER_UNAVAILABLE');
  return {status:overviewStatus(reasons),reasons,paseo,claude,service,plugin:readPlugin(trusted),
    sessions:{running:readSessions(trusted)},checkedAt};
}

export function registerAdminReadings(host, resolveRuntime, provider, qualifications = new Map()) {
  registerReadModel(host, overviewRpc, overviewSchema, async () => {
    const {available}=await provider.status();
    let latest;
    for (const sample of qualifications.values()) {
      if (!latest || sample.qualifiedAt >= latest.qualifiedAt) latest = sample;
    }
    return collectOverview(resolveRuntime(),latest?.version ?? null,available);
  });
  registerReadModel(host, candidateVersionRpc, candidateVersionSchema, ({selected}) => {
    const roots=resolveRuntime()?.protectedRoots;
    const protectedRoots=roots ? [...roots,path.join(os.homedir(),'.paseo'),process.env.PASEO_HOME,
      process.env.TERMINAL_CHAT_INSTALL_ROOT,...(process.env.TERMINAL_CHAT_PROTECTED_ROOTS ?? '').split(path.delimiter)].filter(Boolean) : null;
    return candidateVersion(selected,(process.env.PATH ?? '').split(path.delimiter),protectedRoots);
  });
  return provider;
}
