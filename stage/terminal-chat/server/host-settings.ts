import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  ActiveRuntimeSettingsSchema,
  ProbeCandidateSchema,
  RuntimeCandidatesSchema,
  RuntimeDiagnosticsSchema,
  isWindowsAbsolutePath,
  runtimeCandidatesRpc,
  runtimeDiagnostic,
  runtimeDiagnosticsRpc,
  runtimeSettingsDefinition,
  safeParseRuntimeSettings,
  type ActiveRuntimeSettings,
  type ProbeCandidate,
  type RuntimeActiveSummary,
  type RuntimeDiagnostic,
  type RuntimeDiagnosticCode,
  type RuntimeSettings,
  type SettingsFormField,
  type SettingsFormIssue,
} from "../shared/settings-contract";

export type { ActiveRuntimeSettings, ProbeCandidate };

export type HostSettingsOptions = {
  homeDirectory?: string;
  readActive?: () => Promise<ActiveRuntimeSettings> | ActiveRuntimeSettings;
  probeCandidates?: () => Promise<ProbeCandidate[]> | ProbeCandidate[];
  protectedRoots: readonly string[] | null;
  now?: () => Date;
};

const CLAUDE_EXECUTABLES =
  process.platform === "win32"
    ? ["claude.exe", "claude.cmd", "claude.bat", "claude"]
    : ["claude"];

// Diagnostics and logs never interpolate exception messages, storage errors,
// paths, or probe notes. Log lines carry only a diagnostic code, a setting
// field, and one of a fixed list of error class names.
const ERROR_CLASS_NAMES = [
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "EvalError",
  "URIError",
  "AggregateError",
] as const;

type ErrorClassName = (typeof ERROR_CLASS_NAMES)[number] | "Other" | "NonError";

function errorClassName(error: unknown): ErrorClassName {
  try {
    if (!(error instanceof Error)) return "NonError";
    const name: unknown = error.name;
    return ERROR_CLASS_NAMES.find((known) => known === name) ?? "Other";
  } catch {
    return "Other";
  }
}

function logSettingsFailure(
  code: RuntimeDiagnosticCode,
  field: SettingsFormField | null,
  error: unknown,
): void {
  console.error(
    "terminal-claude settings failure",
    JSON.stringify({ code, field, errorClass: errorClassName(error) }),
  );
}

function canonicalPath(value: string): string {
  let resolved = path.resolve(value);
  try {
    resolved = realpathSync.native(resolved);
  } catch {
    // Missing paths are compared lexically after resolution.
  }
  return path.normalize(resolved.replace(/^\\\\\?\\/, ""));
}

function forComparison(value: string): string {
  return path.normalize(value).replace(/[\\/]+$/, "").toLowerCase();
}

function isInsideRoot(root: string, candidate: string): boolean {
  const parent = forComparison(root);
  const child = forComparison(candidate);
  return child === parent || child.startsWith(parent + "\\");
}

function defaultProtectedRoots(home: string): string[] {
  const env = process.env;
  const configured = env.TERMINAL_CHAT_PROTECTED_ROOTS
    ? env.TERMINAL_CHAT_PROTECTED_ROOTS.split(path.delimiter)
    : [];
  const roots = [
    ...configured,
    env.TERMINAL_CHAT_PRIVATE_ROOT,
    env.TERMINAL_CHAT_REGISTRY,
    env.TERMINAL_CHAT_STATE_DIR,
    env.TERMINAL_CHAT_CERT_DIR,
    env.TERMINAL_CHAT_INSTALL_ROOT,
    env.PASEO_HOME,
    path.join(home, ".paseo"),
  ];
  return roots.filter(
    (value): value is string =>
      typeof value === "string" && value.trim() !== "" && isWindowsAbsolutePath(value),
  );
}

function resolveProtectedRoots(options: HostSettingsOptions, home: string): string[] {
  const roots = [
    ...defaultProtectedRoots(home),
    ...(options.protectedRoots ?? []),
  ];
  const canonical = roots
    .filter((value) => isWindowsAbsolutePath(value))
    .map((value) => canonicalPath(value));
  return [...new Set(canonical)];
}

const CANDIDATE_SOURCE_NOTES: Record<ProbeCandidate["source"], string> = {
  path: "来自 PATH",
  env: "来自环境变量",
  default: "默认位置",
  registered: "已登记",
};

function defaultReadActive(): ActiveRuntimeSettings {
  return {
    status: "unapplied",
    revision: null,
    reason: "设置尚未通过维护窗口应用。",
  };
}

export type PaseoInstallRootOptions = {
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  exists?: (file: string) => boolean;
};

