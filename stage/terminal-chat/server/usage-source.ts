import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import {z} from 'zod';

type TrustedRuntimeLike = {
  runtimeFile: string;
} | null;

type UsageScopeLike =
  | {kind: 'global'}
  | {kind: 'session'; provider: string; model?: string; env: Record<string, string>};

type UsageAccountLike = {
  key: string;
  label?: string;
  harness?: string;
  provider?: string;
  input: {reportId: string};
};

type UsageReportPayload = Record<string, unknown> & {status: string};

type ListedUsageReport = {
  id: string;
  sourceId: string;
  account?: {label?: string};
  report: UsageReportPayload;
};

type UsageSocketLike = {
  addEventListener: (event: string, listener: (ev: unknown) => void) => void;
  send: (data: string) => void;
  close: () => void;
};

type UsageSocketFactory = (url: string) => UsageSocketLike;

type UsageSourceDeps = {
  now?: () => number;
  timeoutMs?: number;
  createSocket?: UsageSocketFactory;
  readRuntimeFile?: (file: string) => string;
};

type ClaudeTarget = {
  reportId: string;
  key: string;
  label?: string;
  at: number;
};

type QueryOutcome =
  | {ok: true; reports: ListedUsageReport[]}
  | {ok: false; error: string};

const TARGET_TTL_MS = 300_000;
const FORCE_REFRESH_WINDOW_MS = 290_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const USAGE_INPUT_SCHEMA = z.object({reportId: z.string().min(1).max(256)}).strict();

function isTruthyEnv(value: string | undefined): boolean {
  if (!value) return false;
  const lower = value.toLowerCase();
  return lower === '1' || lower === 'true' || lower === 'yes';
}

export function isForeignAnthropicEnv(env: Record<string, string>): boolean {
  if (isTruthyEnv(env.CLAUDE_CODE_USE_BEDROCK) || isTruthyEnv(env.CLAUDE_CODE_USE_VERTEX)) return true;
  const baseUrl = env.ANTHROPIC_BASE_URL?.trim();
  if (!baseUrl) return false;
  return baseUrl.replace(/\/+$/, '') !== 'https://api.anthropic.com';
}

export function sanitizeUsageAccountKey(reportId: string): string {
  const raw = reportId.startsWith('claude:') ? reportId.slice('claude:'.length) : reportId;
  const cleaned = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 128);
  return cleaned || 'default';
}

function readLocalDaemonUrl(
  resolveTrusted: () => TrustedRuntimeLike,
  readRuntimeFile: (file: string) => string,
): string | null {
  try {
    const trusted = resolveTrusted();
    if (!trusted?.runtimeFile) return null;
    const parsed: unknown = JSON.parse(readRuntimeFile(trusted.runtimeFile));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const url = 'url' in parsed ? parsed.url : null;
    if (typeof url !== 'string' || !url) return null;
    const endpoint = new URL(url);
    if (endpoint.protocol !== 'ws:' || !LOOPBACK_HOSTS.has(endpoint.hostname) || endpoint.username || endpoint.password) return null;
    return endpoint.toString();
  } catch {
    return null;
  }
}

function defaultSocketFactory(url: string): UsageSocketLike {
  const Ctor = (globalThis as {WebSocket?: new (target: string) => UsageSocketLike}).WebSocket;
  if (typeof Ctor !== 'function') throw Error('WebSocket unavailable');
  return new Ctor(url);
}

function messageDataText(event: unknown): string | null {
  if (!event || typeof event !== 'object' || !('data' in event)) return null;
  const data = (event as {data: unknown}).data;
  if (typeof data === 'string') return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8');
  return null;
}

function isListedUsageReport(value: unknown): value is ListedUsageReport {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || !record.id || typeof record.sourceId !== 'string') return false;
  if (!record.report || typeof record.report !== 'object' || Array.isArray(record.report)) return false;
  return typeof (record.report as Record<string, unknown>).status === 'string';
}

