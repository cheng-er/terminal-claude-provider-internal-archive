import { defineRpc, defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RUNTIME_SETTINGS_ID = "runtime";
export const RUNTIME_SETTINGS_VERSION = 1;

export const RUNTIME_SETTING_FIELDS = [
  "claudePath",
  "claudeMinVersion",
  "paseoInstallRoot",
  "hookPort",
  "nativeMcpHttpsPort",
  "hiddenTerminal",
] as const;

export type RuntimeSettingField = (typeof RUNTIME_SETTING_FIELDS)[number];
export type SettingsFormField = RuntimeSettingField | "settings";

export const RUNTIME_SETTING_LABELS: Record<RuntimeSettingField, string> = {
  claudePath: "Claude 可执行文件",
  claudeMinVersion: "最低 Claude 版本",
  paseoInstallRoot: "Paseo 安装根",
  hookPort: "私有 hook 端口",
  nativeMcpHttpsPort: "原生 MCP HTTPS 端口",
  hiddenTerminal: "终端显示方式",
};

export const EMPTY_RUNTIME_SETTINGS = {
  claudePath: null,
  claudeMinVersion: null,
  paseoInstallRoot: null,
  hookPort: null,
  nativeMcpHttpsPort: null,
  hiddenTerminal: null,
} as const;

const LoopbackPortSchema = z.number().int().min(1).max(65535);
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
export function isWindowsAbsolutePath(value: string): boolean {
  if (!value || CONTROL_CHARACTERS.test(value)) return false;
  const normalized = value.replace(/\//g, "\\");
  if (normalized.startsWith("\\\\?\\") || normalized.startsWith("\\\\.\\")) {
    return false;
  }
  if (/^[A-Za-z]:\\/.test(normalized)) return true;
  if (/^\\\\[^\\]+\\[^\\]+/.test(normalized)) return true;
  return false;
}
const SettingsPathSchema = z
  .string()
  .max(4096)
  .refine(
    (value) => !CONTROL_CHARACTERS.test(value),
    "路径不能包含 NUL 或控制字符",
  )
  .transform((value) => value.trim())
  .refine((value) => value.length > 0, "路径不能为空")
  .refine(
    isWindowsAbsolutePath,
    "必须是绝对路径，且不能包含 NUL、控制字符或设备路径前缀",
  );
const ClaudeVersionSchema = z
  .string()
  .trim()
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);

export const RuntimeSettingsSchema = z
  .strictObject({
    claudePath: SettingsPathSchema.nullable().default(null),
    claudeMinVersion: ClaudeVersionSchema.nullable().default(null),
    paseoInstallRoot: SettingsPathSchema.nullable().default(null),
    hookPort: LoopbackPortSchema.nullable().default(null),
    nativeMcpHttpsPort: LoopbackPortSchema.nullable().default(null),
    hiddenTerminal: z.boolean().nullable().default(null),
  })
  .superRefine((values, context) => {
    if (
      values.hookPort !== null &&
      values.nativeMcpHttpsPort !== null &&
      values.hookPort === values.nativeMcpHttpsPort
    ) {
      context.addIssue({
        code: "custom",
        path: ["nativeMcpHttpsPort"],
        message: "hookPort 与 nativeMcpHttpsPort 不能相同",
      });
    }
  });

export type RuntimeSettings = z.infer<typeof RuntimeSettingsSchema>;
export type RuntimeSettingsInput = z.input<typeof RuntimeSettingsSchema>;

export const SettingsFormIssueSchema = z.strictObject({
  field: z.enum([...RUNTIME_SETTING_FIELDS, "settings"]),
  message: z.string().min(1),
});
export type SettingsFormIssue = z.infer<typeof SettingsFormIssueSchema>;

export const RuntimeDiagnosticSchema = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9._-]*$/),
  severity: z.enum(["info", "warning", "error"]),
  message: z.string().min(1),
  action: z.string().min(1).nullable().default(null),
  field: z.enum([...RUNTIME_SETTING_FIELDS, "settings"]).nullable().default(null),
});

