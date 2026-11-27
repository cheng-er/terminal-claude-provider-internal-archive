import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import {candidateVersionRpc} from "../shared/admin-contract";
import { useRpc } from "@getpaseo/plugin/client";
import {
  EMPTY_RUNTIME_SETTINGS,
  RUNTIME_DIAGNOSTIC_SEVERITY,
  candidateStatusMessage,
  resetRuntimeSettings,
  runtimeCandidatesRpc,
  runtimeDiagnosticsRpc,
  runtimeSettingsRpc,
  safeParseRuntimeSettings,
  saveRuntimeSettings,
  type ProbeCandidate,
  type RuntimeCandidatesStatus,
  type RuntimeDiagnostics,
  type RuntimeSettingField,
  type RuntimeSettingsInput,
  type SettingsFormIssue,
} from "../shared/settings-contract";

const labels: Record<RuntimeSettingField, string> = {
  claudePath: "Claude 程序位置", hiddenTerminal: "终端窗口", claudeMinVersion: "Claude 最低版本",
  paseoInstallRoot: "Paseo 安装位置", hookPort: "内部通信端口",
};
type Notice = { kind: "info" | "success" | "error"; text: string };
const appliedLater = "设置已保存。请在维护窗口结束或归档会话，再用维护工具应用设置。";

