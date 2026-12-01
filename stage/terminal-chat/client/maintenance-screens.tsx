import {useCallback, useEffect, useState, type ReactNode} from "react";
import {Pressable, Text, View} from "react-native";
import {useRpc} from "@getpaseo/plugin/client";
import type {z} from "zod";
import {cleanupApplyRpc, cleanupPreviewRpc, cleanupBlockedItemSchema, cleanupPreviewDataSchema} from "../shared/cleanup-contract";
import {versionsRpc, type VersionHistoryEntry, type VersionsData} from "../shared/versions-contract";
import type {Tokens} from "./theme-tokens";
import {
  Button, Card, CardEmpty, Checkbox, ConfirmDialog, Disclosure, ErrorState, Frame, Glyph,
  LoadingFrame, NativeCard, Notice, Pill, Row, SCREEN_IDS, Section, clock, monthDay, relativeTime,
  useCopyWithFallback, useLatestLoad, useTokens, type ScreenProps,
} from "./ui-kit";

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

const STATIC_BLOCKED_TEXT: Partial<Record<CleanupBlocked["reason"], string>> = {
  PROCESS_ALIVE_OR_UNCONFIRMED: "暂时无法确认旧终端进程已经退出。请核查对应的终端进程，确认退出后重新检查。",
  DELIVERY_UNCONFIRMED: "有消息还没确认是否送到，先去原会话确认后再处理。",
  SERVICE_RUNNING_GLOBAL_LEDGER: "后台服务还在运行，等会话都关掉、后台停下来后再清理。",
  LEGACY_TAKEOVER_PENDING: "有一个旧终端的切换还没完成，暂时不能清理。",
};

export function blockedText(item: CleanupBlocked) {
  if (STATIC_BLOCKED_TEXT[item.reason]) return STATIC_BLOCKED_TEXT[item.reason]!;
  const name = item.sessionTitle === null ? "有一个会话" : `「${item.sessionTitle}」`;
  if (item.reason === "SESSION_RUNNING") {
    return item.canOpenSessions
      ? `${name}还在运行，先在「状态与会话」里关掉它。`
      : `${name}仍有运行记录。请确认对应终端已经关闭，然后重新检查。`;
  }
  if (item.reason === "SESSION_START_FAILED") return `${name}上次没能启动，先在「状态与会话」里归档它。`;
  return `有 ${item.count} 条异常旧记录需要人工核查，这里不能自动清理。`;
}

const CHANGED_MSG = {tone: "warning" as const, text: "记录在这期间有变化，已经重新检查，请再确认一次。"};
const APPLY_CODE_MESSAGES: Record<string, {tone: "warning" | "danger"; text: string}> = {
  SELECTION_INVALID: {tone: "warning", text: "选中的记录少了要一起清的另一项，请把同一组一起勾上再清理。"},
  STALE_PREVIEW: CHANGED_MSG, STATE_DRIFT: CHANGED_MSG, SERVICE_STATE_CHANGED: CHANGED_MSG,
  RUN_PROCESS_ALIVE: {tone: "warning", text: "有会话还没完全退出，已经重新检查，请稍后再试。"},
  BACKUP_FAILED: {tone: "danger", text: "备份没能完成，清理已停下，什么都没改。"},
};

export function applyMessage(result: unknown): Omit<Outcome, "skipped"> & {skipped?: CleanupBlocked[]} {
  const v = result as {
    ok?: boolean; code?: string; cleanedCount?: number; skipped?: CleanupBlocked[];
    cleanedKeys?: string[]; remainingKeys?: string[]; backupPath?: string;
  };
  if (v?.ok === true) {
    const skipped = v.skipped ?? [], count = skipped.reduce((s, i) => s + i.count, 0);
    return {tone: "success", text: `已清理 ${v.cleanedCount} 项，备份在下面的清理记录里。${count ? `这次跳过了 ${count} 条：` : ""}`, skipped};
  }
  if (v?.code !== "LOCK_BUSY" && v?.cleanedKeys?.length) {
    return {tone: "warning", text: `已清理 ${v.cleanedKeys.length} 项并生成备份（见下方清理记录），其余 ${v.remainingKeys?.length ?? 0} 项因出错未完成。`};
  }
  if (v?.backupPath && v.remainingKeys?.length && !v.cleanedKeys?.length) {
    return {tone: "warning", text: "部分操作已写入并生成备份（见下方清理记录），请重新检查后再处理。"};
  }
  if (v?.code === "LOCK_BUSY") {
    return v.cleanedKeys?.length
      ? {tone: "warning", text: `已清理 ${v.cleanedKeys.length} 项，还有 ${v.remainingKeys?.length ?? 0} 项因为别的操作在进行没做，稍后再点一次清理。`}
      : {tone: "warning", text: "有别的操作在进行，稍后再试。"};
  }
  return APPLY_CODE_MESSAGES[v?.code ?? ""] ?? {tone: "danger", text: "清理没能完成，请点「重新检查」看看现在的情况。"};
}