export const ProbeCandidateSchema = z.strictObject({
  field: z.enum(["claudePath", "paseoInstallRoot"]),
  value: z.string().min(1),
  source: z.enum(["path", "env", "default", "registered"]),
  exists: z.boolean().nullable().default(null),
  note: z.string().min(1).nullable().default(null),
});
export type ProbeCandidate = z.infer<typeof ProbeCandidateSchema>;
export type RuntimeDiagnostic = z.infer<typeof RuntimeDiagnosticSchema>;

export const ActiveRuntimeSettingsSchema = z.discriminatedUnion("status", [
  z.strictObject({
    status: z.literal("applied"),
    revision: z.string().min(1),
    values: RuntimeSettingsSchema,
    appliedAt: z.string().min(1).nullable().default(null),
  }),
  z.strictObject({
    status: z.literal("unapplied"),
    revision: z.string().min(1).nullable().default(null),
    reason: z.string().min(1),
  }),
  z.strictObject({
    status: z.literal("unknown"),
    revision: z.string().min(1).nullable().default(null),
    reason: z.string().min(1),
  }),
]);

export type ActiveRuntimeSettings = z.infer<typeof ActiveRuntimeSettingsSchema>;

// Diagnostics responses never carry raw setting values. The settings page
// reads user-entered values through the settings read RPC; applied values are
// wired in T3, so only status/revision/timestamps are summarized here.
// Auto-probed install candidates are class-3 data for the user to pick; they
// live in their own read-only RPC so diagnostics never has to carry paths.
export const RuntimeActiveSummarySchema = z.strictObject({
  status: z.enum(["applied", "unapplied", "unknown"]),
  revision: z.string().min(1).nullable().default(null),
  appliedAt: z.string().min(1).nullable().default(null),
  reason: z.string().min(1).nullable().default(null),
});
export type RuntimeActiveSummary = z.infer<typeof RuntimeActiveSummarySchema>;

export const RuntimeDiagnosticsSchema = z.strictObject({
  expectedRevision: z.string().min(1),
  pending: z.strictObject({
    status: z.enum(["ready", "invalid", "missing"]),
    error: z.string().min(1).nullable(),
    issues: z.array(SettingsFormIssueSchema),
  }),
  active: RuntimeActiveSummarySchema,
  diagnostics: z.array(RuntimeDiagnosticSchema),
  generatedAt: z.string().min(1),
});

export type RuntimeDiagnostics = z.infer<typeof RuntimeDiagnosticsSchema>;

export const RuntimeCandidatesSchema = z.strictObject({
  candidates: z.array(ProbeCandidateSchema),
  generatedAt: z.string().min(1),
});

export type RuntimeCandidates = z.infer<typeof RuntimeCandidatesSchema>;

export const runtimeSettingsDefinition = defineSettings({
  id: RUNTIME_SETTINGS_ID,
  scope: "host",
  version: RUNTIME_SETTINGS_VERSION,
  schema: RuntimeSettingsSchema,
});

export const runtimeSettingsRpc = settingsRpc(RUNTIME_SETTINGS_ID);

export const runtimeDiagnosticsRpc = defineRpc({
  name: `settings.${RUNTIME_SETTINGS_ID}.diagnostics`,
  input: z.object({}),
  output: RuntimeDiagnosticsSchema,
});

export const runtimeCandidatesRpc = defineRpc({
  name: `settings.${RUNTIME_SETTINGS_ID}.candidates`,
  input: z.object({}),
  output: RuntimeCandidatesSchema,
});

export type SettingsWriteResult =
  | { status: "saved"; revision: string; values: unknown }
  | { status: "conflict"; error: string }
  | { status: "invalid"; error: string };

export type SettingsWriteRpc = (input: {
  revision: string;
  values: unknown;
}) => Promise<SettingsWriteResult>;

export type SettingsResetRpc = (input: {
  revision: string;
}) => Promise<SettingsWriteResult>;

export type SettingsParseResult =
  | { ok: true; values: RuntimeSettings }
  | { ok: false; issues: SettingsFormIssue[] };

export function safeParseRuntimeSettings(values: unknown): SettingsParseResult {
  const parsed = RuntimeSettingsSchema.safeParse(values ?? {});
  if (parsed.success) return { ok: true, values: parsed.data };
  const issues = parsed.error.issues.map((issue) => {
    const first = issue.path[0];
    const field = RUNTIME_SETTING_FIELDS.includes(first as RuntimeSettingField)
      ? (first as RuntimeSettingField)
      : "settings";
    return { field, message: issue.message };
  });
  return { ok: false, issues };
}

