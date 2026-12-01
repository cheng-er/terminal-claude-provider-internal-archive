import {useCallback} from "react";
import {useRpc} from "@getpaseo/plugin/client";
import {z} from "zod";

const code = z.enum([
  "PASEO_UNTESTED", "CLAUDE_UNUSABLE", "SERVICE_DOWN", "SERVICE_STATUS_UNAVAILABLE", "PROVIDER_UNAVAILABLE",
  "VERSION_UNAVAILABLE", "TRUSTED_ROOTS_UNAVAILABLE", "TERMINAL_CHAT_RUNTIME_INVALID", "TERMINAL_CHAT_REGISTRY_MISSING",
  "TERMINAL_CHAT_ARTIFACT_MISSING", "settings.storage.invalid", "settings.read.failed", "settings.ports.empty",
  "settings.path.missing", "settings.active.unknown", "settings.unapplied", "settings.diagnostics.failed", "settings.probe.failed",
  "MISSING_CAPABILITY", "MISSING_STATUS_METHOD", "WRONG_IDENTITY", "UNKNOWN_ABI", "no_server_info", "host_unreachable",
  "REVIEWED_HOST_UNKNOWN", "REVIEWED_HOST_BUILD_MISMATCH", "REVIEWED_HOST_REGISTRY_INVALID", "CLI_PIN_FILE_CHANGED",
  "COORDINATOR_HANDOFF_TIMEOUT", "COORDINATOR_PROTOCOL_INCOMPATIBLE", "ARCHIVE_IN_PROGRESS", "SESSIONS_UNAVAILABLE",
  "NOT_FAILED", "HAS_CHILD_SESSIONS", "DIRECT_MCP_BRIDGE_CLOSE_FAILED", "DIRECT_MCP_EXIT_UNCONFIRMED",
  "DIRECT_MCP_COORDINATOR_NOT_READY", "NATIVE_RUN_SEND_UNRESOLVED", "MCP_UPSTREAM_TIMEOUT", "MANAGED_STOP_IDENTITY_UNAVAILABLE",
  "STEER_UNAVAILABLE", "PromptNotSent", "SESSION_RUNNING", "PROCESS_ALIVE_OR_UNCONFIRMED", "SESSION_START_FAILED",
  "DELIVERY_UNCONFIRMED", "SERVICE_RUNNING_GLOBAL_LEDGER", "LEGACY_TAKEOVER_PENDING", "NEEDS_MANUAL_REVIEW",
  "STALE_PREVIEW", "SELECTION_INVALID", "LOCK_BUSY", "SERVICE_STATE_CHANGED", "RUN_PROCESS_ALIVE", "STATE_DRIFT",
  "BACKUP_FAILED", "APPLY_FAILED", "COMMIT_UNAVAILABLE", "INSTALL_TIME_UNAVAILABLE", "ROLLBACK_UNDETERMINED",
  "CHANGE_RECORD_UNAVAILABLE", "BACKUP_RECORDS_UNAVAILABLE", "HISTORY_UNAVAILABLE", "ROLLBACK_UNAVAILABLE",
  "HOT_UPDATE_LOCKED", "HOT_UPDATE_LOCK_LOST", "PLUGIN_BUSY", "PASEO_UPDATE_FAILED", "PASEO_UPDATE_UNCONFIRMED",
  "HOT_UPDATE_INTERRUPTED", "TYPE", "PROBE_FAILED", "unknown", "OTHER", "CHECK_TIMEOUT", "CATALOG_FALLBACK",
  "SAMPLE_EXPIRED", "CURRENT_ALREADY_TARGET", "HISTORY_TARGET_MISMATCH", "BACKUP_UNAVAILABLE", "BACKUP_RECORD_INVALID",
]);
const instant = z.number().int().min(0).max(8640000000000000);
const count = z.number().int().min(0).max(1000000).nullable();
const version = z.string().max(23).regex(/^\d{1,5}(?:\.\d{1,5}){2,3}$/)
  .refine(value => value.split(".").every(part => !/^0\d+$/.test(part) && Number(part) <= 65535)).nullable();
const commit = z.string().length(40).regex(/^[a-f0-9]{40}$/).nullable();
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const check = z.strictObject({
  state: z.enum(["pass", "degraded", "blocked", "unverified"]),
  source: z.enum(["rpc", "qualification", "pe", "settings", "session", "catalog", "delivery", "none"]),
  checkedAt: instant.nullable(), code: code.nullable(),
}).refine(value => value.source === "none"
  ? value.state === "unverified" && value.checkedAt === null
  : value.checkedAt !== null && (value.state !== "pass" || value.code === null));
