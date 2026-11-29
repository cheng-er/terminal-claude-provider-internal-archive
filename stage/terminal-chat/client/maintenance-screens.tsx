import {useCallback, useEffect, useRef, useState} from "react";
import {Pressable, Text, View} from "react-native";
import {useRpc} from "@getpaseo/plugin/client";
import {copyText, useToast} from "@getpaseo/plugin/client/ui";
import type {z} from "zod";
import {cleanupApplyRpc, cleanupPreviewRpc, cleanupBlockedItemSchema, cleanupPreviewDataSchema} from "../shared/cleanup-contract";
import {versionsRpc, type BackupRecord, type VersionHistoryEntry, type VersionsData} from "../shared/versions-contract";
import type {Tokens} from "./theme-tokens";
import {Button, Card, Checkbox, ConfirmDialog, Disclosure, EmptyState, ErrorState, Frame, Glyph, LoadingState, NativeCard, Notice, Pill, SCREEN_IDS, Section, clock, monthDay, relativeTime, useTokens, type ScreenProps} from "./ui-kit";

export type CleanupData = z.infer<typeof cleanupPreviewDataSchema>;
export type CleanupBlocked = z.infer<typeof cleanupBlockedItemSchema>;
type Group = CleanupData["groups"][number];
type Outcome = {tone: "success" | "warning" | "danger"; text: string; skipped: CleanupBlocked[]};

export const CLEANUP_TITLES: Record<Group["kind"], string> = {
  "run-not-ended": "会话已结束，但没收尾",
  "orphan-delivery-ledger": "已结束会话留下的旧消息记录",
  "stale-intent-conflict": "残留的旧启动请求",
  "mcp-notice-residue": "旧会话残留的状态提示",
  "clear-receipt-residue": "残留的清空会话收据",
  "bindings-rebuild-residue": "旧索引重建留下的标记和留证",
  "attachment-retention-unverified": "已结束会话的旧图片清理标记",
};

export function blockedText(item: CleanupBlocked) {
  const name = item.sessionTitle === null ? "有一个会话" : `「${item.sessionTitle}」`;
  switch (item.reason) {
    case "SESSION_RUNNING": return item.canOpenSessions
      ? `${name}还在运行，先在「状态与会话」里关掉它。`
      : `${name}仍有运行记录。请确认对应终端已经关闭，然后重新检查。`;
    case "SESSION_START_FAILED": return `${name}上次没能启动，先在「状态与会话」里归档它。`;
    case "PROCESS_ALIVE_OR_UNCONFIRMED": return "暂时无法确认旧终端进程已经退出。请核查对应的终端进程，确认退出后重新检查。";
    case "DELIVERY_UNCONFIRMED": return "有消息还没确认是否送到，先去原会话确认后再处理。";
    case "SERVICE_RUNNING_GLOBAL_LEDGER": return "后台服务还在运行，等会话都关掉、后台停下来后再清理。";
    case "LEGACY_TAKEOVER_PENDING": return "有一个旧终端的切换还没完成，暂时不能清理。";
    case "NEEDS_MANUAL_REVIEW": return `有 ${item.count} 条异常旧记录需要人工核查，这里不能自动清理。`;
  }
}