export function withRuntimeDefaults(
  values: RuntimeSettingsInput | null | undefined,
): RuntimeSettings {
  const parsed = RuntimeSettingsSchema.safeParse(values ?? {});
  if (parsed.success) return parsed.data;
  return {
    claudePath: values?.claudePath ?? null,
    claudeMinVersion: values?.claudeMinVersion ?? null,
    paseoInstallRoot: values?.paseoInstallRoot ?? null,
    hookPort: values?.hookPort ?? null,
    nativeMcpHttpsPort: values?.nativeMcpHttpsPort ?? null,
    hiddenTerminal: values?.hiddenTerminal ?? null,
  };
}

export type SettingsRowState = "unchanged" | "pending" | "active-only";

export type SettingsRow = {
  field: RuntimeSettingField;
  label: string;
  pending: string;
  active: string;
  changed: boolean;
  state: SettingsRowState;
};

export function displaySettingValue(
  field: RuntimeSettingField,
  value: RuntimeSettings[RuntimeSettingField] | undefined,
): string {
  if (value === null || value === undefined) return "未设置";
  if (field === "hiddenTerminal") return value ? "隐藏终端" : "受管可见终端";
  return String(value);
}

export function buildSettingsRows(
  pending: RuntimeSettings | null,
  active: RuntimeSettings | null,
): SettingsRow[] {
  return RUNTIME_SETTING_FIELDS.map((field) => {
    const pendingValue = pending ? pending[field] : null;
    const activeValue = active ? active[field] : null;
    const changed = JSON.stringify(pendingValue) !== JSON.stringify(activeValue);
    const state: SettingsRowState =
      pendingValue === null && activeValue !== null
        ? "active-only"
        : changed
          ? "pending"
          : "unchanged";
    return {
      field,
      label: RUNTIME_SETTING_LABELS[field],
      pending: displaySettingValue(field, pendingValue),
      active: displaySettingValue(field, activeValue),
      changed,
      state,
    };
  });
}

export function staleRevisionNotice(): string {
  return "设置已在其他客户端更新。请刷新后重试，当前草稿不会覆盖新保存的值。";
}

export type SettingsSaveOutcome =
  | {
      kind: "saved";
      revision: string;
      values: RuntimeSettings;
      message: string;
    }
  | { kind: "conflict"; message: string; requiresReload: true }
  | { kind: "invalid"; message: string; issues: SettingsFormIssue[] };

export function describeSaveResult(result: SettingsWriteResult): SettingsSaveOutcome {
  if (result.status === "saved") {
    const parsed = safeParseRuntimeSettings(result.values);
    if (parsed.ok) {
      return {
        kind: "saved",
        revision: result.revision,
        values: parsed.values,
        message: "设置已保存为待应用。维护窗口应用后才会影响受管会话。",
      };
    }
    return {
      kind: "invalid",
      message: "宿主返回的设置值无法识别。",
      issues: parsed.issues,
    };
  }
  if (result.status === "conflict") {
    return { kind: "conflict", message: staleRevisionNotice(), requiresReload: true };
  }
  return { kind: "invalid", message: result.error, issues: [] };
}

export async function saveRuntimeSettings(
  rpc: { write: SettingsWriteRpc },
  draft: unknown,
  revision: string,
): Promise<SettingsSaveOutcome> {
  const parsed = safeParseRuntimeSettings(draft);
  if (!parsed.ok) {
    return { kind: "invalid", message: "请先修正表单中的错误。", issues: parsed.issues };
  }
  try {
    return describeSaveResult(
      await rpc.write({ revision, values: parsed.values }),
    );
  } catch (error) {
    return {
      kind: "invalid",
      message: error instanceof Error ? error.message : String(error),
      issues: [],
    };
  }
}

export async function resetRuntimeSettings(
  rpc: { reset: SettingsResetRpc },
  revision: string,
): Promise<SettingsSaveOutcome> {
  try {
    return describeSaveResult(await rpc.reset({ revision }));
  } catch (error) {
    return {
      kind: "invalid",
      message: error instanceof Error ? error.message : String(error),
      issues: [],
    };
  }
}