export function paseoInstallRootCandidates(
  options: PaseoInstallRootOptions = {},
): ProbeCandidate[] {
  const execPath = options.execPath ?? process.execPath;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const roots: string[] = [];
  const seen = new Set<string>();
  const add = (value: string) => {
    const normalized = path.normalize(value);
    const key = normalized.toLowerCase();
    if (seen.has(key)) return;
    if (!exists(path.join(normalized, "Paseo.exe"))) return;
    seen.add(key);
    roots.push(normalized);
  };
  if (/^paseo(?:\.exe)?$/i.test(path.basename(execPath))) {
    add(path.dirname(execPath));
  }
  for (const base of [env.ProgramFiles, env["ProgramFiles(x86)"]]) {
    if (base) add(path.join(base, "Paseo"));
  }
  add("C:\\Program Files\\Paseo");
  return roots.map((value) => ({
    field: "paseoInstallRoot",
    value,
    source: "default",
    exists: true,
    note: "包含 Paseo.exe",
  }));
}

function defaultProbeCandidates(): ProbeCandidate[] {
  const candidates: ProbeCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!entry.trim()) continue;
    for (const executable of CLAUDE_EXECUTABLES) {
      const candidate = path.normalize(path.join(entry, executable));
      const key = candidate.toLowerCase();
      if (seen.has(key) || !existsSync(candidate)) continue;
      seen.add(key);
      candidates.push({
        field: "claudePath",
        value: candidate,
        source: "path",
        exists: true,
        note: "来自 PATH",
      });
    }
  }
  return candidates.concat(paseoInstallRootCandidates());
}

function normalizeActive(state: ActiveRuntimeSettings): RuntimeActiveSummary {
  const parsed = ActiveRuntimeSettingsSchema.safeParse(state);
  if (!parsed.success) {
    return {
      status: "unknown",
      revision: null,
      appliedAt: null,
      reason: "生效状态无法识别。",
    };
  }
  if (parsed.data.status === "applied") {
    return {
      status: "applied",
      revision: parsed.data.revision,
      appliedAt: parsed.data.appliedAt ?? null,
      reason: null,
    };
  }
  return {
    status: parsed.data.status,
    revision: parsed.data.revision ?? null,
    appliedAt: null,
    reason:
      parsed.data.status === "unapplied"
        ? "保存的设置尚未应用。"
        : "生效状态无法识别。",
  };
}

function normalizeCandidate(
  candidate: ProbeCandidate,
  protectedRoots: string[],
): ProbeCandidate | null {
  if (!isWindowsAbsolutePath(candidate.value)) return null;
  const value = canonicalPath(candidate.value);
  if (protectedRoots.some((root) => isInsideRoot(root, value))) return null;
  const parsed = ProbeCandidateSchema.safeParse({
    ...candidate,
    value,
    note: CANDIDATE_SOURCE_NOTES[candidate.source] ?? null,
  });
  return parsed.success ? parsed.data : null;
}

function pathExists(value: string | null): boolean | null {
  if (!value) return null;
  try {
    return existsSync(value);
  } catch {
    return null;
  }
}

type SettingsHandle = ReturnType<PluginServerContext["registerSettings"]>;

export function registerHostSettings(
  server: PluginServerContext,
  options: HostSettingsOptions,
) {
  const home = options.homeDirectory ?? os.homedir();
  const supplied = options.protectedRoots;
  const protectedRoots = supplied?.length && supplied.every(isWindowsAbsolutePath)
    ? resolveProtectedRoots(options, home) : null;
  const settings = server.registerSettings(runtimeSettingsDefinition);

  server.handle(runtimeDiagnosticsRpc, async () => {
    try {
      return await buildDiagnostics(settings, options, Boolean(protectedRoots));
    } catch (error) {
      logSettingsFailure("settings.diagnostics.failed", null, error);
      return RuntimeDiagnosticsSchema.parse({
        expectedRevision: "missing",
        pending: {
          status: "invalid",
          error: "settings.diagnostics.failed",
          issues: [],
        },
        active: {
          status: "unknown",
          revision: null,
          appliedAt: null,
          reason: "读取生效状态失败。",
        },
        diagnostics: [runtimeDiagnostic("settings.diagnostics.failed")],
        generatedAt: new Date().toISOString(),
      });
    }
  });

  server.handle(runtimeCandidatesRpc, async () => {
    try {
      if (protectedRoots) return await buildCandidates(options, protectedRoots);
      logSettingsFailure("settings.probe.failed", null, new Error("TRUSTED_ROOTS_UNAVAILABLE"));
    } catch (error) {
      logSettingsFailure("settings.probe.failed", null, error);
    }
    return RuntimeCandidatesSchema.parse({
      status: "probe_failed",
      candidates: [],
      generatedAt: (options.now?.() ?? new Date()).toISOString(),
    });
  });

  return { settings, available: Boolean(protectedRoots) };
}