const checks = z.strictObject({
  admin_rpc: check, runtime_host: check, claude_version: check, sessions_read: check,
  models: check, terminal_session: check, message_delivery: check,
});
const paseo = z.strictObject({
  runningVersion: version, installedVersion: version, displayTested: z.boolean().nullable(),
  deployment: z.enum(["approved", "blocked", "unverified"]), deploymentCode: code.nullable(),
});
const compatibility = z.strictObject({schemaVersion: z.literal(1), checkedAt: instant, paseo, checks});
const rollbackState = z.enum(["candidate", "already_target", "offline_only", "unavailable", "unknown"]);
const cleanupOutcome = z.enum(["done", "partial", "unknown"]);
const staticField = z.enum(["claudePath", "claudeMinVersion", "paseoInstallRoot", "hookPort", "hiddenTerminal"]);
const unique = <T,>(values: T[]) => new Set(values).size === values.length;
const summary = z.strictObject({
  schemaVersion: z.literal(1), createdAt: instant, plugin: z.strictObject({version, commit}), paseo,
  claude: z.strictObject({version, usable: z.boolean().nullable()}),
  service: z.strictObject({state: z.enum(["running", "stopped", "unknown"])}),
  settings: z.strictObject({
    state: z.enum(["applied", "unapplied", "unknown"]), idleCloseTerminal: z.boolean().nullable(),
    changedFields: z.array(staticField).max(5).refine(unique),
  }),
  counts: z.strictObject({sessionsRunning: count, cleanupCleanable: count, cleanupBlocked: count}),
  recovery: z.strictObject({hotRollback: rollbackState, lastCleanup: cleanupOutcome}), checks,
  recentCodes: z.array(code).max(16).refine(unique),
});
const rollback = z.strictObject({
  schemaVersion: z.literal(1), checkedAt: instant, currentCommit: commit, targetCommit: commit,
  state: rollbackState, source: z.enum(["hot_history", "offline_transaction", "none"]), code: code.nullable(),
}).refine(value => value.state !== "candidate" || (value.source === "hot_history" &&
  value.currentCommit !== null && value.targetCommit !== null && value.currentCommit !== value.targetCommit));
const backup = z.strictObject({
  schemaVersion: z.literal(1), id, status: z.enum(["metadata_verified", "unavailable", "invalid"]),
  completedAt: instant.nullable(), outcome: cleanupOutcome, cleanedCount: count, updateCount: count, deleteCount: count,
  code: code.nullable(),
});
const diagnostic = z.union([
  z.strictObject({code: z.literal("TYPE"), message: z.literal("Invalid input")}),
  z.strictObject({code: z.literal("PROBE_FAILED"), message: z.literal("Probe failed")}),
  z.strictObject({code: z.literal("unknown"), message: z.literal("Unknown error")}),
]);
const errorEnvelope = z.strictObject({ok: z.literal(false), error: diagnostic});
const empty = z.strictObject({});
const wire = z.unknown();
const envelope = z.discriminatedUnion("ok", [z.strictObject({ok: z.literal(true), data: wire}), errorEnvelope]);
const invalid = {ok: false, issue: "invalid"} as const;
const unavailable = {ok: false, issue: "unavailable"} as const;
const timeout = {ok: false, issue: "timeout"} as const;
const expired = Symbol();

export type CompatibilityData = z.infer<typeof compatibility>;
export type DiagnosticSummary = z.infer<typeof summary>;
export type RollbackPreview = z.infer<typeof rollback>;
export type CleanupBackupPreview = z.infer<typeof backup>;
export type ExperienceFailure = typeof invalid | typeof unavailable | typeof timeout |
  {ok: false; issue: "server"; code: z.infer<typeof diagnostic>["code"]};
export type ExperienceResult<T> = {ok: true; data: T} | ExperienceFailure;

function summaryText(data: DiagnosticSummary): string | null {
  const text = JSON.stringify(data, null, 2);
  return /^[\x00-\x7f]*$/.test(text) && text.length <= 8 * 1024 ? text : null;
}

export function serializeSummary(value: unknown): string | null {
  const parsed = summary.safeParse(value);
  return parsed.success ? summaryText(parsed.data) : null;
}

function makeRoute<I extends z.ZodType, O extends z.ZodType>(name: string, input: I, data: O,
  accept?: (value: z.output<O>, request: z.output<I>) => boolean) {
  return {contract: {name, input: wire, output: wire}, input, data, accept};
}

const compatibilityRoute = makeRoute("compatibility.v1", z.strictObject({refresh: z.boolean().optional()}), compatibility);
const summaryRoute = makeRoute("diagnostics.summary.v1", empty, summary, value => summaryText(value) !== null);
const rollbackRoute = makeRoute("versions.rollback-preview.v1", empty, rollback);
const backupRoute = makeRoute("cleanup.backup-preview.v1", z.strictObject({id}), backup, (value, request) => value.id === request.id);

function useExperienceRoute<I extends z.ZodType, O extends z.ZodType>(route: ReturnType<typeof makeRoute<I, O>>) {
  const invoke = useRpc(route.contract);
  return useCallback(async (request: z.input<I>): Promise<ExperienceResult<z.output<O>>> => {
    const input = route.input.safeParse(request);
    if (!input.success) return invalid;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const budget = new Promise<symbol>(resolve => { timer = setTimeout(() => resolve(expired), 5000); });
      const raw = await Promise.race([invoke(input.data), budget]);
      if (raw === expired) return timeout;
      const result = envelope.safeParse(raw);
      if (!result.success) return invalid;
      const value = result.data;
      if (!value.ok) return {ok: false, issue: "server", code: value.error.code};
      const parsed = route.data.safeParse(value.data);
      if (!parsed.success || route.accept && !route.accept(parsed.data, input.data)) return invalid;
      return {ok: true, data: parsed.data};
    } catch { return unavailable; }
    finally { clearTimeout(timer); }
  }, [invoke, route]);
}

export const useCompatibility = () => useExperienceRoute(compatibilityRoute);
export const useDiagnosticSummary = () => useExperienceRoute(summaryRoute);
export const useRollbackPreview = () => useExperienceRoute(rollbackRoute);
export const useBackupPreview = () => useExperienceRoute(backupRoute);
