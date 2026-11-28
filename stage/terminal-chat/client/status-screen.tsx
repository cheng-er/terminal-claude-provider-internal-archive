import {useCallback, useEffect, useRef, useState} from "react";
import {Pressable, Text, View} from "react-native";
import {useRpc} from "@getpaseo/plugin/client";
import {overviewRpc, type OverviewData} from "../shared/admin-contract";
import {cleanupPreviewRpc} from "../shared/cleanup-contract";
import {runtimeDiagnosticsRpc, runtimeSettingsRpc} from "../shared/settings-contract";
import {sessionsArchiveBlockersRpc, sessionsArchiveRpc, sessionsListRpc, type SessionItem} from "../shared/sessions-contract";
import type {Tokens, Tone} from "./theme-tokens";
import {Button, Card, ConfirmDialog, EmptyState, ErrorState, Frame, InfoRow, LoadingState, NativeCard, Pill, SCREEN_IDS, Section, duration, monthDay, relativeTime, useTokens, type ScreenProps} from "./ui-kit";

const HEALTH: Record<OverviewData["status"], {tone: Tone; title: string}> = {
  ok: {tone: "success", title: "运行正常"},
  attention: {tone: "warning", title: "需要留意"},
  unavailable: {tone: "danger", title: "暂时不可用"},
};
const REASONS: Record<string, string> = {
  SERVICE_STATUS_UNAVAILABLE: "读不到后台服务的状态",
  SERVICE_DOWN: "后台服务没有运行",
  CLAUDE_UNUSABLE: "找不到能用的 Claude，请到「设置」里确认 Claude 程序位置",
  PROVIDER_UNAVAILABLE: "终端 Claude 的运行文件或目录不可用",
};
const FILTERS = {all: "全部", running: "运行中", problems: "有问题"} as const;
type Filter = keyof typeof FILTERS;
const FILTER_KEYS: readonly Filter[] = ["all", "running", "problems"];
const STATES: Record<SessionItem["state"], {tone: Tone; label: string}> = {
  running: {tone: "success", label: "运行中"},
  failed: {tone: "danger", label: "没能启动"},
  leftover: {tone: "warning", label: "旧记录"},
};
const CHILD_HINT = "下面还有子会话，请先在 Paseo 里处理";

export function healthSummary(data: OverviewData | null, failed: boolean) {
  if (!data) return {tone: "danger" as Tone, title: failed ? "读不到运行状态" : "正在检查…", lines: failed ? ["请点「重新检查」再试一次。"] : []};
  const health = HEALTH[data.status];
  const lines = data.reasons.flatMap(reason => {
    if (reason !== "PASEO_UNTESTED") return [REASONS[reason]];
    return [data.paseo.version ? `Paseo 已升级到 ${data.paseo.version}，这个版本还没测试过，目前可以正常使用。` : "读不到 Paseo 的版本号，目前可以正常使用。"];
  });
  return {tone: health.tone, title: health.title, lines};
}

function titleOf(item: SessionItem) {
  return item.title ?? "原会话已不在";
}

function HealthStrip({tokens, data, failed, busy, reload, now, go, compact}: {
  tokens: Tokens; data: OverviewData | null; failed: boolean; busy: boolean; reload: () => void; now: number; go?: (id: string) => void; compact: boolean;
}) {
  const summary = healthSummary(data, failed);
  const tone = tokens.tones[summary.tone];
  const service = data?.service;
  const meta = [
    service?.running ? (service.since === null ? "后台服务运行中" : "后台服务已运行 " + duration(service.since, now)) : null,
    data ? "检查于 " + relativeTime(data.checkedAt, now) : null,
  ].filter(Boolean).join(" · ");
  const untested = data?.reasons.includes("PASEO_UNTESTED");
  return <View accessibilityRole="summary" style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 14,
    borderRadius: tokens.radius.card, borderWidth: 1, borderColor: data || failed ? tone.border : tokens.colors.border,
    backgroundColor: data || failed ? tone.background : tokens.colors.surface1}}>
    <View style={{width: 10, height: 10, borderRadius: 5, backgroundColor: data || failed ? tone.dot : tokens.colors.foregroundMuted}}/>
    <View style={{flex: 1, minWidth: 0, gap: 3}}>
      <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.title, fontWeight: "600"}}>{summary.title}</Text>
      {summary.lines.map(line => <Text key={line} style={{color: tokens.colors.foreground, fontSize: tokens.font.small}}>{line}</Text>)}
      {meta ? <Text style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.tiny}}>{meta}</Text> : null}
      {untested && go ? <Pressable accessibilityRole="link" onPress={() => go(SCREEN_IDS.versions)}>
        <Text style={{color: tone.foreground, fontSize: tokens.font.small, fontWeight: "500"}}>出问题时怎么退回 ›</Text>
      </Pressable> : null}
    </View>
    <Button tokens={tokens} label={compact ? "" : busy ? "检查中" : "重新检查"} accessibilityLabel="重新检查" icon="RefreshCw" busy={busy} onPress={reload}/>
  </View>;
}