async function buildCandidates(
  options: HostSettingsOptions,
  protectedRoots: string[],
) {
  let probed: ProbeCandidate[];
  try {
    const result = await (options.probeCandidates?.() ?? defaultProbeCandidates());
    if (!Array.isArray(result)) throw new TypeError("probe did not return an array");
    probed = result;
  } catch (error) {
    logSettingsFailure("settings.probe.failed", null, error);
    return RuntimeCandidatesSchema.parse({
      status: "probe_failed",
      candidates: [],
      generatedAt: (options.now?.() ?? new Date()).toISOString(),
    });
  }
  const candidates = probed
    .map((candidate) => normalizeCandidate(candidate, protectedRoots))
    .filter((candidate): candidate is ProbeCandidate => candidate !== null);
  return RuntimeCandidatesSchema.parse({
    status: candidates.length > 0 ? "ok" : "none",
    candidates,
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
  });
}

async function buildDiagnostics(
  settings: SettingsHandle,
  options: HostSettingsOptions,
  rootsAvailable: boolean,
) {
  const diagnostics: RuntimeDiagnostic[] = [];
  const issues: SettingsFormIssue[] = [];
  let expectedRevision = "missing";
  let pendingValues: RuntimeSettings | null = null;
  let pendingStatus: "ready" | "invalid" | "missing" = "missing";
  let pendingError: RuntimeDiagnosticCode | null = null;

  try {
    const read = await settings.read();
    expectedRevision = read.revision;
    if (read.status === "ready") {
      const parsed = safeParseRuntimeSettings(read.values);
      if (parsed.ok) {
        pendingValues = parsed.values;
        pendingStatus = "ready";
      } else {
        pendingStatus = "invalid";
        issues.push(...parsed.issues);
        pendingError = "settings.storage.invalid";
        diagnostics.push(runtimeDiagnostic("settings.storage.invalid", "settings"));
      }
    } else {
      pendingStatus = "invalid";
      pendingError = "settings.storage.invalid";
      diagnostics.push(runtimeDiagnostic("settings.storage.invalid", "settings"));
    }
  } catch (error) {
    pendingStatus = "invalid";
    pendingError = "settings.read.failed";
    diagnostics.push(runtimeDiagnostic("settings.read.failed", "settings"));
    logSettingsFailure("settings.read.failed", "settings", error);
  }

  if (pendingStatus === "ready" && pendingValues) {
    if (pendingValues.hookPort === null && pendingValues.nativeMcpHttpsPort === null) {
      diagnostics.push(runtimeDiagnostic("settings.ports.empty", "hookPort"));
    }
    for (const field of ["claudePath", "paseoInstallRoot"] as const) {
      const value = pendingValues[field];
      if (value && pathExists(value) === false) {
        diagnostics.push(runtimeDiagnostic("settings.path.missing", field));
      }
    }
    if (
      pendingValues.hookPort !== null &&
      pendingValues.nativeMcpHttpsPort !== null &&
      pendingValues.hookPort === pendingValues.nativeMcpHttpsPort
    ) {
      diagnostics.push(runtimeDiagnostic("settings.ports.equal", "nativeMcpHttpsPort"));
    }
  }

  let active: RuntimeActiveSummary;
  try {
    active = normalizeActive(await (options.readActive?.() ?? defaultReadActive()));
  } catch (error) {
    active = {
      status: "unknown",
      revision: null,
      appliedAt: null,
      reason: "读取生效状态失败。",
    };
    diagnostics.push(runtimeDiagnostic("settings.active.unknown"));
    logSettingsFailure("settings.active.unknown", null, error);
  }
  if (!rootsAvailable) {
    active = {status:"unknown", revision:null, appliedAt:null, reason:"受信运行目录不可用。"};
    if (!diagnostics.some(item => item.code === "settings.active.unknown")) {
      diagnostics.push(runtimeDiagnostic("settings.active.unknown"));
    }
  }

  if (active.status !== "applied") {
    diagnostics.push(runtimeDiagnostic("settings.unapplied"));
  }

  return RuntimeDiagnosticsSchema.parse({
    expectedRevision,
    pending: {
      status: pendingStatus,
      error: pendingError,
      issues,
    },
    active,
    diagnostics,
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
  });
}