export function applyMessage(result: unknown): Omit<Outcome, "skipped"> & {skipped?: CleanupBlocked[]} {
  const value = result as {ok?: boolean; code?: string; cleanedCount?: number; skipped?: CleanupBlocked[]; cleanedKeys?: string[]; remainingKeys?: string[]; backupPath?: string};
  if (value?.ok === true) {
    const skipped = value.skipped ?? [];
    const count = skipped.reduce((sum, item) => sum + item.count, 0);
    return {tone: "success", text: `已清理 ${value.cleanedCount} 项，备份在下面的清理记录里。${count ? `这次跳过了 ${count} 条：` : ""}`, skipped};
  }
  if (value?.code !== "LOCK_BUSY" && value?.cleanedKeys?.length) {
    return {tone: "warning", text: `已清理 ${value.cleanedKeys.length} 项并生成备份（见下方清理记录），其余 ${value.remainingKeys?.length ?? 0} 项因出错未完成。`};
  }
  if (value?.backupPath && value.remainingKeys?.length && !value.cleanedKeys?.length) {
    return {tone: "warning", text: "部分操作已写入并生成备份（见下方清理记录），请重新检查后再处理。"};
  }
  switch (value?.code) {
    case "SELECTION_INVALID": return {tone: "warning", text: "选中的记录少了要一起清的另一项，请把同一组一起勾上再清理。"};
    case "STALE_PREVIEW": case "STATE_DRIFT": case "SERVICE_STATE_CHANGED": return {tone: "warning", text: "记录在这期间有变化，已经重新检查，请再确认一次。"};
    case "RUN_PROCESS_ALIVE": return {tone: "warning", text: "有会话还没完全退出，已经重新检查，请稍后再试。"};
    case "LOCK_BUSY": return value.cleanedKeys?.length
      ? {tone: "warning", text: `已清理 ${value.cleanedKeys.length} 项，还有 ${value.remainingKeys?.length ?? 0} 项因为别的操作在进行没做，稍后再点一次清理。`}
      : {tone: "warning", text: "有别的操作在进行，稍后再试。"};
    case "BACKUP_FAILED": return {tone: "danger", text: "备份没能完成，清理已停下，什么都没改。"};
    default: return {tone: "danger", text: "清理没能完成，请点「重新检查」看看现在的情况。"};
  }
}

type ApplyResult = {outcome: Outcome; latest: CleanupData | null};
type ApplyListener = (running: boolean, result: ApplyResult | null) => void;

const applyJob = {running: false, pending: null as ApplyResult | null, listeners: new Set<ApplyListener>()};

function publishApply(running: boolean, result: ApplyResult | null) {
  applyJob.running = running;
  applyJob.pending = result && !applyJob.listeners.size ? result : null;
  for (const listener of applyJob.listeners) listener(running, result);
}

function takeApplyResult() {
  const result = applyJob.pending;
  applyJob.pending = null;
  return result;
}

function dateText(value: number, now: number) {
  if (new Date(value).toDateString() === new Date(now).toDateString()) return `今天 ${clock(value)}`;
  return monthDay(value);
}

function useOptionalToast() {
  const toast = typeof useToast === "function" ? useToast() : null;
  return toast ?? {show() {}, error() {}};
}

function BlockedLine({tokens, item, go}: {tokens: Tokens; item: CleanupBlocked; go?: (id: string) => void}) {
  return <View style={{flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8}}>
    <View style={{width: 6, height: 6, borderRadius: 3, backgroundColor: tokens.tones.warning.dot}}/>
    <Text style={{flex: 1, color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>{blockedText(item)}</Text>
    {item.canOpenSessions && go ? <Button tokens={tokens} variant="ghost" label="去处理" icon="ChevronRight" onPress={() => go(SCREEN_IDS.status)}/> : null}
  </View>;
}

function GroupRow({tokens, group, checked, toggle, open, expand, now}: {
  tokens: Tokens; group: Group; checked: boolean; toggle: () => void; open: boolean; expand: () => void; now: number;
}) {
  const {colors} = tokens;
  const dates = group.dates.length ? " · " + group.dates.map(date => dateText(date, now)).join("、") : "";
  return <View>
    <View style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12}}>
      <Checkbox tokens={tokens} checked={checked} onToggle={toggle} label={CLEANUP_TITLES[group.kind]}/>
      <Pressable onPress={toggle} style={{flex: 1, minWidth: 0, gap: 2}}>
        <Text numberOfLines={1} style={{color: colors.foreground, fontSize: tokens.font.body}}>{CLEANUP_TITLES[group.kind]}</Text>
        <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{group.count} 条{dates}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} accessibilityLabel={open ? "收起" : "详情"} onPress={expand}
        style={{flexDirection: "row", alignItems: "center", gap: 2, paddingHorizontal: 6, paddingVertical: 4, flexShrink: 0}}>
        <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>{open ? "收起" : "详情"}</Text>
        <Glyph name={open ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted}/>
      </Pressable>
    </View>
    {open ? <View style={{paddingLeft: 46, paddingRight: 16, paddingBottom: 12, gap: 4}}>
      {group.items.flatMap(item => item.actions.map((action, index) =>
        <Text key={item.key + index} numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>
          {action.operation === "update" ? "会修改 " : "会删除 "}{action.relativePath}
        </Text>))}
    </View> : null}
  </View>;
}

