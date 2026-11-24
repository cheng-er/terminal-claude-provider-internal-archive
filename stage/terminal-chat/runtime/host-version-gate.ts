import manifest from '../paseo-plugin.json' with {type: 'json'};

type Decision = 'AVAILABLE' | 'MISSING_CAPABILITY' | 'INCOMPATIBLE' | 'WRONG_IDENTITY' | 'UNKNOWN_ABI' | 'INVALID_VERSION' | 'no_server_info' | 'host_unreachable';
interface HostClient {
  getLastServerInfoMessage(): {version?: string | null; serverId: string; permissions?: readonly string[]; protocolVersion?: number} | null;
  getDaemonStatus(): Promise<{version?: string | null}>;
}
type Triple = readonly [number, number, number];
interface Parsed {
  readonly core: Triple;
  readonly prerelease: boolean;
  readonly canonical: boolean;
}

const reviewedProtocols: ReadonlySet<number> = new Set([1]);
const requiredPermission = 'daemon.read';
const maxLength = 256;
const numeric = String.raw`0|[1-9]\d*`;
const prereleaseId = String.raw`(?:\d*[a-zA-Z-][a-zA-Z0-9-]*|${numeric})`;
const buildId = '[a-zA-Z0-9-]+';
const semverFull = new RegExp(String.raw`^v?(${numeric})\.(${numeric})\.(${numeric})(?:-(${prereleaseId}(?:\.${prereleaseId})*))?(?:\+(${buildId}(?:\.${buildId})*))?$`);
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function safeCore(match: RegExpExecArray): Triple | undefined {
  const core: Triple = [Number(match[1]), Number(match[2]), Number(match[3])];
  return core.every(part => Number.isSafeInteger(part)) ? core : undefined;
}
function parse(value: string): Parsed | undefined {
  if (value.length > maxLength) return undefined;
  const trimmed = value.trim();
  const match = semverFull.exec(trimmed);
  const core = match && safeCore(match);
  if (!match || !core) return undefined;
  return {core, prerelease: match[4] !== undefined, canonical: trimmed === value && !trimmed.startsWith('v')};
}
function bound(value: string): Triple | undefined {
  const match = stable.exec(value);
  return match ? safeCore(match) : undefined;
}
function compare(a: Triple, b: Triple): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
function hostRange(range: unknown): readonly [Triple, Triple | undefined] | undefined {
  if (typeof range !== 'string') return undefined;
  const match = /^>=(\S+)(?: <(\S+))?$/.exec(range);
  if (!match) return undefined;
  const lower = bound(match[1]);
  const upper = match[2] === undefined ? undefined : bound(match[2]);
  if (!lower || (match[2] !== undefined && (!upper || compare(lower, upper) >= 0))) return undefined;
  return [lower, upper];
}

type Qualification = Readonly<{decision: Decision; version: string | null; checkedAt: number}>;
let lastQualification: Qualification | null = null;

export function lastHostQualification(): Qualification | null {
  return lastQualification;
}

export async function qualifyHost(client: HostClient): Promise<Decision> {
  let observedVersion: string | null = null;
  function finish(decision: Decision): Decision {
    lastQualification = Object.freeze({decision, version: observedVersion, checkedAt: Date.now()});
    return decision;
  }
  let info: ReturnType<HostClient['getLastServerInfoMessage']>;
  try {
    info = client.getLastServerInfoMessage();
  } catch {
    return finish('no_server_info');
  }
  if (!info) return finish('no_server_info');
  const {version, serverId, permissions, protocolVersion} = info;
  const parsed = typeof version === 'string' ? parse(version) : undefined;
  if (typeof version === 'string' && parsed?.canonical) observedVersion = version;
  let status: Awaited<ReturnType<HostClient['getDaemonStatus']>>;
  try {
    status = await client.getDaemonStatus();
  } catch {
    return finish('host_unreachable');
  }
  if (!parsed || !parsed.canonical) return finish('INVALID_VERSION');
  const range = hostRange(manifest.requirements?.paseo);
  if (parsed.prerelease || !range || compare(parsed.core, range[0]) < 0 || (range[1] !== undefined && compare(parsed.core, range[1]) >= 0)) return finish('INCOMPATIBLE');
  const reported = typeof status === 'object' && status !== null && 'serverId' in status ? status.serverId : undefined;
  if (typeof serverId !== 'string' || !serverId || reported !== serverId) return finish('WRONG_IDENTITY');
  if (!Array.isArray(permissions) || !permissions.includes(requiredPermission)) return finish('MISSING_CAPABILITY');
  if (typeof protocolVersion !== 'number' || !reviewedProtocols.has(protocolVersion)) return finish('UNKNOWN_ABI');
  return finish('AVAILABLE');
}
