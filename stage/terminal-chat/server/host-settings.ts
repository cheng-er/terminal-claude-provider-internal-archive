import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  ActiveRuntimeSettingsSchema,
  ProbeCandidateSchema,
  RuntimeCandidatesSchema,
  RuntimeDiagnosticsSchema,
  runtimeCandidatesRpc,
  runtimeDiagnosticsRpc,
  runtimeSettingsDefinition,
  safeParseRuntimeSettings,
  isWindowsAbsolutePath,
  type ActiveRuntimeSettings,
  type ProbeCandidate,
  type RuntimeActiveSummary,
  type RuntimeDiagnostic,
  type RuntimeSettings,
  type SettingsFormIssue,
} from "../shared/settings-contract";

export type { ActiveRuntimeSettings, ProbeCandidate };

export type HostSettingsOptions = {
  homeDirectory?: string;
  readActive?: () => Promise<ActiveRuntimeSettings> | ActiveRuntimeSettings;
  probeCandidates?: () => Promise<ProbeCandidate[]> | ProbeCandidate[];
  now?: () => Date;
};

const CLAUDE_EXECUTABLES =
  process.platform === "win32"
    ? ["claude.exe", "claude.cmd", "claude.bat", "claude"]
    : ["claude"];

const PROTECTED_SEGMENT =
  /(?:secret|credential|token|password|passwd|private[-_. ]?key|private[-_. ]?root|registry|ca[-_. ]?path|\.pem|\.key|\.pfx|\.p12)$/i;