export function CleanupScreen({theme, layout, go}: ScreenProps) {
  const tokens = useTokens(theme);
  const {colors} = tokens;
  const toast = useOptionalToast();
  const preview = useRpc(cleanupPreviewRpc);
  const apply = useRpc(cleanupApplyRpc);
  const [cleanup, setCleanup] = useState<CleanupData | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [applying, setApplying] = useState(applyJob.running);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [copyFailed, setCopyFailed] = useState<string[]>([]);
  const request = useRef(0);
  const now = Date.now();

  const refresh = useCallback(async (fresh: boolean) => {
    const id = ++request.current;
    setBusy(true);
    setFailed(false);
    try {
      const model = await preview(fresh ? {refresh: true} : {});
      const data = "groups" in model ? model : null;
      if (id === request.current) {setCleanup(data); setFailed(!data);}
      return data;
    } catch {
      if (id === request.current) {setCleanup(null); setFailed(true);}
      return null;
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, [preview]);

  useEffect(() => {
    void refresh(false);
    return () => {request.current++;};
  }, [refresh]);

  const receive = useCallback((running: boolean, result: ApplyResult | null) => {
    setApplying(running);
    if (!result) return;
    request.current++;
    setOutcome(result.outcome);
    setCleanup(result.latest);
    setFailed(!result.latest);
    setBusy(false);
  }, []);

  useEffect(() => {
    applyJob.listeners.add(receive);
    receive(applyJob.running, takeApplyResult());
    return () => {applyJob.listeners.delete(receive);};
  }, [receive]);

  useEffect(() => {
    if (!cleanup) return;
    setSelected(old => old === null ? cleanup.groups.map(group => group.kind) : old.filter(kind => cleanup.groups.some(group => group.kind === kind)));
  }, [cleanup]);

  const keys = cleanup?.groups.filter(group => selected?.includes(group.kind)).flatMap(group => group.items.map(item => item.key)) ?? [];

  async function inspect() {
    const latest = await refresh(true);
    if (latest) setExpanded(latest.groups.filter(group => selected?.includes(group.kind)).map(group => group.kind));
  }

  async function perform() {
    if (!cleanup || !keys.length || applyJob.running) return;
    const input = {reviewHash: cleanup.reviewHash, selectedKeys: keys.slice(0, 500)};
    publishApply(true, null);
    setConfirm(false);
    let outcome: Outcome;
    try {
      const message = applyMessage(await apply(input));
      outcome = {...message, skipped: message.skipped ?? []};
    } catch {
      outcome = {tone: "danger", text: "清理没能完成，请点「重新检查」看看现在的情况。", skipped: []};
    }
    let latest: CleanupData | null = null;
    try {
      const model = await preview({refresh: true});
      latest = "groups" in model ? model : null;
    } catch {}
    publishApply(false, {outcome, latest});
  }

  async function copy(id: string, value: string) {
    try {
      await copyText(value);
      toast.show("已复制备份位置", {variant: "success"});
    } catch {
      setCopyFailed(old => [...old, id]);
      toast.show("复制失败，下面显示了完整位置，可以手动选中", {variant: "warning"});
    }
  }

  const toggleGroup = (kind: string) => setSelected(old => old?.includes(kind) ? old.filter(value => value !== kind) : [...(old ?? []), kind]);
  const toggleExpand = (kind: string) => setExpanded(old => old.includes(kind) ? old.filter(value => value !== kind) : [...old, kind]);
  const blockedCount = cleanup?.blocked.reduce((sum, item) => sum + item.count, 0) ?? 0;
  const allSelected = !!cleanup && cleanup.groups.every(group => selected?.includes(group.kind));
  const history = cleanup ? [...cleanup.history].sort((left, right) => right.completedAt - left.completedAt) : [];

  if (busy && !cleanup) return <Frame theme={theme} layout={layout}><Card tokens={tokens}><LoadingState tokens={tokens} label="正在检查旧记录…"/></Card></Frame>;
  if (!cleanup) {
    return <Frame theme={theme} layout={layout}>
      {outcome ? <Notice tokens={tokens} tone={outcome.tone} title={outcome.text}/> : null}
      <ErrorState tokens={tokens} title={failed ? "暂时读不到要清理的记录" : "正在检查…"} detail="稍后再试一次；如果一直这样，请重启 Paseo。" onRetry={() => void refresh(true)} retryLabel="重新检查"/>
    </Frame>;
  }

  return <Frame theme={theme} layout={layout}>
    {cleanup.cleanableCount ? <Notice tokens={tokens} tone="info" title={`有 ${cleanup.cleanableCount} 项旧记录可以清理`}
      detail="都是已经结束、但没收好尾的记录。不清理不影响使用，但会挡住以后的升级。"/> : null}
    {outcome ? <Notice tokens={tokens} tone={outcome.tone} title={outcome.text}>
      {outcome.skipped.map((item, index) => <BlockedLine key={index} tokens={tokens} item={item} go={go}/>)}
    </Notice> : null}
    <Section title="要清理的记录" trailing={<Button tokens={tokens} variant="ghost" label="重新检查" icon="RefreshCw" busy={busy} onPress={() => void refresh(true)}/>}>
      {cleanup.groups.length ? <View style={{gap: 12}}>
        <NativeCard tokens={tokens}>
          <View style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: tokens.hover}}>
            <Checkbox tokens={tokens} checked={allSelected} label="全选" onToggle={() => setSelected(allSelected ? [] : cleanup.groups.map(group => group.kind))}/>
            <Text style={{flex: 1, color: colors.foregroundMuted, fontSize: tokens.font.small}}>已选 {keys.length} 项</Text>
          </View>
          {cleanup.groups.map(group => <View key={group.kind}>
            <GroupRow tokens={tokens} group={group} now={now} checked={!!selected?.includes(group.kind)} toggle={() => toggleGroup(group.kind)}
              open={expanded.includes(group.kind)} expand={() => toggleExpand(group.kind)}/>
          </View>)}
        </NativeCard>
        <View style={{flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8}}>
          <Button tokens={tokens} variant="primary" icon="Trash2" label={`清理选中的 ${keys.length} 项`} busy={applying} disabled={!keys.length} onPress={() => setConfirm(true)}/>
          <Button tokens={tokens} icon="Eye" label="预览变更" disabled={applying || busy} onPress={() => void inspect()}/>
          <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small, marginLeft: 4}}>清理前自动备份，可以恢复。</Text>
        </View>
      </View> : <Card tokens={tokens}><EmptyState tokens={tokens} icon="CircleCheck" title="现在没有要清理的旧记录" detail="一切干净，不需要处理。"/></Card>}
    </Section>
    {cleanup.blocked.length ? <Card tokens={tokens}>
      <Disclosure tokens={tokens} dot="warning" title={`另有 ${blockedCount} 条暂时不能清理`} open={blockedOpen} onToggle={() => setBlockedOpen(!blockedOpen)}
        trailing={<Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>{blockedOpen ? "收起" : "看原因"}</Text>}/>
      {blockedOpen ? <View style={{paddingLeft: 24}}>
        {cleanup.blocked.map((item, index) => <BlockedLine key={index} tokens={tokens} item={item} go={go}/>)}
      </View> : null}
    </Card> : null}
    <Section title="清理记录">
      {history.length ? <NativeCard tokens={tokens}>
        {history.map(entry => <View key={entry.id} style={{paddingHorizontal: 16, paddingVertical: 12, gap: 6}}>
          <View style={{flexDirection: "row", alignItems: "center", gap: 10}}>
            <View style={{flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap"}}>
              <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>{monthDay(entry.completedAt)} {clock(entry.completedAt)}</Text>
              <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>清理 {entry.cleanedCount} 项</Text>
              {entry.status === "partial" ? <Pill tokens={tokens} tone="warning" label="部分完成"/> : null}
            </View>
            <Button tokens={tokens} variant="ghost" icon="Copy" label="复制备份位置" onPress={() => void copy(entry.id, entry.backupPath)}/>
          </View>
          {copyFailed.includes(entry.id) ? <Text selectable style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{entry.backupPath}</Text> : null}
        </View>)}
      </NativeCard> : <Card tokens={tokens}><EmptyState tokens={tokens} icon="History" title="还没有清理记录" detail="清理一次之后，备份位置会显示在这里。"/></Card>}
    </Section>
    {confirm ? <ConfirmDialog tokens={tokens} title={`清理选中的 ${keys.length} 项？`} onClose={() => setConfirm(false)}>
        <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>清理前会自动备份，可以恢复。</Text>
        {keys.length > 500 ? <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>一次最多清理 500 项，这次先清前 500 项，剩下的清完后再点一次。</Text> : null}
        <View style={{flexDirection: "row", justifyContent: "flex-end", gap: 8}}>
          <Button tokens={tokens} label="取消" onPress={() => setConfirm(false)}/>
          <Button tokens={tokens} variant="primary" label="清理" icon="Trash2" busy={applying} onPress={() => void perform()}/>
        </View>
    </ConfirmDialog> : null}
  </Frame>;
}

export const ROLLBACK_COMMAND = "node deploy/hot-update.mjs --rollback";
export const RECOVERY_STEPS = [
  "1. 先完全关掉 Paseo，确认它和终端 Claude 的后台进程都已退出。",
  "2. 把备份里的 terminal-chat 和 terminal-chat-state 分别恢复到原目录。先核对源目录和目标目录，镜像恢复会删除目标目录里备份没有的文件。",
  '   robocopy "<备份目录>\\terminal-chat" "<插件安装目录>" /MIR /R:1 /W:1',
  '   robocopy "<备份目录>\\terminal-chat-state" "<插件状态目录>" /MIR /R:1 /W:1',
  "   将尖括号内的占位名称连同括号换为实际路径。如果退出码达到 8，先处理恢复错误。",
  "3. 另存当前 config.json 和 settings.json，再把备份里的这两个文件分别放回原处。",
  "4. 重新打开 Paseo，确认终端 Claude 可以正常使用。",
].join("\n");


const short = (commit: string | null) => commit ? commit.slice(0, 7) : "未知版本";

function HistoryRow({tokens, entry, now}: {tokens: Tokens; entry: VersionHistoryEntry; now: number}) {
  const {colors} = tokens;
  const rollback = entry.action === "rollback";
  return <View style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12}}>
    <View style={{width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: tokens.tones[rollback ? "warning" : "info"].background}}>
      <Glyph name={rollback ? "Undo2" : "ArrowUp"} size={14} color={tokens.tones[rollback ? "warning" : "info"].foreground}/>
    </View>
    <View style={{flex: 1, minWidth: 0, gap: 2}}>
      <Text numberOfLines={1} style={{color: colors.foreground, fontSize: tokens.font.body}}>{rollback ? "退回到 " : "更新到 "}{short(entry.toCommit)}</Text>
      <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>从 {short(entry.fromCommit)}</Text>
    </View>
    <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small, flexShrink: 0}}>{relativeTime(entry.at, now)}</Text>
  </View>;
}