function FilterChips({tokens, filter, setFilter, counts}: {tokens: Tokens; filter: Filter; setFilter: (value: Filter) => void; counts: Record<Filter, number>}) {
  const {colors} = tokens;
  return <View accessibilityRole="tablist" style={{flexDirection: "row", gap: 6, flexWrap: "wrap"}}>
    {FILTER_KEYS.map(key => {
      const active = filter === key;
      const label = `${FILTERS[key]} ${counts[key]}`;
      return <Pressable key={key} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected: active}} onPress={() => setFilter(key)}
        style={{paddingHorizontal: 12, minHeight: 28, justifyContent: "center", borderRadius: tokens.radius.pill, borderWidth: 1,
          borderColor: active ? colors.accent : colors.border, backgroundColor: active ? tokens.selected : "transparent"}}>
        <Text numberOfLines={1} style={{color: active ? colors.foreground : colors.foregroundMuted, fontSize: tokens.font.small, fontWeight: active ? "600" : "400"}}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

type RowActions = {
  tokens: Tokens; now: number; blockedIds: Set<string> | null; archiving: boolean;
  open: ((item: SessionItem) => void) | null; archive: (item: SessionItem) => void; clean: (() => void) | null;
};

function Actions({item, tokens, blockedIds, archiving, open, archive, clean}: RowActions & {item: SessionItem}) {
  const hasChild = !!blockedIds?.has(item.id);
  if (item.state === "running") return open && item.agentRef ? <Button tokens={tokens} label="打开" icon="ExternalLink" onPress={() => open(item)}/> : null;
  if (item.state === "failed") return <Button tokens={tokens} label="归档" icon="Archive" onPress={() => archive(item)} disabled={archiving || !blockedIds || hasChild}/>;
  return clean ? <Button tokens={tokens} label="去清理" icon="Trash2" onPress={clean}/> : null;
}

function rowHint(item: SessionItem, blockedIds: Set<string> | null) {
  if (blockedIds?.has(item.id)) return CHILD_HINT;
  if (item.state === "running") return item.terminalVisible === true ? "终端窗口可见" : null;
  return item.failureHint ?? null;
}

function SessionTable({items, tokens, now, ...actions}: RowActions & {items: SessionItem[]}) {
  const {colors} = tokens;
  const head = {color: colors.foregroundMuted, fontSize: tokens.font.tiny, fontWeight: "500" as const};
  return <View style={{width: "100%"}}>
    <View style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 10, backgroundColor: tokens.hover}}>
      <Text style={{...head, flex: 1}}>会话</Text>
      <Text style={{...head, width: 96}}>状态</Text>
      <Text style={{...head, width: 108}}>最近活动</Text>
      <Text style={{...head, width: 104, textAlign: "right"}}>操作</Text>
    </View>
    {items.map(item => {
      const state = STATES[item.state];
      const hint = rowHint(item, actions.blockedIds);
      return <View key={item.id} style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderColor: colors.border, minHeight: 60}}>
        <View style={{flex: 1, minWidth: 0, gap: 3}}>
          <Text numberOfLines={1} style={{color: item.title ? colors.foreground : colors.foregroundMuted, fontSize: tokens.font.body, fontWeight: "500"}}>{titleOf(item)}</Text>
          {item.cwd ? <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{item.cwd}</Text> : null}
          {hint ? <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{hint}</Text> : null}
        </View>
        <View style={{width: 96}}><Pill tokens={tokens} tone={state.tone} label={state.label}/></View>
        <Text numberOfLines={1} style={{width: 108, color: colors.foregroundMuted, fontSize: tokens.font.small}}>{relativeTime(item.lastActivityAt ?? item.startedAt, now)}</Text>
        <View style={{width: 104, alignItems: "flex-end"}}><Actions item={item} tokens={tokens} now={now} {...actions}/></View>
      </View>;
    })}
  </View>;
}

