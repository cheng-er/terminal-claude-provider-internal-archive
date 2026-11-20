import manifest from '../paseo-plugin.json' with {type: 'json'};

type Decision = 'AVAILABLE' | 'MISSING_CAPABILITY' | 'INCOMPATIBLE' | 'WRONG_IDENTITY' | 'UNKNOWN_ABI' | 'INVALID_VERSION' | 'no_server_info' | 'host_unreachable';
interface HostClient {
  getLastServerInfoMessage(): {version?: string | null; serverId: string; permissions?: readonly string[]; protocolVersion?: number} | null;
  getDaemonStatus(): Promise<{version?: string | null}>;
}
type Triple = readonly [number, number, number];

const reviewedProtocols: ReadonlySet<number> = new Set([1]);
const requiredPermission = 'daemon.read';
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const release = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/;

function triple(value: string): Triple | undefined {
  const match = stable.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : undefined;
}
function compare(a: Triple, b: Triple): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
function hostRange(range: unknown): readonly [Triple, Triple] | undefined {
  if (typeof range !== 'string') return undefined;
  const match = /^>=(\S+) <(\S+)$/.exec(range);
  const lower = match && triple(match[1]), upper = match && triple(match[2]);
  return lower && upper && compare(lower, upper) < 0 ? [lower, upper] : undefined;
}

export async function qualifyHost(client: HostClient): Promise<Decision> {
  let info: ReturnType<HostClient['getLastServerInfoMessage']>;
  try {
    info = client.getLastServerInfoMessage();
  } catch {
    return 'no_server_info';
  }
  if (!info) return 'no_server_info';
  let status: Awaited<ReturnType<HostClient['getDaemonStatus']>>;
  try {
    status = await client.getDaemonStatus();
  } catch {
    return 'host_unreachable';
  }
  const {version, serverId, permissions, protocolVersion} = info;
  if (typeof version !== 'string' || !release.test(version)) return 'INVALID_VERSION';
  const parsed = triple(version), range = hostRange(manifest.requirements?.paseo);
  if (!parsed || !range || compare(parsed, range[0]) < 0 || compare(parsed, range[1]) >= 0) return 'INCOMPATIBLE';
  const reported = typeof status === 'object' && status !== null && 'serverId' in status ? status.serverId : undefined;
  if (typeof serverId !== 'string' || !serverId || reported !== serverId) return 'WRONG_IDENTITY';
  if (!Array.isArray(permissions) || !permissions.includes(requiredPermission)) return 'MISSING_CAPABILITY';
  if (typeof protocolVersion !== 'number' || !reviewedProtocols.has(protocolVersion)) return 'UNKNOWN_ABI';
  return 'AVAILABLE';
}