type ApplyResult = {outcome: Outcome; latest: CleanupData | null};
const applyJob = {running: false, pending: null as ApplyResult | null, listeners: new Set<(r: boolean, res: ApplyResult | null) => void>()};
function publishApply(running: boolean, result: ApplyResult | null) {
  applyJob.running = running;
  applyJob.pending = result && !applyJob.listeners.size ? result : null;
  for (const listener of applyJob.listeners) listener(running, result);
}

const dateText = (v: number, now: number) =>
  new Date(v).toDateString() === new Date(now).toDateString() ? `今天 ${clock(v)}` : monthDay(v);

function BlockedLine({tokens, item, go}: {tokens: Tokens; item: CleanupBlocked; go?: (id: string) => void}) {
  return <Row gap={10} style={{paddingVertical: 8}}>
    <View style={{width: 6, height: 6, borderRadius: 3, backgroundColor: tokens.tones.warning.dot}}/>
    <Text style={{flex: 1, color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>{blockedText(item)}</Text>
    {item.canOpenSessions && go ? (
      <Button tokens={tokens} variant="ghost" label="去处理" icon="ChevronRight" onPress={() => go(SCREEN_IDS.status)}/>
    ) : null}
  </Row>;
}

function PathRecordRow({tokens, at, summary, partial, icon, copyLabel, pathText, copyFailed, onCopy}: {
  tokens: Tokens; at: number; summary: string; partial: boolean; icon?: string;
  copyLabel: string; pathText: string; copyFailed: boolean; onCopy: () => void;
}) {
  const {colors} = tokens;
  return <View style={{paddingHorizontal: 16, paddingVertical: 12, gap: 6}}>
    <Row gap={icon ? 12 : 10}>
      {icon ? <Glyph name={icon} size={16} color={colors.foregroundMuted}/> : null}
      <Row wrap style={{flex: 1, minWidth: 0}}>
        <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>{monthDay(at)} {clock(at)}</Text>
        <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>{summary}</Text>
        {partial ? <Pill tokens={tokens} tone="warning" label="部分完成"/> : null}
      </Row>
      <Button tokens={tokens} variant="ghost" icon="Copy" label={copyLabel} onPress={onCopy}/>
    </Row>
    {copyFailed ? (
      <Text selectable style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny, paddingLeft: icon ? 28 : 0}}>{pathText}</Text>
    ) : null}
  </View>;
}

function GroupRow({tokens, group, checked, toggle, open, expand, now}: {
  tokens: Tokens; group: Group; checked: boolean; toggle: () => void; open: boolean; expand: () => void; now: number;
}) {
  const {colors} = tokens;
  const dates = group.dates.length ? " · " + group.dates.map(d => dateText(d, now)).join("、") : "";
  return <View>
    <Row gap={12} style={{paddingHorizontal: 16, paddingVertical: 12}}>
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
    </Row>
    {open ? <View style={{paddingLeft: 46, paddingRight: 16, paddingBottom: 12, gap: 4}}>
      {group.items.flatMap(item => item.actions.map((action, i) =>
        <Text key={item.key + i} numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>
          {action.operation === "update" ? "会修改 " : "会删除 "}{action.relativePath}
        </Text>))}
    </View> : null}
  </View>;
}

