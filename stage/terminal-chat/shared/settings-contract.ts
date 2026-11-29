import { defineRpc, defineSettings, settingsRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const RUNTIME_SETTINGS_ID = "runtime";
export const RUNTIME_SETTINGS_VERSION = 1;

export const RUNTIME_STATIC_SETTING_FIELDS = [
  "claudePath",
  "claudeMinVersion",
  "paseoInstallRoot",
  "hookPort",
  "hiddenTerminal",
] as const;
export const RUNTIME_SETTING_FIELDS = [...RUNTIME_STATIC_SETTING_FIELDS, "idleCloseTerminal"] as const;

export type RuntimeSettingField = (typeof RUNTIME_SETTING_FIELDS)[number];
export type SettingsFormField = RuntimeSettingField | "settings";

export const RUNTIME_SETTING_LABELS: Record<RuntimeSettingField, string> = {
  claudePath: "Claude 程序位置",
  claudeMinVersion: "最低 Claude 版本",
  paseoInstallRoot: "Paseo 安装位置",
  hookPort: "内部通信端口",
  hiddenTerminal: "在后台隐藏终端窗口",
  idleCloseTerminal: "空闲 1 小时后自动关闭后台终端",
};

export const EMPTY_RUNTIME_SETTINGS = {
  claudePath: null,
  claudeMinVersion: null,
  paseoInstallRoot: null,
  hookPort: null,
  nativeMcpHttpsPort: null,
  hiddenTerminal: null,
  idleCloseTerminal: null,
} as const;

const LoopbackPortSchema = z.number().int().min(1).max(65535);
const CONTROL_CHARACTERS = /\p{Cc}/u;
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
    idleCloseTerminal: z.boolean().nullable().default(null),
  });

export type RuntimeSettings = z.infer<typeof RuntimeSettingsSchema>;
export type RuntimeSettingsInput = z.input<typeof RuntimeSettingsSchema>;

export const SettingsFormIssueSchema = z.strictObject({
  field: z.enum([...RUNTIME_SETTING_FIELDS, "settings"]),
  message: z.string().min(1),
});
export type SettingsFormIssue = z.infer<typeof SettingsFormIssueSchema>;

export const RUNTIME_UNAPPLIED_REASON = "需要通过部署工具重新应用。";
export const RUNTIME_DIAGNOSTIC_HINTS = {
  "settings.storage.invalid": "保存的设置读不出来了，请点「恢复默认」后重新填写。",
  "settings.read.failed": "暂时读不到保存的设置，请点「刷新」重试。",
  "settings.ports.empty": "端口号不对，请填 1 到 65535 之间的数字，或者留空让它自动分配。",
  "settings.path.missing": "这个位置上找不到文件，请确认后重新保存，或点「自动查找」。",
  "settings.active.unknown": "暂时看不出设置有没有生效，请稍后点「刷新」。",
  "settings.unapplied": RUNTIME_UNAPPLIED_REASON,
  "settings.diagnostics.failed": "暂时读不到设置状态，请稍后点「刷新」。",
  "settings.probe.failed": "自动查找失败，请手动填写。",
} as const;

export type RuntimeDiagnosticCode = keyof typeof RUNTIME_DIAGNOSTIC_HINTS;
const RUNTIME_DIAGNOSTIC_CODES = Object.keys(
  RUNTIME_DIAGNOSTIC_HINTS,
) as [RuntimeDiagnosticCode, ...RuntimeDiagnosticCode[]];

export const RUNTIME_DIAGNOSTIC_SEVERITY: Record<
  RuntimeDiagnosticCode,
  "info" | "warning" | "error"
> = {
  "settings.storage.invalid": "error",
  "settings.read.failed": "error",
  "settings.ports.empty": "warning",
  "settings.path.missing": "warning",
  "settings.active.unknown": "warning",
  "settings.unapplied": "info",
  "settings.diagnostics.failed": "error",
  "settings.probe.failed": "warning",
};

export const RuntimeDiagnosticCodeSchema = z.enum(RUNTIME_DIAGNOSTIC_CODES);

export const RuntimeDiagnosticSchema = z
  .strictObject({
    code: RuntimeDiagnosticCodeSchema,
    field: z.enum([...RUNTIME_SETTING_FIELDS, "settings"]).nullable().default(null),
    hint: z.string().min(1),
  })
  .superRefine((value, context) => {
    if (value.hint !== RUNTIME_DIAGNOSTIC_HINTS[value.code]) {
      context.addIssue({
        code: "custom",
        path: ["hint"],
        message: "诊断提示必须来自固定错误码表",
      });
    }
  });

export function runtimeDiagnostic(
  code: RuntimeDiagnosticCode,
  field: SettingsFormField | null = null,
): RuntimeDiagnostic {
  return { code, field, hint: RUNTIME_DIAGNOSTIC_HINTS[code] };
}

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
    changedFields: z.array(z.enum(RUNTIME_SETTING_FIELDS)).default([]),
  }),
  z.strictObject({
    status: z.literal("unknown"),
    revision: z.string().min(1).nullable().default(null),
    reason: z.string().min(1),
  }),
]);

export type ActiveRuntimeSettings = z.input<typeof ActiveRuntimeSettingsSchema>;