const PATH_TOKEN =
  /(?:[A-Za-z]:[\\/][^\s"'<>|?*，。；、]*|\\\\[^\s"'<>|?*，。；、]+)/g;
const PROTECTED_PATH_PLACEHOLDER = "<已脱敏路径>";
const HIDDEN_PATH_PLACEHOLDER = "<已隐藏路径>";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function pathSegments(value: string): string[] {
  return value
    .split(/[\\/]/)
    .filter(Boolean)
    .map((segment) => segment.replace(/[.,;:)\]}"']+$/, ""));
}

function isProtectedPathValue(value: string): boolean {
  return pathSegments(value).some((segment) => PROTECTED_SEGMENT.test(segment));
}

function redactText(value: string, home: string): string {
  let result = String(value ?? "").replace(PATH_TOKEN, (token) =>
    isProtectedPathValue(token)
      ? PROTECTED_PATH_PLACEHOLDER
      : HIDDEN_PATH_PLACEHOLDER,
  );
  const trimmedHome = home.replace(/[\\/]+$/, "");
  if (trimmedHome) {
    result = result.replace(new RegExp(escapeRegExp(trimmedHome), "gi"), "~");
  }
  const userName = process.env.USERNAME ?? os.userInfo().username;
  if (userName) result = result.split(userName).join("<用户>");
  return result;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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

function normalizeActive(
  state: ActiveRuntimeSettings,
  home: string,
): RuntimeActiveSummary {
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
    reason: redactText(parsed.data.reason, home),
  };
}

function normalizeCandidate(
  candidate: ProbeCandidate,
  home: string,
): ProbeCandidate | null {
  if (!isWindowsAbsolutePath(candidate.value)) return null;
  if (isProtectedPathValue(candidate.value)) return null;
  const parsed = ProbeCandidateSchema.safeParse({
    ...candidate,
    value: path.normalize(candidate.value),
    note: candidate.note ? redactText(candidate.note, home) : null,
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
  options: HostSettingsOptions = {},
) {
  const home = options.homeDirectory ?? os.homedir();
  const settings = server.registerSettings(runtimeSettingsDefinition);

  server.handle(runtimeDiagnosticsRpc, async () => {
    try {
      return await buildDiagnostics(settings, options, home);
    } catch (error) {
      console.error(
        "terminal-claude settings diagnostics failed",
        redactText(describeError(error), home),
      );
      return RuntimeDiagnosticsSchema.parse({
        expectedRevision: "missing",
        pending: {
          status: "invalid",
          error: "设置状态读取失败。",
          issues: [],
        },
        active: {
          status: "unknown",
          revision: null,
          appliedAt: null,
          reason: "读取生效状态失败。",
        },
        diagnostics: [
          {
            code: "settings.diagnostics.failed",
            severity: "error",
            message: "读取设置诊断失败，请查看 Paseo 插件日志。",
            action: "重试；若持续失败，请在维护窗口重置设置。",
            field: null,
          },
        ],
        generatedAt: new Date().toISOString(),
      });
    }
  });

  server.handle(runtimeCandidatesRpc, async () => {
    try {
      return await buildCandidates(options, home);
    } catch (error) {
      console.error(
        "terminal-claude settings candidate probe failed",
        redactText(describeError(error), home),
      );
      return RuntimeCandidatesSchema.parse({
        candidates: [],
        generatedAt: new Date().toISOString(),
      });
    }
  });

  return { settings };
}

async function buildCandidates(options: HostSettingsOptions, home: string) {
  const probed = await (options.probeCandidates?.() ?? defaultProbeCandidates());
  const candidates = probed
    .map((candidate) => normalizeCandidate(candidate, home))
    .filter((candidate): candidate is ProbeCandidate => candidate !== null);
  return RuntimeCandidatesSchema.parse({
    candidates,
    generatedAt: (options.now?.() ?? new Date()).toISOString(),
  });
}

async function buildDiagnostics(
  settings: SettingsHandle,
  options: HostSettingsOptions,
  home: string,
) {
  const diagnostics: RuntimeDiagnostic[] = [];
  const issues: SettingsFormIssue[] = [];
  let expectedRevision = "missing";
  let pendingValues: RuntimeSettings | null = null;
  let pendingStatus: "ready" | "invalid" | "missing" = "missing";
  let pendingError: string | null = null;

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
        pendingError = "已保存的设置未通过校验。";
        diagnostics.push({
          code: "settings.storage.invalid",
          severity: "error",
          message: "已保存的设置未通过校验，请修正后重新保存。",
          action: "在设置页修正标红的字段，或重置为默认值。",
          field: "settings",
        });
      }
    } else {
      pendingStatus = "invalid";
      pendingError = redactText(read.error, home);
      diagnostics.push({
        code: "settings.storage.invalid",
        severity: "error",
        message: "已保存的设置无法读取。",
        action: "在设置页重置后重新填写。",
        field: "settings",
      });
    }
  } catch (error) {
    pendingStatus = "invalid";
    pendingError = "设置存储读取失败。";
    diagnostics.push({
      code: "settings.read.failed",
      severity: "error",
      message: "设置存储读取失败。",
      action: "重试；若持续失败，请查看 Paseo 插件日志。",
      field: "settings",
    });
    console.error(
      "terminal-claude settings read failed",
      redactText(describeError(error), home),
    );
  }

  if (pendingStatus === "ready" && pendingValues) {
    if (pendingValues.hookPort === null && pendingValues.nativeMcpHttpsPort === null) {
      diagnostics.push({
        code: "settings.ports.empty",
        severity: "info",
        message: "尚未填写回环端口。",
        action: "填写两个不同的回环端口后再应用。",
        field: "hookPort",
      });
    }
    for (const field of ["claudePath", "paseoInstallRoot"] as const) {
      const value = pendingValues[field];
      if (value && pathExists(value) === false) {
        diagnostics.push({
          code: "settings.path.missing",
          severity: "warning",
          message:
            field === "claudePath"
              ? "claudePath 指向的文件不存在。"
              : "paseoInstallRoot 指向的目录不存在。",
          action: "确认路径后重新保存，或从探测候选中选择。",
          field,
        });
      }
    }
    if (
      pendingValues.hookPort !== null &&
      pendingValues.nativeMcpHttpsPort !== null &&
      pendingValues.hookPort === pendingValues.nativeMcpHttpsPort
    ) {
      diagnostics.push({
        code: "settings.ports.equal",
        severity: "error",
        message: "两个端口不能相同。",
        action: "修改 hookPort 或 nativeMcpHttpsPort。",
        field: "nativeMcpHttpsPort",
      });
    }
  }

  let active: RuntimeActiveSummary;
  try {
    active = normalizeActive(
      await (options.readActive?.() ?? defaultReadActive()),
      home,
    );
  } catch (error) {
    active = {
      status: "unknown",
      revision: null,
      appliedAt: null,
      reason: "读取生效状态失败。",
    };
    diagnostics.push({
      code: "settings.active.unknown",
      severity: "warning",
      message: "无法读取当前生效状态。",
      action: "确认维护窗口状态后重试。",
      field: null,
    });
    console.error(
      "terminal-claude active settings read failed",
      redactText(describeError(error), home),
    );
  }

  if (active.status !== "applied") {
    diagnostics.push({
      code: "settings.unapplied",
      severity: "warning",
      message: "保存的设置尚未生效。",
      action: "按维护指引结束或归档受管会话，再由维护工具应用。",
      field: null,
    });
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