function SessionCards({items, tokens, now, ...actions}: RowActions & {items: SessionItem[]}) {
  const {colors} = tokens;
  return <View style={{gap: 10}}>
    {items.map(item => {
      const state = STATES[item.state];
      const hint = rowHint(item, actions.blockedIds);
      return <Card key={item.id} tokens={tokens}>
        <View style={{flexDirection: "row", alignItems: "center", gap: 8}}>
          <Text numberOfLines={1} style={{flex: 1, color: item.title ? colors.foreground : colors.foregroundMuted, fontSize: tokens.font.body, fontWeight: "600"}}>{titleOf(item)}</Text>
          <Pill tokens={tokens} tone={state.tone} label={state.label}/>
        </View>
        {item.cwd ? <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{item.cwd}</Text> : null}
        {hint ? <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{hint}</Text> : null}
        <View style={{flexDirection: "row", alignItems: "center", gap: 8}}>
          <Text style={{flex: 1, color: colors.foregroundMuted, fontSize: tokens.font.small}}>最近活动 {relativeTime(item.lastActivityAt ?? item.startedAt, now)}</Text>
          <Actions item={item} tokens={tokens} now={now} {...actions}/>
        </View>
      </Card>;
    })}
  </View>;
}

function Environment({tokens, data, busy, cleanable, now, go, compact}: {
  tokens: Tokens; data: OverviewData | null; busy: boolean; cleanable: number | null; now: number; go?: (id: string) => void; compact: boolean;
}) {
  const labelWidth = compact ? 72 : 104;
  const dash = busy ? "—" : "读取失败";
  const service = data?.service;
  const installed = data?.plugin.installedAt ?? null;
  const commit = data?.plugin.commit?.slice(0, 7) ?? null;
  const paseo = data?.paseo;
  const claude = data?.claude;
  return <NativeCard tokens={tokens}>
    <InfoRow tokens={tokens} labelWidth={labelWidth} label="Paseo" value={paseo?.version ?? (data ? "读不到版本" : dash)}
      trailing={paseo?.version ? <Pill tokens={tokens} tone={paseo.tested ? "success" : "warning"} label={paseo.tested ? "已测试" : "未测试"}/> : null}/>
    <InfoRow tokens={tokens} labelWidth={labelWidth} label="Claude" value={claude?.version ?? (data ? "读不到版本" : dash)}
      trailing={data ? <Pill tokens={tokens} tone={claude?.usable ? "success" : "danger"} label={claude?.usable ? "可以使用" : "用不了"}/> : null}/>
    <InfoRow tokens={tokens} labelWidth={labelWidth} label="后台服务" value={!service ? dash : service.running === null ? "读不到状态" : !service.running ? "没有运行" : "运行中"}
      detail={service?.running && service.since !== null ? "已持续 " + duration(service.since, now) : null}
      trailing={service ? <Pill tokens={tokens} tone={service.running ? "success" : service.running === null ? "neutral" : "danger"} label={service.running ? "正常" : service.running === null ? "未知" : "停止"}/> : null}/>
    <InfoRow tokens={tokens} labelWidth={labelWidth} label="插件版本" value={installed !== null ? monthDay(installed) + "版" : data ? "—" : dash} detail={commit}
      trailing={go ? <Button tokens={tokens} variant="ghost" label={compact ? "" : "版本与更新"} accessibilityLabel="版本与更新" icon="ChevronRight" onPress={() => go(SCREEN_IDS.versions)}/> : null}/>
    <InfoRow tokens={tokens} labelWidth={labelWidth} label="待清理" value={cleanable === null ? "—" : cleanable === 0 ? "没有" : cleanable + " 项"}
      trailing={go && cleanable ? <Button tokens={tokens} variant="ghost" label={compact ? "" : "去清理"} accessibilityLabel="去清理" icon="ChevronRight" onPress={() => go(SCREEN_IDS.cleanup)}/> : null}/>
  </NativeCard>;
}