function queryDaemonUsageReports(
  url: string,
  options: {
    reportIds?: string[];
    forceRefresh?: boolean;
    timeoutMs: number;
    signal?: AbortSignal;
    createSocket: UsageSocketFactory;
  },
): Promise<QueryOutcome> {
  if (options.signal?.aborted) return Promise.resolve({ok: false, error: '额度查询已取消'});
  return new Promise<QueryOutcome>(resolve => {
    const requestId = 'tc-usage-' + randomUUID();
    const reports: ListedUsageReport[] = [];
    let settled = false;
    let requestSent = false;
    let socket: UsageSocketLike | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onAbort = () => finish({ok: false, error: '额度查询已取消'});
    const finish = (outcome: QueryOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      try {
        socket?.close();
      } catch {}
      resolve(outcome);
    };

    options.signal?.addEventListener('abort', onAbort, {once: true});
    timer = setTimeout(() => finish({ok: false, error: '读取 Paseo 额度超时'}), options.timeoutMs);
    timer.unref?.();

    try {
      socket = options.createSocket(url);
    } catch {
      finish({ok: false, error: '无法连接本机 Paseo 守护进程'});
      return;
    }

    socket.addEventListener('open', () => {
      if (settled || !socket) return;
      try {
        socket.send(JSON.stringify({
          type: 'hello',
          clientId: 'terminal-chat-usage-' + randomUUID(),
          clientType: 'cli',
          protocolVersion: 1,
          capabilities: {},
        }));
      } catch {
        finish({ok: false, error: '发送 Paseo 握手失败'});
      }
    });

    socket.addEventListener('message', event => {
      if (settled || !socket) return;
      const text = messageDataText(event);
      if (!text) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      const envelope = parsed as Record<string, unknown>;
      const inner = (envelope.type === 'session' && envelope.message && typeof envelope.message === 'object'
        ? envelope.message
        : envelope) as Record<string, unknown>;

      if (inner.type === 'auth_required' || inner.type === 'auth_error') {
        finish({ok: false, error: '本机 Paseo 连接需要鉴权'});
        return;
      }

      if (!requestSent && inner.type === 'status') {
        const payload = inner.payload as {serverInfo?: {features?: {usageSources?: unknown}}} | undefined;
        if (payload?.serverInfo?.features?.usageSources === false) {
          finish({ok: true, reports: []});
          return;
        }
        requestSent = true;
        try {
          socket.send(JSON.stringify({
            type: 'session',
            message: {
              type: 'usage.list_reports.request',
              requestId,
              ...(options.reportIds ? {reportIds: options.reportIds} : {}),
              ...(options.forceRefresh ? {forceRefresh: true} : {}),
            },
          }));
        } catch {
          finish({ok: false, error: '发送额度查询请求失败'});
        }
        return;
      }

      if (inner.type === 'usage.list_reports.update') {
        const payload = inner.payload as {requestId?: unknown; report?: unknown} | undefined;
        if (payload?.requestId === requestId && isListedUsageReport(payload.report)) {
          reports.push(payload.report);
        }
        return;
      }

      if (inner.type === 'usage.list_reports.response') {
        const payload = inner.payload as {requestId?: unknown; error?: unknown} | undefined;
        if (payload?.requestId !== requestId) return;
        if (typeof payload.error === 'string' && payload.error) {
          finish({ok: false, error: payload.error});
        } else {
          finish({ok: true, reports});
        }
      }
    });

    socket.addEventListener('error', () => {
      finish({ok: false, error: '连接本机 Paseo 守护进程失败'});
    });

    socket.addEventListener('close', () => {
      finish({ok: false, error: '本机 Paseo 连接提前关闭'});
    });
  });
}

function isClaudeReport(entry: ListedUsageReport): boolean {
  return entry.sourceId === 'claude' && entry.id.startsWith('claude:');
}

function selectClaudeReport(reports: ListedUsageReport[]): ListedUsageReport | null {
  const candidates = reports.filter(isClaudeReport);
  if (!candidates.length) return null;
  return candidates.find(entry => entry.report.status === 'available') ?? candidates[0];
}