export default function SettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const read = useRpc(runtimeSettingsRpc.read);
  const write = useRpc(runtimeSettingsRpc.write);
  const reset = useRpc(runtimeSettingsRpc.reset);
  const loadDiagnostics = useRpc(runtimeDiagnosticsRpc);
  const readCandidateVersion = useRpc(candidateVersionRpc);
  const loadCandidates = useRpc(runtimeCandidatesRpc);

  const [draft, setDraft] = useState<RuntimeSettingsInput>({
    ...EMPTY_RUNTIME_SETTINGS,
  });
  const [revision, setRevision] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<RuntimeDiagnostics | null>(null);
  const [diagnosticsFailed, setDiagnosticsFailed] = useState(false);
  const [candidates, setCandidates] = useState<ProbeCandidate[]>([]);
  const [candidateStatus, setCandidateStatus] =
    useState<RuntimeCandidatesStatus | null>(null);
  const [issues, setIssues] = useState<SettingsFormIssue[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [stale, setStale] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [finding, setFinding] = useState(false);
  const [busy, setBusy] = useState(false);

  const [probe, setProbe] = useState<{path:string; version:string|null} | null>(null);
  const selected = candidates.find(item => item.field === "claudePath" && item.exists && item.value === draft.claudePath)?.value;
  useEffect(() => {
    let active = true;
    setProbe(null);
    if (selected) {
      void readCandidateVersion({selected}).then(result => {
        if (active) setProbe({path:selected, version:"version" in result ? result.version : null});
      }, () => {
        if (active) setProbe({path:selected,version:null});
      });
    }
    return () => {active=false;};
  }, [selected, readCandidateVersion]);

  const refreshDiagnostics = useCallback(async () => {
    const [diagnosticResult, candidateResult] = await Promise.allSettled([
      Promise.resolve().then(() => loadDiagnostics({})),
      Promise.resolve().then(() => loadCandidates({})),
    ]);
    setDiagnostics(diagnosticResult.status === "fulfilled" ? diagnosticResult.value : null);
    setDiagnosticsFailed(diagnosticResult.status === "rejected");
    if (candidateResult.status === "fulfilled") {
      setCandidates(candidateResult.value.candidates);
      setCandidateStatus(candidateResult.value.status);
    } else {
      setCandidates([]);
      setCandidateStatus("probe_failed");
    }
  }, [loadDiagnostics, loadCandidates]);

  const reload = useCallback(async () => {
    setBusy(true);
    const diagnosticsWork = refreshDiagnostics();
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
        setNotice({ kind: "error", text: "无法读取已保存的设置。" });
      }
      setStale(false);
    } catch {
      setNotice({ kind: "error", text: "读取设置失败，请重试。" });
    } finally {
      await diagnosticsWork;
      setBusy(false);
    }
  }, [read, refreshDiagnostics]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const styles = useMemo(
    () => ({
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
        setNotice({ kind: "success", text: appliedLater });
        await refreshDiagnostics();
      } else if (outcome.kind === "conflict") {
        setStale(true);
        setNotice({ kind: "error", text: outcome.message });
      } else {
        setIssues(outcome.issues);
        if (outcome.issues.some(issue => ["claudeMinVersion", "paseoInstallRoot", "hookPort"].includes(issue.field))) setAdvanced(true);
        setNotice({ kind: "error", text: outcome.issues.length ? "请先修正表单中的错误。" : "保存设置失败，请刷新后重试。" });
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
        setNotice({ kind: "success", text: "已恢复默认。请在维护窗口应用设置。" });
        await refreshDiagnostics();
      } else if (outcome.kind === "conflict") {
        setStale(true);
        setNotice({ kind: "error", text: outcome.message });
      } else {
        setIssues(outcome.issues);
        if (outcome.issues.some(issue => ["claudeMinVersion", "paseoInstallRoot", "hookPort"].includes(issue.field))) setAdvanced(true);
        setNotice({ kind: "error", text: outcome.issues.length ? "请先修正表单中的错误。" : "保存设置失败，请刷新后重试。" });
      }
    } finally {
      setBusy(false);
    }
  }

  function button(label: string, action: () => void, disabled = busy, primary = false) {
    return <Pressable accessibilityRole="button" disabled={disabled} onPress={action}
      style={[primary ? styles.button : styles.secondaryButton, disabled && styles.buttonDisabled]}>
      <Text style={primary ? styles.buttonText : styles.secondaryButtonText}>{label}</Text>
    </Pressable>;
  }

  function input(field: Exclude<RuntimeSettingField, "hiddenTerminal">) {
    const value = draft[field];
    return <View key={field} style={{gap: 6, flexGrow: 1, flexBasis: 160, minWidth: 130}}>
      <Text style={styles.label}>{labels[field]}</Text>
      {field === "claudePath" ? <Text style={styles.muted}>留空就自动查找</Text> : null}
      <TextInput accessibilityLabel={labels[field]} value={value == null ? "" : String(value)}
        keyboardType={field === "hookPort" ? "number-pad" : "default"} style={styles.input}
        onChangeText={text => updateField(field, text === "" ? null : field === "hookPort" ? Number(text) : text)}/>
      {fieldIssues(field).map(issue => <Text key={issue.message} style={styles.error}>{issue.message}</Text>)}
    </View>;
  }

  async function findClaude() {
    setFinding(true);
    try {
      const result = await loadCandidates({});
      setCandidates(result.candidates);
      setCandidateStatus(result.status);
      const candidate = result.candidates.find(item => item.field === "claudePath" && item.exists);
      if (candidate) updateField("claudePath", candidate.value);
      else setNotice({kind: "info", text: candidateStatusMessage(result.status) ?? "没有找到 Claude，请手动填写。"});
    } catch {
      setNotice({kind: "error", text: "自动查找失败，请重试。"});
    } finally {setFinding(false);}
  }

  return <View style={{gap: 16}}>
    {notice ? <View style={styles.banner}><Text style={notice.kind === "error" ? styles.error : styles.label}>{notice.text}</Text></View> : null}
    {stale ? button("刷新后再试", reload) : null}
    <View style={styles.card}>
      <View style={[styles.row, {alignItems: "center", flexWrap: "wrap"}]}>
        <View><Text style={styles.label}>终端窗口</Text><Text style={styles.muted}>会话运行时，要不要把终端显示出来</Text></View>
        <View style={styles.actions}>{button("显示", () => updateField("hiddenTerminal", false), busy, draft.hiddenTerminal === false)}
          {button("隐藏", () => updateField("hiddenTerminal", true), busy, draft.hiddenTerminal === true)}</View>
      </View>
      {draft.hiddenTerminal == null ? <Text style={styles.muted}>沿用安装时的设置</Text> : null}
      <View style={{flexDirection: "row", alignItems: "flex-end", flexWrap: "wrap", gap: 8}}>
        {input("claudePath")}{button("自动查找", findClaude, finding || busy)}
      </View>
      {selected && probe?.path === selected ? <Text style={probe.version ? styles.muted : styles.error}>
        {probe.version ? "找到了，版本 " + probe.version : "版本读取失败"}
      </Text> : null}
      {candidates.filter(item => item.field === "claudePath" && item.value !== draft.claudePath).map(item =>
        <Pressable key={item.value} accessibilityRole="button" onPress={() => updateField("claudePath", item.value)}>
          <Text style={styles.muted}>{item.value}</Text>
        </Pressable>)}
      {candidateStatus === "probe_failed" ? <Text style={styles.error}>自动查找失败，请手动填写。</Text> : null}
    </View>
    <View style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityState={{expanded: advanced}} onPress={() => setAdvanced(!advanced)}>
        <Text style={styles.sectionTitle}>高级（一般不用改）</Text>
      </Pressable>
      {advanced ? <View style={{gap: 10}}>
        <View style={styles.actions}>{input("claudeMinVersion")}{input("paseoInstallRoot")}{input("hookPort")}</View>
        {candidates.filter(item => item.field === "paseoInstallRoot").map(item =>
          <Pressable key={item.value} accessibilityRole="button" onPress={() => updateField("paseoInstallRoot", item.value)}>
            <Text style={styles.muted}>{item.value}</Text>
          </Pressable>)}
      </View> : null}
    </View>
    <View style={styles.actions}>{button("保存", handleSave, busy || stale || revision === null, true)}
      {button("恢复默认", handleReset, busy || stale || revision === null)}{button("刷新", reload)}</View>
    <Text style={styles.muted}>保存后，请在维护窗口结束或归档会话，再用维护工具应用设置。</Text>
    {diagnosticsFailed ? <Text accessibilityRole="alert" style={styles.error}>读取设置诊断失败，请重试。</Text> : null}
    {diagnostics ? <View style={styles.card}>
      <Text style={styles.sectionTitle}>生效状态</Text>
      <Text style={styles.label}>{diagnostics.active.status === "applied" ?
        (diagnostics.active.revision === revision ? "当前设置已生效" : "已保存的新设置待生效") :
        diagnostics.active.status === "unknown" ? "无法读取生效状态" : "已保存的设置待生效"}
        {diagnostics.active.appliedAt ? " · " + diagnostics.active.appliedAt : ""}</Text>
      {diagnostics.diagnostics.map(item => <Text key={item.code + (item.field ?? "")}
        style={RUNTIME_DIAGNOSTIC_SEVERITY[item.code] === "error" ? styles.error : styles.muted}>
        {item.field && item.field !== "settings" ? labels[item.field] + "：" : ""}
        {item.code === "settings.unapplied" ? "保存的设置尚未生效。" : item.hint}
      </Text>)}
    </View> : null}
  </View>;
}