export default function StatusScreen({theme, layout, navigation, go}: ScreenProps) {
  const tokens = useTokens(theme);
  const compact = !!layout?.compact;
  const readOverview = useRpc(overviewRpc);
  const list = useRpc(sessionsListRpc);
  const readBlockers = useRpc(sessionsArchiveBlockersRpc);
  const archiveRpc = useRpc(sessionsArchiveRpc);
  const preview = useRpc(cleanupPreviewRpc);
  const readSettings = useRpc(runtimeSettingsRpc.read);
  const readDiagnostics = useRpc(runtimeDiagnosticsRpc);
  const [rpcDown, setRpcDown] = useState(false);
  const [data, setData] = useState<OverviewData | null>(null);
  const [overviewBusy, setOverviewBusy] = useState(true);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [items, setItems] = useState<SessionItem[] | null>(null);
  const [sessionsBusy, setSessionsBusy] = useState(true);
  const [blockedIds, setBlockedIds] = useState<Set<string> | null>(null);
  const [cleanable, setCleanable] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<SessionItem | null>(null);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState(false);
  const [now, setNow] = useState(Date.now);
  const overviewRequest = useRef(0);
  const sessionsRequest = useRef(0);
  const pending = useRef(false);

  const reloadOverview = useCallback(async (fresh = false) => {
    const id = ++overviewRequest.current;
    setOverviewBusy(true);
    setOverviewFailed(false);
    const previewWork = Promise.resolve().then(() => preview(fresh ? {refresh: true} : {}));
    try {
      const model = await readOverview({});
      if (id === overviewRequest.current) {
        setData("status" in model ? model : null);
        setOverviewFailed(!("status" in model));
      }
    } catch {
      if (id === overviewRequest.current) {setData(null); setOverviewFailed(true);}
    } finally {
      if (id === overviewRequest.current) {setOverviewBusy(false); setNow(Date.now());}
    }
    try {
      const model = await previewWork;
      if (id === overviewRequest.current) setCleanable("groups" in model ? model.cleanableCount : null);
    } catch {
      if (id === overviewRequest.current) setCleanable(null);
    }
  }, [readOverview, preview]);

  const reloadSessions = useCallback(async () => {
    const id = ++sessionsRequest.current;
    setSessionsBusy(true);
    setBlockedIds(null);
    try {
      const result = await list({});
      if (id !== sessionsRequest.current) return;
      setItems("items" in result ? result.items : null);
      if ("items" in result) {
        const ids = result.items.filter(item => item.state === "failed").map(item => item.id);
        if (!ids.length) setBlockedIds(new Set());
        else {
          const response = await readBlockers({ids}).catch(() => null);
          if (id === sessionsRequest.current && response && "blockedIds" in response) setBlockedIds(new Set(response.blockedIds));
        }
      }
    } catch {
      if (id === sessionsRequest.current) setItems(null);
    } finally {
      if (id === sessionsRequest.current) setSessionsBusy(false);
    }
  }, [list, readBlockers]);

  useEffect(() => {
    void reloadOverview();
    void reloadSessions();
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => {overviewRequest.current++; sessionsRequest.current++; clearInterval(timer);};
  }, [reloadOverview, reloadSessions]);

  const sessionsFailed = !sessionsBusy && items === null;
  useEffect(() => {
    let active = true;
    if (!overviewFailed || !sessionsFailed) setRpcDown(false);
    else {
      void Promise.allSettled([readSettings({}), readDiagnostics({})]).then(results => {
        if (active) setRpcDown(results.every(result => result.status === "rejected"));
      });
    }
    return () => {active = false;};
  }, [overviewFailed, sessionsFailed, readSettings, readDiagnostics]);

  function cancelArchive() {
    if (!pending.current) setSelected(null);
  }

  async function confirmArchive() {
    if (!selected || pending.current) return;
    pending.current = true;
    setArchiving(true);
    setArchiveError(false);
    try {
      const result = await archiveRpc({id: selected.id});
      setArchiveError(!("ok" in result && result.ok));
    } catch {
      setArchiveError(true);
    } finally {
      pending.current = false;
      setArchiving(false);
      setSelected(null);
      await reloadSessions();
    }
  }

  const all = items ?? [];
  const groups: Record<Filter, SessionItem[]> = {
    all, running: all.filter(item => item.state === "running"), problems: all.filter(item => item.state !== "running"),
  };
  const counts = {all: groups.all.length, running: groups.running.length, problems: groups.problems.length};
  const visible = groups[filter];
  const openAgent = navigation?.openAgent;
  const rowActions: RowActions = {
    tokens, now, blockedIds, archiving,
    open: typeof openAgent === "function" ? item => item.agentRef && openAgent({agentId: item.agentRef.agentId}) : null,
    archive: item => setSelected(item),
    clean: go ? () => go(SCREEN_IDS.cleanup) : null,
  };
  const refreshAll = () => {void reloadOverview(true); void reloadSessions();};
  const sessionsTrailing = <Button tokens={tokens} variant="ghost" label={compact ? "" : "刷新"} accessibilityLabel="刷新会话" icon="RefreshCw" busy={sessionsBusy} onPress={() => void reloadSessions()}/>;
  let sessionBody;
  if (sessionsBusy && !items) sessionBody = <Card tokens={tokens}><LoadingState tokens={tokens} label="正在读取会话…"/></Card>;
  else if (!items) sessionBody = <ErrorState tokens={tokens} title="读不到会话列表" detail="稍后再试一次；如果一直这样，请重启 Paseo。" onRetry={() => void reloadSessions()}/>;
  else if (!visible.length) sessionBody = <Card tokens={tokens}><EmptyState tokens={tokens} icon={all.length ? "ListFilter" : "MessageSquare"}
    title={all.length ? "这个分组里没有会话" : "还没有终端 Claude 会话"}
    detail={all.length ? undefined : "在 Paseo 里新建一个用「终端 Claude」的会话，它就会出现在这里。"}/></Card>;
  else if (compact) sessionBody = <SessionCards items={visible} {...rowActions}/>;
  else sessionBody = <NativeCard tokens={tokens}><SessionTable items={visible} {...rowActions}/></NativeCard>;

  if (rpcDown) {
    return <Frame theme={theme} layout={layout}>
      <ErrorState tokens={tokens} title="设置和诊断暂时读不到：宿主 RPC 不可用"
        detail="请重启 Paseo，并检查终端 Claude 插件是否已启用。如果仍无法读取，请检查宿主和插件的运行状态。" onRetry={refreshAll}/>
    </Frame>;
  }

  return <Frame theme={theme} layout={layout}>
    <HealthStrip tokens={tokens} data={data} failed={overviewFailed} busy={overviewBusy} reload={refreshAll} now={now} go={go} compact={compact}/>
    <Section title="会话" trailing={sessionsTrailing}>
      <View style={{gap: 12}}>
        {items && all.length ? <FilterChips tokens={tokens} filter={filter} setFilter={setFilter} counts={counts}/> : null}
        {sessionBody}
        {archiveError ? <ErrorState tokens={tokens} title="归档没成功" detail="会话可能已经变了，列表已刷新，请再看一下。"/> : null}
        {!sessionsBusy && items && !blockedIds && groups.problems.some(item => item.state === "failed") ?
          <Text accessibilityRole="alert" style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>暂时确认不了能不能归档，请点「刷新」。</Text> : null}
      </View>
    </Section>
    <Section title="运行环境">
      <Environment tokens={tokens} data={data} busy={overviewBusy} cleanable={cleanable} now={now} go={go} compact={compact}/>
    </Section>
    {selected ? <ConfirmDialog tokens={tokens} title="归档这个会话？" onClose={cancelArchive}>
        <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.body}}>{`「${titleOf(selected)}」会被关掉，对话记录会留着。`}</Text>
        <View style={{flexDirection: "row", justifyContent: "flex-end", gap: 8}}>
          <Button tokens={tokens} label="取消" onPress={cancelArchive} disabled={archiving}/>
          <Button tokens={tokens} variant="primary" label="归档" busy={archiving} onPress={() => void confirmArchive()}/>
        </View>
    </ConfirmDialog> : null}
  </Frame>;
}