function BackupRow({tokens, entry, onCopy, failed}: {tokens: Tokens; entry: BackupRecord; onCopy: () => void; failed: boolean}) {
  const {colors} = tokens;
  return <View style={{paddingHorizontal: 16, paddingVertical: 12, gap: 6}}>
    <View style={{flexDirection: "row", alignItems: "center", gap: 12}}>
      <Glyph name="Archive" size={16} color={colors.foregroundMuted}/>
      <View style={{flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8}}>
        <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>{monthDay(entry.createdAt)} {clock(entry.createdAt)}</Text>
        <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>清理前备份 · {entry.itemCount} 项</Text>
        {entry.status === "partial" ? <Pill tokens={tokens} tone="warning" label="部分完成"/> : null}
      </View>
      <Button tokens={tokens} variant="ghost" icon="Copy" label="复制位置" onPress={onCopy}/>
    </View>
    {failed ? <Text selectable style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny, paddingLeft: 28}}>{entry.path}</Text> : null}
  </View>;
}

export function VersionsScreen({theme, layout}: ScreenProps) {
  const tokens = useTokens(theme);
  const {colors} = tokens;
  const compact = !!layout?.compact;
  const toast = useOptionalToast();
  const read = useRpc(versionsRpc);
  const [data, setData] = useState<VersionsData | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [copyFailed, setCopyFailed] = useState<string[]>([]);
  const request = useRef(0);
  const now = Date.now();

  const refresh = useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    try {
      const result = await read({});
      if (id === request.current) {
        setData("commit" in result ? result : null);
        setFailed(!("commit" in result));
      }
    } catch {
      if (id === request.current) {setData(null); setFailed(true);}
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, [read]);

  useEffect(() => {
    void refresh();
    return () => {request.current++;};
  }, [refresh]);

  async function copy(id: string, text: string, success: string) {
    try {
      await copyText(text);
      toast.show(success, {variant: "success"});
    } catch {
      setCopyFailed(old => [...old, id]);
      toast.show("复制失败，下面显示了完整内容，可以手动选中", {variant: "warning"});
    }
  }

  if (busy && !data) return <Frame theme={theme} layout={layout}><Card tokens={tokens}><LoadingState tokens={tokens} label="正在读取版本信息…"/></Card></Frame>;
  if (!data) {
    return <Frame theme={theme} layout={layout}>
      <ErrorState tokens={tokens} title={failed ? "读不到版本信息" : "正在读取…"} detail="稍后再试一次；如果一直这样，请重启 Paseo。" onRetry={() => void refresh()}/>
    </Frame>;
  }

  const installedAt = data.installedAt.value;
  const commit = data.commit.value?.slice(0, 7) ?? null;
  const ready = data.hotUpgradeReady === true;
  const history = data.history ? data.history.value : [];
  const backups = data.backups.value;
  const canRollback = data.rollback.value === "available";
  const muted = {color: colors.foregroundMuted, fontSize: tokens.font.small};

  return <Frame theme={theme} layout={layout}>
    <View style={{flexDirection: compact ? "column" : "row", gap: 12}}>
      <View style={{flex: 1}}><Card tokens={tokens}>
        <Text style={muted}>当前版本</Text>
        <View style={{flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8}}>
          <Text style={{color: colors.foreground, fontSize: 20, fontWeight: "600"}}>{installedAt !== null ? monthDay(installedAt) + "版" : commit ?? "—"}</Text>
          {commit && installedAt !== null ? <Pill tokens={tokens} tone="neutral" dot={false} label={commit}/> : null}
        </View>
        <Text style={muted}>{installedAt !== null ? relativeTime(installedAt, now) + " 装上" : "读不到安装时间"}</Text>
        <View style={{flexDirection: "row"}}>
          <Pill tokens={tokens} tone={ready ? "success" : "neutral"} label={ready ? "已支持在线更新" : "需要先关掉 Paseo 再更新"}/>
        </View>
      </Card></View>
      <View style={{flex: 1}}><Card tokens={tokens}>
        <Text style={muted}>更新与退回</Text>
        <Text style={{color: colors.foreground, fontSize: tokens.font.body, fontWeight: "500"}}>
          {ready ? "在 Paseo 插件页点「更新」即可，不用关掉 Paseo。" : "更新和退回需要先关掉 Paseo，在 Paseo 外面操作。"}
        </Text>
        <Text style={muted}>{canRollback
          ? (ready ? "新版本有问题时，可以在终端 Claude 的源码目录运行下面的命令，几秒内退回上一个版本。" : "可以用部署工具退回上一个版本。")
          : "现在还没有可以退回的上一个版本。"}</Text>
        {canRollback && ready ? <View style={{flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap"}}>
          <View style={{paddingHorizontal: 10, paddingVertical: 6, borderRadius: tokens.radius.control, backgroundColor: colors.surface2, flexShrink: 1}}>
            <Text selectable style={{color: colors.foreground, fontSize: tokens.font.tiny, fontFamily: "monospace"}}>{ROLLBACK_COMMAND}</Text>
          </View>
          <Button tokens={tokens} variant="ghost" icon="Copy" label="复制" onPress={() => void copy("rollback", ROLLBACK_COMMAND, "已复制退回命令")}/>
        </View> : null}
      </Card></View>
    </View>
    <Section title="更新记录">
      {history === null ? <ErrorState tokens={tokens} title="读不到更新记录" onRetry={() => void refresh()}/> :
        history.length ? <NativeCard tokens={tokens}>
          {history.map((entry, index) => <HistoryRow key={entry.at + entry.action + index} tokens={tokens} entry={entry} now={now}/>)}
        </NativeCard> : <Card tokens={tokens}><EmptyState tokens={tokens} icon="History" title="还没有更新记录"
          detail={installedAt !== null ? `${monthDay(installedAt)} 装上之后还没有更新过。` : "以后每次更新或退回都会记在这里。"}/></Card>}
    </Section>
    <Section title="备份">
      {backups === null ? <ErrorState tokens={tokens} title="读不到备份记录" onRetry={() => void refresh()}/> :
        backups.length ? <NativeCard tokens={tokens}>
          {backups.map(entry => <BackupRow key={entry.id} tokens={tokens} entry={entry}
            failed={copyFailed.includes(entry.id)} onCopy={() => void copy(entry.id, entry.path, "已复制备份位置")}/>)}
        </NativeCard> : <Card tokens={tokens}><EmptyState tokens={tokens} icon="Archive" title="还没有备份" detail="清理旧记录前会自动备份，备份会列在这里。"/></Card>}
    </Section>
    <Card tokens={tokens}>
      <Disclosure tokens={tokens} title="高级恢复指引" open={guideOpen} onToggle={() => setGuideOpen(!guideOpen)}
        trailing={<Text style={muted}>离线或手动恢复时用</Text>}/>
      {guideOpen ? <View style={{gap: 10, paddingLeft: 24}}>
        <Text selectable style={{color: colors.foreground, fontSize: tokens.font.small, lineHeight: 20}}>{RECOVERY_STEPS}</Text>
        <View style={{flexDirection: "row"}}>
          <Button tokens={tokens} icon="Copy" label="复制恢复步骤" onPress={() => void copy("steps", RECOVERY_STEPS, "已复制恢复步骤")}/>
        </View>
      </View> : null}
    </Card>
  </Frame>;
}