export const RuntimeActiveSummarySchema = z.strictObject({
  status: z.enum(["applied", "unapplied", "unknown"]),
  revision: z.string().min(1).nullable().default(null),
  appliedAt: z.string().min(1).nullable().default(null),
  reason: z.string().min(1).nullable().default(null),
  changedFields: z.array(z.enum(RUNTIME_SETTING_FIELDS)).default([]),
  hiddenTerminal: z.boolean().nullable().default(null),
});
export type RuntimeActiveSummary = z.infer<typeof RuntimeActiveSummarySchema>;

export const RuntimeDiagnosticsSchema = z.strictObject({
  expectedRevision: z.string().min(1),
  pending: z.strictObject({
    status: z.enum(["ready", "invalid", "missing"]),
    error: RuntimeDiagnosticCodeSchema.nullable(),
    issues: z.array(SettingsFormIssueSchema),
  }),
  active: RuntimeActiveSummarySchema,
  diagnostics: z.array(RuntimeDiagnosticSchema),
  generatedAt: z.string().min(1),
});

export type RuntimeDiagnostics = z.infer<typeof RuntimeDiagnosticsSchema>;

export const RuntimeCandidatesStatusSchema = z.enum([
  "ok",
  "none",
  "probe_failed",
]);
export type RuntimeCandidatesStatus = z.infer<
  typeof RuntimeCandidatesStatusSchema
>;

export const RuntimeCandidatesSchema = z.strictObject({
  status: RuntimeCandidatesStatusSchema,
  candidates: z.array(ProbeCandidateSchema),
  generatedAt: z.string().min(1),
});

export type RuntimeCandidates = z.infer<typeof RuntimeCandidatesSchema>;

export function candidateStatusMessage(
  status: RuntimeCandidatesStatus,
): string | null {
  if (status === "probe_failed") {
    return RUNTIME_DIAGNOSTIC_HINTS["settings.probe.failed"];
  }
  if (status === "none") return "没有找到 Claude，请手动填写。";
  return null;
}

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

function issueMessage(field: SettingsFormField): string {
  switch (field) {
    case "claudePath":
    case "paseoInstallRoot":
      return "请填写完整的位置，例如 C:\Program Files\…";
    case "claudeMinVersion":
      return "版本号的格式像 2.1.0 这样。";
    case "hookPort":
      return "端口号要填 1 到 65535 之间的整数。";
    case "hiddenTerminal":
    case "idleCloseTerminal":
      return "请选择开或关。";
    default:
      return "设置值无效。";
  }
}

export function safeParseRuntimeSettings(values: unknown): SettingsParseResult {
  const parsed = RuntimeSettingsSchema.safeParse(values ?? {});
  if (parsed.success) return { ok: true, values: parsed.data };
  const issues = parsed.error.issues.map((issue) => {
    const first = issue.path[0];
    const field = RUNTIME_SETTING_FIELDS.includes(first as RuntimeSettingField)
      ? (first as RuntimeSettingField)
      : "settings";
    return { field, message: issueMessage(field) };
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
    idleCloseTerminal: values?.idleCloseTerminal ?? null,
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
  if (field === "hiddenTerminal") return value ? "隐藏" : "显示";
  if (field === "idleCloseTerminal") return value ? "开启" : "关闭";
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

const SAVE_FAILED = "保存没成功，请点「刷新」后再试一次。";

export function staleRevisionNotice(): string {
  return "设置刚在别处改过了，请点「刷新」后再改，这次的修改不会覆盖它。";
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

export function describeSaveResult(
  result: SettingsWriteResult,
  message = "已保存到宿主配置。" + RUNTIME_UNAPPLIED_REASON,
): SettingsSaveOutcome {
  if (result.status === "saved") {
    const parsed = safeParseRuntimeSettings(result.values);
    if (parsed.ok) {
      return {
        kind: "saved",
        revision: result.revision,
        values: parsed.values,
        message,
      };
    }
    return {
      kind: "invalid",
      message: "保存结果读不懂，请点「刷新」看看现在的设置。",
      issues: parsed.issues,
    };
  }
  if (result.status === "conflict") {
    return { kind: "conflict", message: staleRevisionNotice(), requiresReload: true };
  }
  return { kind: "invalid", message: SAVE_FAILED, issues: [] };
}

export async function saveRuntimeSettings(
  rpc: { write: SettingsWriteRpc },
  draft: unknown,
  revision: string,
): Promise<SettingsSaveOutcome> {
  const parsed = safeParseRuntimeSettings(draft);
  if (!parsed.ok) {
    return { kind: "invalid", message: "有几项填得不对，请先改好。", issues: parsed.issues };
  }
  try {
    return describeSaveResult(
      await rpc.write({ revision, values: parsed.values }),
    );
  } catch {
    return { kind: "invalid", message: SAVE_FAILED, issues: [] };
  }
}

export async function resetRuntimeSettings(
  rpc: { reset: SettingsResetRpc },
  revision: string,
): Promise<SettingsSaveOutcome> {
  try {
    return describeSaveResult(await rpc.reset({ revision }), "已清空宿主保存的自定义设置（当前仍沿用运行配置）。");
  } catch {
    return { kind: "invalid", message: SAVE_FAILED, issues: [] };
  }
}
