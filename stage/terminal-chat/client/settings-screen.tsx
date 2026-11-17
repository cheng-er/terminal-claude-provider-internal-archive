import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { useRpc } from "@getpaseo/plugin/client";
import {
  EMPTY_RUNTIME_SETTINGS,
  RUNTIME_DIAGNOSTIC_SEVERITY,
  RUNTIME_SETTING_FIELDS,
  RUNTIME_SETTING_LABELS,
  buildSettingsRows,
  candidateStatusMessage,
  resetRuntimeSettings,
  runtimeCandidatesRpc,
  runtimeDiagnosticsRpc,
  runtimeSettingsRpc,
  safeParseRuntimeSettings,
  saveRuntimeSettings,
  withRuntimeDefaults,
  type ProbeCandidate,
  type RuntimeCandidatesStatus,
  type RuntimeDiagnostics,
  type RuntimeSettingField,
  type RuntimeSettingsInput,
  type SettingsFormIssue,
} from "../shared/settings-contract";

export const TERMINAL_CLAUDE_SETTINGS_SCREEN_ID = "terminal-claude-settings";

type Notice = { kind: "info" | "success" | "error"; text: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function SettingsScreen({ theme, layout }: PluginScreenProps) {
  const read = useRpc(runtimeSettingsRpc.read);
  const write = useRpc(runtimeSettingsRpc.write);
  const reset = useRpc(runtimeSettingsRpc.reset);
  const loadDiagnostics = useRpc(runtimeDiagnosticsRpc);
  const loadCandidates = useRpc(runtimeCandidatesRpc);

  const [draft, setDraft] = useState<RuntimeSettingsInput>({
    ...EMPTY_RUNTIME_SETTINGS,
  });
  const [revision, setRevision] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<RuntimeDiagnostics | null>(null);
  const [candidates, setCandidates] = useState<ProbeCandidate[]>([]);
  const [candidateStatus, setCandidateStatus] =
    useState<RuntimeCandidatesStatus | null>(null);
  const [issues, setIssues] = useState<SettingsFormIssue[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);

  const refreshDiagnostics = useCallback(async () => {
    try {
      const [nextDiagnostics, nextCandidates] = await Promise.all([
        loadDiagnostics({}),
        loadCandidates({}),
      ]);
      setDiagnostics(nextDiagnostics);
      setCandidates(nextCandidates.candidates);
      setCandidateStatus(nextCandidates.status);
    } catch (error) {
      setNotice({ kind: "error", text: messageOf(error) });
    }
  }, [loadDiagnostics, loadCandidates]);

  const reload = useCallback(async () => {
    setBusy(true);
    try {
      const result = await read({});
      if (result.status === "ready") {
        const parsed = safeParseRuntimeSettings(result.values);
        if (parsed.ok) {
          setDraft(parsed.values);
          setIssues([]);
        } else {
          setIssues(parsed.issues);
        }
        setRevision(result.revision);
        setNotice(null);
      } else {
        setRevision(result.revision);
        setNotice({ kind: "error", text: result.error });
      }
      setStale(false);
      await refreshDiagnostics();
    } catch (error) {
      setNotice({ kind: "error", text: messageOf(error) });
    } finally {
      setBusy(false);
    }
  }, [read, refreshDiagnostics]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const rows = useMemo(
    () => buildSettingsRows(withRuntimeDefaults(draft), null),
    [draft],
  );

  const styles = useMemo(
    () => ({
      screen: {
        flex: 1,
        backgroundColor: theme.colors.surface0,
      },
      content: {
        padding: layout.compact ? 16 : 24,
        gap: layout.compact ? 12 : 16,
      },
      title: {
        color: theme.colors.foreground,
        fontSize: layout.compact ? 20 : 24,
        fontWeight: "600" as const,
      },
      sectionTitle: {
        color: theme.colors.foreground,
        fontSize: layout.compact ? 15 : 16,
        fontWeight: "600" as const,
      },
      label: {
        color: theme.colors.foreground,
        fontSize: 13,
        fontWeight: "500" as const,
      },
      muted: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
      },
      error: {
        color: theme.colors.destructive,
        fontSize: 12,
      },
      input: {
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface2,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
      },
      card: {
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 10,
        padding: layout.compact ? 10 : 14,
        gap: 10,
      },
      row: {
        flexDirection: "row" as const,
        justifyContent: "space-between" as const,
        gap: 12,
        paddingVertical: 4,
        borderBottomColor: theme.colors.border,
        borderBottomWidth: 1,
      },
      rowValue: {
        color: theme.colors.foreground,
        fontSize: 12,
        flexShrink: 1,
        textAlign: "right" as const,
      },
      button: {
        backgroundColor: theme.colors.accent,
        borderRadius: 8,
        paddingHorizontal: 14,
        paddingVertical: 10,
      },
      buttonDisabled: {
        opacity: 0.5,
      },
      buttonText: {
        color: theme.colors.accentForeground,
        fontSize: 13,
        fontWeight: "600" as const,
        textAlign: "center" as const,
      },
      secondaryButton: {
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 8,
        paddingHorizontal: 14,
        paddingVertical: 10,
      },
      secondaryButtonText: {
        color: theme.colors.foreground,
        fontSize: 13,
        textAlign: "center" as const,
      },
      banner: {
        borderRadius: 8,
        padding: 10,
        backgroundColor: theme.colors.surface2,
        borderColor: theme.colors.destructive,
        borderWidth: 1,
        gap: 6,
      },
      actions: {
        flexDirection: "row" as const,
        flexWrap: "wrap" as const,
        gap: 10,
      },
    }),
    [theme, layout.compact],
  );

  function updateField(field: RuntimeSettingField, value: string | number | boolean | null) {
    setDraft((current) => ({ ...current, [field]: value }));
    setNotice(null);
  }

  function fieldIssues(field: RuntimeSettingField): SettingsFormIssue[] {
    return issues.filter((issue) => issue.field === field);
  }

  async function handleSave() {
    if (revision === null || stale) return;
    setBusy(true);
    try {
      const outcome = await saveRuntimeSettings({ write }, draft, revision);
      if (outcome.kind === "saved") {
        setDraft(outcome.values);
        setRevision(outcome.revision);
        setIssues([]);
        setStale(false);
        setNotice({ kind: "success", text: outcome.message });
        await refreshDiagnostics();
      } else if (outcome.kind === "conflict") {
        setStale(true);
        setNotice({ kind: "error", text: outcome.message });
      } else {
        setIssues(outcome.issues);
        setNotice({ kind: "error", text: outcome.message });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleReset() {
    if (revision === null || stale) return;
    setBusy(true);
    try {
      const outcome = await resetRuntimeSettings({ reset }, revision);
      if (outcome.kind === "saved") {
        setDraft(outcome.values);
        setRevision(outcome.revision);
        setIssues([]);
        setStale(false);
        setNotice({ kind: "success", text: "已重置为默认值，等待应用。" });
        await refreshDiagnostics();
      } else if (outcome.kind === "conflict") {
        setStale(true);
        setNotice({ kind: "error", text: outcome.message });
      } else {
        setIssues(outcome.issues);
        setNotice({ kind: "error", text: outcome.message });
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      <Text style={styles.title}>终端 Claude 设置</Text>
      <Text style={styles.muted}>
        保存只会写入待应用值。维护窗口应用后，受管会话才会使用新路径和端口。
      </Text>

      {notice ? (
        <View style={styles.banner}>
          <Text style={notice.kind === "error" ? styles.error : styles.muted}>
            {notice.text}
          </Text>
        </View>
      ) : null}

      {stale ? (
        <View style={styles.banner}>
          <Text style={styles.error}>检测到其他客户端的新保存，已停止覆盖。</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新设置"
            disabled={busy}
            onPress={() => void reload()}
            style={[styles.secondaryButton, busy ? styles.buttonDisabled : null]}
          >
            <Text style={styles.secondaryButtonText}>刷新后再试</Text>
          </Pressable>
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>待应用</Text>
        {RUNTIME_SETTING_FIELDS.map((field) => {
          const raw = draft[field];
          const text = raw === null || raw === undefined ? "" : String(raw);
          const fieldError = fieldIssues(field);
          if (field === "hiddenTerminal") {
            const label =
              raw === null || raw === undefined
                ? "未设置（沿用部署值）"
                : raw
                  ? "隐藏终端"
                  : "受管可见终端";
            return (
              <View key={field} style={{ gap: 4 }}>
                <Text style={styles.label}>{RUNTIME_SETTING_LABELS[field]}</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`切换${RUNTIME_SETTING_LABELS[field]}，当前${label}`}
                  onPress={() =>
                    updateField(field, raw === null || raw === undefined ? true : raw ? false : null)
                  }
                  style={styles.secondaryButton}
                >
                  <Text style={styles.secondaryButtonText}>{label}</Text>
                </Pressable>
                {fieldError.map((issue) => (
                  <Text key={issue.message} style={styles.error}>
                    {issue.message}
                  </Text>
                ))}
              </View>
            );
          }
          const isPort = field === "hookPort" || field === "nativeMcpHttpsPort";
          return (
            <View key={field} style={{ gap: 4 }}>
              <Text style={styles.label}>{RUNTIME_SETTING_LABELS[field]}</Text>
              <TextInput
                value={text}
                accessibilityLabel={RUNTIME_SETTING_LABELS[field]}
                keyboardType={isPort ? "number-pad" : "default"}
                placeholder={isPort ? "回环端口 1-65535" : "留空表示未设置"}
                placeholderTextColor={theme.colors.foregroundMuted}
                onChangeText={(next) => {
                  if (isPort) {
                    updateField(field, next.trim() === "" ? null : Number(next));
                  } else {
                    updateField(field, next === "" ? null : next);
                  }
                }}
                style={styles.input}
              />
              {fieldError.map((issue) => (
                <Text key={issue.message} style={styles.error}>
                  {issue.message}
                </Text>
              ))}
            </View>
          );
        })}
        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="保存待应用设置"
            disabled={busy || stale || revision === null}
            onPress={() => void handleSave()}
            style={[styles.button, busy || stale ? styles.buttonDisabled : null]}
          >
            <Text style={styles.buttonText}>保存待应用</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重置为默认设置"
            disabled={busy || stale || revision === null}
            onPress={() => void handleReset()}
            style={[styles.secondaryButton, busy || stale ? styles.buttonDisabled : null]}
          >
            <Text style={styles.secondaryButtonText}>重置为默认</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新设置"
            disabled={busy}
            onPress={() => void reload()}
            style={[styles.secondaryButton, busy ? styles.buttonDisabled : null]}
          >
            <Text style={styles.secondaryButtonText}>刷新</Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>生效状态与待应用设置</Text>
        {diagnostics?.active.status === "applied" ? (
          <Text style={styles.muted}>
            生效 revision：{diagnostics.active.revision}
            {diagnostics.active.appliedAt
              ? `（${diagnostics.active.appliedAt}）`
              : ""}
          </Text>
        ) : (
          <Text style={styles.muted}>
            {diagnostics?.active.status === "unknown"
              ? diagnostics.active.reason
              : "尚未应用。保存后需要维护窗口发布运行投影。"}
          </Text>
        )}
        {rows.map((row) => (
          <View key={row.field} style={styles.row}>
            <Text style={styles.label}>{row.label}</Text>
            <Text style={styles.rowValue}>{row.pending}</Text>
          </View>
        ))}
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>探测候选</Text>
        {candidates.length > 0 ? (
          candidates.map((candidate) => (
            <Pressable
              key={`${candidate.field}:${candidate.value}`}
              accessibilityRole="button"
              accessibilityLabel={`使用候选 ${candidate.value}`}
              onPress={() => updateField(candidate.field, candidate.value)}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>
                {RUNTIME_SETTING_LABELS[candidate.field]}：{candidate.value}
                {candidate.note ? `（${candidate.note}）` : ""}
              </Text>
            </Pressable>
          ))
        ) : (
          <Text style={styles.muted}>
            {candidateStatusMessage(candidateStatus ?? "none") ??
              "没有探测到候选，请手动填写。"}
          </Text>
        )}
      </View>

      <View style={styles.card}>
        <Text style={styles.sectionTitle}>诊断与维护指引</Text>
        {diagnostics && diagnostics.diagnostics.length > 0 ? (
          diagnostics.diagnostics.map((diagnostic) => (
            <Text
              key={`${diagnostic.code}:${diagnostic.field ?? ""}`}
              style={
                RUNTIME_DIAGNOSTIC_SEVERITY[diagnostic.code] === "error"
                  ? styles.error
                  : styles.label
              }
            >
              {diagnostic.field && diagnostic.field !== "settings"
                ? `${RUNTIME_SETTING_LABELS[diagnostic.field]}：`
                : ""}
              {diagnostic.hint}
            </Text>
          ))
        ) : (
          <Text style={styles.muted}>暂无诊断。</Text>
        )}
        <Text style={styles.muted}>维护指引：</Text>
        <Text style={styles.muted}>1. 保存后先在维护窗口结束或归档受管会话。</Text>
        <Text style={styles.muted}>2. 由维护工具核验路径、摘要、签名和实际版本。</Text>
        <Text style={styles.muted}>3. 端口或 TLS 变更由维护工具验证并发布运行投影。</Text>
        <Text style={styles.muted}>
          4. 页面不显示证书、私钥、凭据等秘密材料。
        </Text>
      </View>
    </ScrollView>
  );
}