export function CleanupScreen({theme, layout, go}: ScreenProps) {
  const tokens = useTokens(theme), {colors} = tokens;
  const preview = useRpc(cleanupPreviewRpc), apply = useRpc(cleanupApplyRpc);
  const loadPreview = useCallback(async (fresh: boolean) => {
    const model = await preview(fresh ? {refresh: true} : {});
    return "groups" in model ? model : null;
  }, [preview]);
  const {data: cleanup, busy, failed, load: refresh, adopt} = useLatestLoad(loadPreview, [false]);
  const [selected, setSelected] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [applying, setApplying] = useState(applyJob.running);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const {failedIds: copyFailed, copy} = useCopyWithFallback("复制失败，下面显示了完整位置，可以手动选中");
  const now = Date.now();

  const receive = useCallback((running: boolean, res: ApplyResult | null) => {
    setApplying(running);
    if (res) { setOutcome(res.outcome); adopt(res.latest); }
  }, [adopt]);

  useEffect(() => {
    applyJob.listeners.add(receive);
    const pending = applyJob.pending;
    applyJob.pending = null;
    receive(applyJob.running, pending);
    return () => { applyJob.listeners.delete(receive); };
  }, [receive]);

  useEffect(() => {
    if (!cleanup) return;
    setSelected(old => old === null ? cleanup.groups.map(g => g.kind) : old.filter(k => cleanup.groups.some(g => g.kind === k)));
  }, [cleanup]);

  const keys = cleanup?.groups.filter(g => selected?.includes(g.kind)).flatMap(g => g.items.map(i => i.key)) ?? [];
  const toggle = (list: string[] | null, kind: string) => list?.includes(kind) ? list.filter(v => v !== kind) : [...(list ?? []), kind];

  async function inspect() {
    const latest = await refresh(true);
    if (latest) setExpanded(latest.groups.filter(g => selected?.includes(g.kind)).map(g => g.kind));
  }

  async function perform() {
    if (!cleanup || !keys.length || applyJob.running) return;
    publishApply(true, null); setConfirm(false);
    let nextOutcome: Outcome;
    try {
      const msg = applyMessage(await apply({reviewHash: cleanup.reviewHash, selectedKeys: keys.slice(0, 500)}));
      nextOutcome = {...msg, skipped: msg.skipped ?? []};
    } catch { nextOutcome = {tone: "danger", text: "清理没能完成，请点「重新检查」看看现在的情况。", skipped: []}; }
    let latest: CleanupData | null = null;
    try { const m = await preview({refresh: true}); latest = "groups" in m ? m : null; } catch {}
    publishApply(false, {outcome: nextOutcome, latest});
  }

  if (busy && !cleanup) return <LoadingFrame theme={theme} layout={layout} tokens={tokens} label="正在检查旧记录…"/>;
  if (!cleanup) {
    return <Frame theme={theme} layout={layout}>
      {outcome ? <Notice tokens={tokens} tone={outcome.tone} title={outcome.text}/> : null}
      <ErrorState tokens={tokens} title={failed ? "暂时读不到要清理的记录" : "正在检查…"}
        detail="稍后再试一次；如果一直这样，请重启 Paseo。" onRetry={() => void refresh(true)} retryLabel="重新检查"/>
    </Frame>;
  }
  const blockedCount = cleanup.blocked.reduce((s, i) => s + i.count, 0);
  const allSelected = cleanup.groups.every(g => selected?.includes(g.kind));
  const history = [...cleanup.history].sort((l, r) => r.completedAt - l.completedAt);

  return <Frame theme={theme} layout={layout}>
    {cleanup.cleanableCount ? <Notice tokens={tokens} tone="info" title={`有 ${cleanup.cleanableCount} 项旧记录可以清理`}
      detail="都是已经结束、但没收好尾的记录。不清理不影响使用，但会挡住以后的升级。"/> : null}
    {outcome ? <Notice tokens={tokens} tone={outcome.tone} title={outcome.text}>
      {outcome.skipped.map((item, i) => <BlockedLine key={i} tokens={tokens} item={item} go={go}/>)}
    </Notice> : null}
    <Section title="要清理的记录" trailing={
      <Button tokens={tokens} variant="ghost" label="重新检查" icon="RefreshCw" busy={busy} onPress={() => void refresh(true)}/>
    }>
      {cleanup.groups.length ? <View style={{gap: 12}}>
        <NativeCard tokens={tokens}>
          <Row gap={12} style={{paddingHorizontal: 16, paddingVertical: 10, backgroundColor: tokens.hover}}>
            <Checkbox tokens={tokens} checked={allSelected} label="全选"
              onToggle={() => setSelected(allSelected ? [] : cleanup.groups.map(g => g.kind))}/>
            <Text style={{flex: 1, color: colors.foregroundMuted, fontSize: tokens.font.small}}>已选 {keys.length} 项</Text>
          </Row>
          {cleanup.groups.map(group => <GroupRow key={group.kind} tokens={tokens} group={group} now={now}
            checked={!!selected?.includes(group.kind)} toggle={() => setSelected(old => toggle(old, group.kind))}
            open={expanded.includes(group.kind)} expand={() => setExpanded(old => toggle(old, group.kind))}/>)}
        </NativeCard>
        <Row wrap>
          <Button tokens={tokens} variant="primary" icon="Trash2" label={`清理选中的 ${keys.length} 项`}
            busy={applying} disabled={!keys.length} onPress={() => setConfirm(true)}/>
          <Button tokens={tokens} icon="Eye" label="预览变更" disabled={applying || busy} onPress={() => void inspect()}/>
          <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small, marginLeft: 4}}>清理前自动备份，可以恢复。</Text>
        </Row>
      </View> : <CardEmpty tokens={tokens} icon="CircleCheck" title="现在没有要清理的旧记录" detail="一切干净，不需要处理。"/>}
    </Section>
    {cleanup.blocked.length ? <Card tokens={tokens}>
      <Disclosure tokens={tokens} dot="warning" title={`另有 ${blockedCount} 条暂时不能清理`} open={blockedOpen}
        onToggle={() => setBlockedOpen(!blockedOpen)}
        trailing={<Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>{blockedOpen ? "收起" : "看原因"}</Text>}/>
      {blockedOpen ? <View style={{paddingLeft: 24}}>
        {cleanup.blocked.map((item, i) => <BlockedLine key={i} tokens={tokens} item={item} go={go}/>)}
      </View> : null}
    </Card> : null}
    <Section title="清理记录">
      {history.length ? <NativeCard tokens={tokens}>
        {history.map(entry => <PathRecordRow key={entry.id} tokens={tokens} at={entry.completedAt}
          summary={`清理 ${entry.cleanedCount} 项`} partial={entry.status === "partial"} copyLabel="复制备份位置"
          pathText={entry.backupPath} copyFailed={copyFailed.includes(entry.id)}
          onCopy={() => void copy(entry.id, entry.backupPath, "已复制备份位置")}/>)}
      </NativeCard> : <CardEmpty tokens={tokens} icon="History" title="还没有清理记录" detail="清理一次之后，备份位置会显示在这里。"/>}
    </Section>
    {confirm ? <ConfirmDialog tokens={tokens} title={`清理选中的 ${keys.length} 项？`} onClose={() => setConfirm(false)}
      confirm={{label: "清理", icon: "Trash2", busy: applying, onConfirm: () => void perform()}}>
      <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>清理前会自动备份，可以恢复。</Text>
      {keys.length > 500 ? <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small}}>
        一次最多清理 500 项，这次先清前 500 项，剩下的清完后再点一次。
      </Text> : null}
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
  const {colors} = tokens, rollback = entry.action === "rollback", tone = tokens.tones[rollback ? "warning" : "info"];
  return <Row gap={12} style={{paddingHorizontal: 16, paddingVertical: 12}}>
    <View style={{
      width: 28, height: 28, borderRadius: 14, alignItems: "center", justifyContent: "center", backgroundColor: tone.background,
    }}>
      <Glyph name={rollback ? "Undo2" : "ArrowUp"} size={14} color={tone.foreground}/>
    </View>
    <View style={{flex: 1, minWidth: 0, gap: 2}}>
      <Text numberOfLines={1} style={{color: colors.foreground, fontSize: tokens.font.body}}>
        {rollback ? "退回到 " : "更新到 "}{short(entry.toCommit)}
      </Text>
      <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>从 {short(entry.fromCommit)}</Text>
    </View>
    <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small, flexShrink: 0}}>{relativeTime(entry.at, now)}</Text>
  </Row>;
}