export function createTerminalClaudeUsageSource(
  resolveTrusted: () => TrustedRuntimeLike,
  deps: UsageSourceDeps = {},
) {
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const createSocket = deps.createSocket ?? defaultSocketFactory;
  const readRuntimeFile = deps.readRuntimeFile ?? ((file: string) => fs.readFileSync(file, 'utf8'));
  const activeControllers = new Set<AbortController>();
  const lastFetchedAt = new Map<string, number>();
  let cachedTarget: ClaudeTarget | null = null;
  let syncingGlobal: Promise<ClaudeTarget | null> | null = null;
  let closed = false;

  async function runQuery(options: {reportIds?: string[]; forceRefresh?: boolean}): Promise<QueryOutcome> {
    if (closed) return {ok: false, error: '插件正在关闭'};
    const url = readLocalDaemonUrl(resolveTrusted, readRuntimeFile);
    if (!url) return {ok: false, error: '终端 Claude 运行时未就绪'};
    const controller = new AbortController();
    activeControllers.add(controller);
    try {
      return await queryDaemonUsageReports(url, {
        ...options,
        timeoutMs,
        signal: controller.signal,
        createSocket,
      });
    } finally {
      activeControllers.delete(controller);
    }
  }

  async function ensureTarget(): Promise<ClaudeTarget | null> {
    if (closed || syncingGlobal !== null) return null;
    const task = Promise.resolve().then(async () => {
      const outcome = await runQuery({});
      if (closed) return null;
      if (!outcome.ok) return cachedTarget;
      const picked = selectClaudeReport(outcome.reports);
      if (!picked) {
        cachedTarget = null;
        return null;
      }
      const label = typeof picked.account?.label === 'string' && picked.account.label
        ? picked.account.label
        : undefined;
      cachedTarget = {
        reportId: picked.id,
        key: sanitizeUsageAccountKey(picked.id),
        ...(label ? {label} : {}),
        at: now(),
      };
      return cachedTarget;
    });
    syncingGlobal = task;
    try {
      return await task;
    } finally {
      if (syncingGlobal === task) syncingGlobal = null;
    }
  }

  async function discover(scope: UsageScopeLike): Promise<UsageAccountLike[]> {
    const deadline = Date.now() + timeoutMs;
    if (closed || scope.kind !== 'session' || scope.provider !== 'terminal-claude') return [];
    if (isForeignAnthropicEnv(scope.env)) return [];
    if (syncingGlobal !== null && !cachedTarget) {
      const remaining = Math.min(1500, deadline - Date.now());
      if (remaining <= 0) return [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<null>(resolve => {timer = setTimeout(() => resolve(null), remaining);});
      try {
        if (!await Promise.race([syncingGlobal, timeout])) return [];
      } finally {
        clearTimeout(timer);
      }
    } else if (!syncingGlobal && (!cachedTarget || now() - cachedTarget.at >= TARGET_TTL_MS)) {
      await ensureTarget();
    }
    if (closed || !cachedTarget) return [];
    return [{
      key: cachedTarget.key,
      ...(cachedTarget.label ? {label: cachedTarget.label} : {}),
      harness: 'Claude',
      provider: 'terminal-claude-session',
      input: {reportId: cachedTarget.reportId},
    }];
  }

  async function fetchReport(input: {reportId: string}): Promise<UsageReportPayload> {
    if (closed) return {status: 'error', error: '插件正在关闭'};
    if (!input.reportId.startsWith('claude:')) return {status: 'error', error: '无效的 Claude 额度报告'};
    const previous = lastFetchedAt.get(input.reportId);
    const forceRefresh = previous !== undefined && now() - previous < FORCE_REFRESH_WINDOW_MS;
    const outcome = await runQuery({reportIds: [input.reportId], forceRefresh});
    if (!outcome.ok) return {status: 'error', error: outcome.error};
    const matched = outcome.reports.find(entry => entry.id === input.reportId && isClaudeReport(entry));
    if (!matched) {
      if (cachedTarget?.reportId === input.reportId) cachedTarget = null;
      lastFetchedAt.delete(input.reportId);
      return {status: 'error', error: '未找到对应的 Claude 额度报告，请刷新重试'};
    }
    lastFetchedAt.set(input.reportId, now());
    return matched.report;
  }

  function warmup(): Promise<ClaudeTarget | null> {
    return ensureTarget();
  }

  function close(): void {
    closed = true;
    for (const controller of activeControllers) controller.abort();
    activeControllers.clear();
  }

  return {
    source: {
      id: 'terminal-claude',
      label: '终端 Claude',
      icon: 'provider/icon.svg',
      defaultEnabled: false,
      providers: ['terminal-claude-session'],
      input: USAGE_INPUT_SCHEMA,
      discover,
      fetch: fetchReport,
    },
    warmup,
    close,
  };
}