function RecordSection<T>({tokens, title, items, errorTitle, emptyIcon, emptyTitle, emptyDetail, onRetry, renderItems}: {
  tokens: Tokens; title: string; items: T[] | null; errorTitle: string; emptyIcon: string; emptyTitle: string;
  emptyDetail: string; onRetry: () => void; renderItems: (list: T[]) => ReactNode;
}) {
  return <Section title={title}>
    {items === null ? <ErrorState tokens={tokens} title={errorTitle} onRetry={onRetry}/>
      : items.length ? <NativeCard tokens={tokens}>{renderItems(items)}</NativeCard>
      : <CardEmpty tokens={tokens} icon={emptyIcon} title={emptyTitle} detail={emptyDetail}/>}
  </Section>;
}

export function VersionsScreen({theme, layout}: ScreenProps) {
  const tokens = useTokens(theme), {colors} = tokens, compact = !!layout?.compact;
  const read = useRpc(versionsRpc);
  const loadVersions = useCallback(async (): Promise<VersionsData | null> => {
    const r = await read({}); return "commit" in r ? r : null;
  }, [read]);
  const {data, busy, failed, load: refresh} = useLatestLoad(loadVersions, []);
  const [guideOpen, setGuideOpen] = useState(false);
  const {failedIds: copyFailed, copy} = useCopyWithFallback("复制失败，下面显示了完整内容，可以手动选中");
  const now = Date.now();

  if (busy && !data) return <LoadingFrame theme={theme} layout={layout} tokens={tokens} label="正在读取版本信息…"/>;
  if (!data) {
    return <Frame theme={theme} layout={layout}>
      <ErrorState tokens={tokens} title={failed ? "读不到版本信息" : "正在读取…"}
        detail="稍后再试一次；如果一直这样，请重启 Paseo。" onRetry={() => void refresh()}/>
    </Frame>;
  }
  const installedAt = data.installedAt.value, commit = data.commit.value?.slice(0, 7) ?? null;
  const ready = data.hotUpgradeReady === true, canRollback = data.rollback.value === "available";
  const muted = {color: colors.foregroundMuted, fontSize: tokens.font.small};

  return <Frame theme={theme} layout={layout}>
    <View style={{flexDirection: compact ? "column" : "row", gap: 12}}>
      <View style={{flex: 1}}><Card tokens={tokens}>
        <Text style={muted}>当前版本</Text>
        <Row wrap>
          <Text style={{color: colors.foreground, fontSize: 20, fontWeight: "600"}}>
            {installedAt !== null ? monthDay(installedAt) + "版" : commit ?? "—"}
          </Text>
          {commit && installedAt !== null ? <Pill tokens={tokens} tone="neutral" dot={false} label={commit}/> : null}
        </Row>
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
        {canRollback && ready ? <Row wrap>
          <View style={{
            paddingHorizontal: 10, paddingVertical: 6, borderRadius: tokens.radius.control,
            backgroundColor: colors.surface2, flexShrink: 1,
          }}>
            <Text selectable style={{color: colors.foreground, fontSize: tokens.font.tiny, fontFamily: "monospace"}}>
              {ROLLBACK_COMMAND}
            </Text>
          </View>
          <Button tokens={tokens} variant="ghost" icon="Copy" label="复制"
            onPress={() => void copy("rollback", ROLLBACK_COMMAND, "已复制退回命令")}/>
        </Row> : null}
      </Card></View>
    </View>
    <RecordSection tokens={tokens} title="更新记录" items={data.history ? data.history.value : []}
      errorTitle="读不到更新记录" emptyIcon="History" emptyTitle="还没有更新记录"
      emptyDetail={installedAt !== null ? `${monthDay(installedAt)} 装上之后还没有更新过。` : "以后每次更新或退回都会记在这里。"}
      onRetry={() => void refresh()}
      renderItems={list => list.map((e, i) => <HistoryRow key={e.at + e.action + i} tokens={tokens} entry={e} now={now}/>)}/>
    <RecordSection tokens={tokens} title="备份" items={data.backups.value}
      errorTitle="读不到备份记录" emptyIcon="Archive" emptyTitle="还没有备份"
      emptyDetail="清理旧记录前会自动备份，备份会列在这里。" onRetry={() => void refresh()}
      renderItems={list => list.map(e => <PathRecordRow key={e.id} tokens={tokens} at={e.createdAt}
        summary={`清理前备份 · ${e.itemCount} 项`} partial={e.status === "partial"} icon="Archive" copyLabel="复制位置"
        pathText={e.path} copyFailed={copyFailed.includes(e.id)} onCopy={() => void copy(e.id, e.path, "已复制备份位置")}/>)}/>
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
