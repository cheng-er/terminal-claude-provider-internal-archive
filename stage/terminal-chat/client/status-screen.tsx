import {useCallback, useEffect, useRef, useState} from "react";
import {Pressable, Text, View} from "react-native";
import {useRpc} from "@getpaseo/plugin/client";
import {overviewRpc, type OverviewData} from "../shared/admin-contract";
import {cleanupPreviewRpc} from "../shared/cleanup-contract";
import {runtimeDiagnosticsRpc, runtimeSettingsRpc} from "../shared/settings-contract";
import {sessionsArchiveBlockersRpc, sessionsArchiveRpc, sessionsListRpc, type SessionItem} from "../shared/sessions-contract";
import type {Tokens, Tone} from "./theme-tokens";
import {
  Button, Card, CardEmpty, ConfirmDialog, ErrorState, Frame, InfoRow, LoadingState, NativeCard,
  Pill, Row, SCREEN_IDS, Section, duration, monthDay, relativeTime, useTokens, type ScreenProps,
} from "./ui-kit";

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
const titleOf = (item: SessionItem) => item.title ?? "原会话已不在";

export function healthSummary(data: OverviewData | null, failed: boolean) {
  if (!data) return {tone: "danger" as Tone, title: failed ? "读不到运行状态" : "正在检查…", lines: failed ? ["请点「重新检查」再试一次。"] : []};
  const health = HEALTH[data.status];
  const lines = data.reasons.map(r => r !== "PASEO_UNTESTED" ? REASONS[r]
    : data.paseo.version ? `Paseo 已升级到 ${data.paseo.version}，这个版本还没测试过，目前可以正常使用。`
    : "读不到 Paseo 的版本号，目前可以正常使用。");
  return {tone: health.tone, title: health.title, lines};
}

function HealthStrip({tokens, data, failed, busy, reload, now, go, compact}: {
  tokens: Tokens; data: OverviewData | null; failed: boolean; busy: boolean; reload: () => void; now: number;
  go?: (id: string) => void; compact: boolean;
}) {
  const summary = healthSummary(data, failed), tone = tokens.tones[summary.tone], service = data?.service;
  const meta = [
    service?.running ? (service.since === null ? "后台服务运行中" : "后台服务已运行 " + duration(service.since, now)) : null,
    data ? "检查于 " + relativeTime(data.checkedAt, now) : null,
  ].filter(Boolean).join(" · ");
  const tinted = Boolean(data || failed);
  return <View accessibilityRole="summary" style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16,
    paddingVertical: 14, borderRadius: tokens.radius.card, borderWidth: 1,
    borderColor: tinted ? tone.border : tokens.colors.border, backgroundColor: tinted ? tone.background : tokens.colors.surface1}}>
    <View style={{width: 10, height: 10, borderRadius: 5, backgroundColor: tinted ? tone.dot : tokens.colors.foregroundMuted}}/>
    <View style={{flex: 1, minWidth: 0, gap: 3}}>
      <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.title, fontWeight: "600"}}>{summary.title}</Text>
      {summary.lines.map(line => <Text key={line} style={{color: tokens.colors.foreground, fontSize: tokens.font.small}}>{line}</Text>)}
      {meta ? <Text style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.tiny}}>{meta}</Text> : null}
      {data?.reasons.includes("PASEO_UNTESTED") && go ? <Pressable accessibilityRole="link" onPress={() => go(SCREEN_IDS.versions)}>
        <Text style={{color: tone.foreground, fontSize: tokens.font.small, fontWeight: "500"}}>出问题时怎么退回 ›</Text>
      </Pressable> : null}
    </View>
    <Button tokens={tokens} label={compact ? "" : busy ? "检查中" : "重新检查"} accessibilityLabel="重新检查"
      icon="RefreshCw" busy={busy} onPress={reload}/>
  </View>;
}

function FilterChips({tokens, filter, setFilter, counts}: {
  tokens: Tokens; filter: Filter; setFilter: (v: Filter) => void; counts: Record<Filter, number>;
}) {
  const {colors} = tokens;
  return <View accessibilityRole="tablist" style={{flexDirection: "row", gap: 6, flexWrap: "wrap"}}>
    {FILTER_KEYS.map(key => {
      const active = filter === key, label = `${FILTERS[key]} ${counts[key]}`;
      return <Pressable key={key} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{selected: active}}
        onPress={() => setFilter(key)} style={{paddingHorizontal: 12, minHeight: 28, justifyContent: "center",
          borderRadius: tokens.radius.pill, borderWidth: 1,
          borderColor: active ? colors.accent : colors.border, backgroundColor: active ? tokens.selected : "transparent"}}>
        <Text numberOfLines={1} style={{color: active ? colors.foreground : colors.foregroundMuted,
          fontSize: tokens.font.small, fontWeight: active ? "600" : "400"}}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

type RowActions = {
  tokens: Tokens; now: number; blockedIds: Set<string> | null; archiving: boolean;
  open: ((item: SessionItem) => void) | null; archive: (item: SessionItem) => void; clean: (() => void) | null;
};

function Actions({item, tokens, blockedIds, archiving, open, archive, clean}: RowActions & {item: SessionItem}) {
  if (item.state === "running") {
    return open && item.agentRef ? <Button tokens={tokens} label="打开" icon="ExternalLink" onPress={() => open(item)}/> : null;
  }
  if (item.state === "failed") return <Button tokens={tokens} label="归档" icon="Archive" onPress={() => archive(item)}
    disabled={archiving || !blockedIds || blockedIds.has(item.id)}/>;
  return clean ? <Button tokens={tokens} label="去清理" icon="Trash2" onPress={clean}/> : null;
}

const rowHint = (item: SessionItem, blockedIds: Set<string> | null) =>
  blockedIds?.has(item.id) ? "下面还有子会话，请先在 Paseo 里处理"
    : item.state === "running" ? (item.terminalVisible === true ? "终端窗口可见" : null) : (item.failureHint ?? null);

function SessionList({items, compact, tokens, now, ...actions}: RowActions & {items: SessionItem[]; compact: boolean}) {
  const {colors} = tokens, muted = (size: number) => ({color: colors.foregroundMuted, fontSize: size});
  const titleStyle = (item: SessionItem, weight: "500" | "600") => ({
    color: item.title ? colors.foreground : colors.foregroundMuted, fontSize: tokens.font.body, fontWeight: weight,
  });
  if (compact) {
    return <View style={{gap: 10}}>
      {items.map(item => {
        const state = STATES[item.state], hint = rowHint(item, actions.blockedIds);
        return <Card key={item.id} tokens={tokens}>
          <Row>
            <Text numberOfLines={1} style={{flex: 1, ...titleStyle(item, "600")}}>{titleOf(item)}</Text>
            <Pill tokens={tokens} tone={state.tone} label={state.label}/>
          </Row>
          {item.cwd ? <Text numberOfLines={1} style={muted(tokens.font.tiny)}>{item.cwd}</Text> : null}
          {hint ? <Text style={muted(tokens.font.tiny)}>{hint}</Text> : null}
          <Row>
            <Text style={{flex: 1, ...muted(tokens.font.small)}}>最近活动 {relativeTime(item.lastActivityAt ?? item.startedAt, now)}</Text>
            <Actions item={item} tokens={tokens} now={now} {...actions}/>
          </Row>
        </Card>;
      })}
    </View>;
  }
  const head = {...muted(tokens.font.tiny), fontWeight: "500" as const};
  return <NativeCard tokens={tokens}><View style={{width: "100%"}}>
    <Row gap={12} style={{paddingHorizontal: 16, paddingVertical: 10, backgroundColor: tokens.hover}}>
      <Text style={{...head, flex: 1}}>会话</Text>
      <Text style={{...head, width: 96}}>状态</Text>
      <Text style={{...head, width: 108}}>最近活动</Text>
      <Text style={{...head, width: 104, textAlign: "right"}}>操作</Text>
    </Row>
    {items.map(item => {
      const state = STATES[item.state], hint = rowHint(item, actions.blockedIds);
      return <Row key={item.id} gap={12}
        style={{paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderColor: colors.border, minHeight: 60}}>
        <View style={{flex: 1, minWidth: 0, gap: 3}}>
          <Text numberOfLines={1} style={titleStyle(item, "500")}>{titleOf(item)}</Text>
          {item.cwd ? <Text numberOfLines={1} style={muted(tokens.font.tiny)}>{item.cwd}</Text> : null}
          {hint ? <Text numberOfLines={1} style={muted(tokens.font.tiny)}>{hint}</Text> : null}
        </View>
        <View style={{width: 96}}><Pill tokens={tokens} tone={state.tone} label={state.label}/></View>
        <Text numberOfLines={1} style={{width: 108, ...muted(tokens.font.small)}}>
          {relativeTime(item.lastActivityAt ?? item.startedAt, now)}
        </Text>
        <View style={{width: 104, alignItems: "flex-end"}}><Actions item={item} tokens={tokens} now={now} {...actions}/></View>
      </Row>;
    })}
  </View></NativeCard>;
}

function Environment({tokens, data, busy, cleanable, now, go, compact}: {
  tokens: Tokens; data: OverviewData | null; busy: boolean; cleanable: number | null; now: number;
  go?: (id: string) => void; compact: boolean;
}) {
  const labelWidth = compact ? 72 : 104, dash = busy ? "—" : "读取失败";
  const service = data?.service, installed = data?.plugin.installedAt ?? null, paseo = data?.paseo, claude = data?.claude;
  const navBtn = (label: string, onPress: () => void) => (
    <Button tokens={tokens} variant="ghost" label={compact ? "" : label}
      accessibilityLabel={label} icon="ChevronRight" onPress={onPress}/>
  );
  const rows = [
    {label: "Paseo", value: paseo?.version ?? (data ? "读不到版本" : dash),
      trailing: paseo?.version
        ? <Pill tokens={tokens} tone={paseo.tested ? "success" : "warning"} label={paseo.tested ? "已测试" : "未测试"}/>
        : null},
    {label: "Claude", value: claude?.version ?? (data ? "读不到版本" : dash),
      trailing: data ? <Pill tokens={tokens} tone={claude?.usable ? "success" : "danger"} label={claude?.usable ? "可以使用" : "用不了"}/> : null},
    {label: "后台服务", value: !service ? dash : service.running === null ? "读不到状态" : !service.running ? "没有运行" : "运行中",
      detail: service?.running && service.since !== null ? "已持续 " + duration(service.since, now) : null,
      trailing: service ? <Pill tokens={tokens} tone={service.running ? "success" : service.running === null ? "neutral" : "danger"}
        label={service.running ? "正常" : service.running === null ? "未知" : "停止"}/> : null},
    {label: "插件版本", value: installed !== null ? monthDay(installed) + "版" : data ? "—" : dash,
      detail: data?.plugin.commit?.slice(0, 7) ?? null,
      trailing: go ? navBtn("版本与更新", () => go(SCREEN_IDS.versions)) : null},
    {label: "待清理", value: cleanable === null ? "—" : cleanable === 0 ? "没有" : cleanable + " 项",
      trailing: go && cleanable ? navBtn("去清理", () => go(SCREEN_IDS.cleanup)) : null},
  ];
  return <NativeCard tokens={tokens}>
    {rows.map(r => (
      <InfoRow key={r.label} tokens={tokens} labelWidth={labelWidth}
        label={r.label} value={r.value} detail={r.detail} trailing={r.trailing}/>
    ))}
  </NativeCard>;
}

export default function StatusScreen({theme, layout, navigation, go}: ScreenProps) {
  const tokens = useTokens(theme), compact = !!layout?.compact;
  const readOverview = useRpc(overviewRpc), list = useRpc(sessionsListRpc), readBlockers = useRpc(sessionsArchiveBlockersRpc);
  const archiveRpc = useRpc(sessionsArchiveRpc), preview = useRpc(cleanupPreviewRpc);
  const readSettings = useRpc(runtimeSettingsRpc.read), readDiagnostics = useRpc(runtimeDiagnosticsRpc);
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
  const overviewReq = useRef(0), sessionsReq = useRef(0), pending = useRef(false);

  const reloadOverview = useCallback(async (fresh = false) => {
    const id = ++overviewReq.current;
    setOverviewBusy(true); setOverviewFailed(false);
    const previewWork = Promise.resolve().then(() => preview(fresh ? {refresh: true} : {}));
    try {
      const m = await readOverview({});
      if (id === overviewReq.current) { setData("status" in m ? m : null); setOverviewFailed(!("status" in m)); }
    } catch { if (id === overviewReq.current) { setData(null); setOverviewFailed(true); } }
    finally { if (id === overviewReq.current) { setOverviewBusy(false); setNow(Date.now()); } }
    try { const m = await previewWork; if (id === overviewReq.current) setCleanable("groups" in m ? m.cleanableCount : null); }
    catch { if (id === overviewReq.current) setCleanable(null); }
  }, [readOverview, preview]);

  const reloadSessions = useCallback(async () => {
    const id = ++sessionsReq.current;
    setSessionsBusy(true); setBlockedIds(null);
    try {
      const res = await list({});
      if (id !== sessionsReq.current) return;
      setItems("items" in res ? res.items : null);
      if ("items" in res) {
        const ids = res.items.filter(i => i.state === "failed").map(i => i.id);
        if (!ids.length) setBlockedIds(new Set());
        else {
          const r = await readBlockers({ids}).catch(() => null);
          if (id === sessionsReq.current && r && "blockedIds" in r) setBlockedIds(new Set(r.blockedIds));
        }
      }
    } catch { if (id === sessionsReq.current) setItems(null); }
    finally { if (id === sessionsReq.current) setSessionsBusy(false); }
  }, [list, readBlockers]);

  useEffect(() => {
    void reloadOverview(); void reloadSessions();
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => { overviewReq.current++; sessionsReq.current++; clearInterval(timer); };
  }, [reloadOverview, reloadSessions]);

  const sessionsFailed = !sessionsBusy && items === null;
  useEffect(() => {
    let active = true;
    if (!overviewFailed || !sessionsFailed) setRpcDown(false);
    else {
      void Promise.allSettled([readSettings({}), readDiagnostics({})]).then(r => {
        if (active) setRpcDown(r.every(x => x.status === "rejected"));
      });
    }
    return () => { active = false; };
  }, [overviewFailed, sessionsFailed, readSettings, readDiagnostics]);

  async function confirmArchive() {
    if (!selected || pending.current) return;
    pending.current = true; setArchiving(true); setArchiveError(false);
    try { const r = await archiveRpc({id: selected.id}); setArchiveError(!("ok" in r && r.ok)); }
    catch { setArchiveError(true); }
    finally { pending.current = false; setArchiving(false); setSelected(null); await reloadSessions(); }
  }

  const all = items ?? [];
  const groups: Record<Filter, SessionItem[]> = {
    all, running: all.filter(i => i.state === "running"), problems: all.filter(i => i.state !== "running"),
  };
  const counts = {all: groups.all.length, running: groups.running.length, problems: groups.problems.length};
  const visible = groups[filter], openAgent = navigation?.openAgent;
  const rowActions: RowActions = {
    tokens, now, blockedIds, archiving, archive: setSelected, clean: go ? () => go(SCREEN_IDS.cleanup) : null,
    open: typeof openAgent === "function" ? item => item.agentRef && openAgent({agentId: item.agentRef.agentId}) : null,
  };
  const refreshAll = () => { void reloadOverview(true); void reloadSessions(); };

  if (rpcDown) {
    return <Frame theme={theme} layout={layout}>
      <ErrorState tokens={tokens} title="设置和诊断暂时读不到：宿主 RPC 不可用"
        detail="请重启 Paseo，并检查终端 Claude 插件是否已启用。如果仍无法读取，请检查宿主和插件的运行状态。" onRetry={refreshAll}/>
    </Frame>;
  }
  const sessionBody = sessionsBusy && !items
    ? <Card tokens={tokens}><LoadingState tokens={tokens} label="正在读取会话…"/></Card>
    : !items ? <ErrorState tokens={tokens} title="读不到会话列表" detail="稍后再试一次；如果一直这样，请重启 Paseo。" onRetry={() => void reloadSessions()}/>
    : !visible.length ? <CardEmpty tokens={tokens} icon={all.length ? "ListFilter" : "MessageSquare"}
      title={all.length ? "这个分组里没有会话" : "还没有终端 Claude 会话"}
      detail={all.length ? undefined : "在 Paseo 里新建一个用「终端 Claude」的会话，它就会出现在这里。"}/>
    : <SessionList items={visible} compact={compact} {...rowActions}/>;

  return <Frame theme={theme} layout={layout}>
    <HealthStrip tokens={tokens} data={data} failed={overviewFailed} busy={overviewBusy}
      reload={refreshAll} now={now} go={go} compact={compact}/>
    <Section title="会话" trailing={<Button tokens={tokens} variant="ghost" label={compact ? "" : "刷新"} accessibilityLabel="刷新会话"
      icon="RefreshCw" busy={sessionsBusy} onPress={() => void reloadSessions()}/>}>
      <View style={{gap: 12}}>
        {items && all.length ? <FilterChips tokens={tokens} filter={filter} setFilter={setFilter} counts={counts}/> : null}
        {sessionBody}
        {archiveError ? <ErrorState tokens={tokens} title="归档没成功" detail="会话可能已经变了，列表已刷新，请再看一下。"/> : null}
        {!sessionsBusy && items && !blockedIds && groups.problems.some(i => i.state === "failed") ?
          <Text accessibilityRole="alert" style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>
            暂时确认不了能不能归档，请点「刷新」。
          </Text> : null}
      </View>
    </Section>
    <Section title="运行环境">
      <Environment tokens={tokens} data={data} busy={overviewBusy} cleanable={cleanable} now={now} go={go} compact={compact}/>
    </Section>
    {selected ? <ConfirmDialog tokens={tokens} title="归档这个会话？" onClose={() => { if (!pending.current) setSelected(null); }}
      confirm={{label: "归档", busy: archiving, cancelDisabled: archiving, onConfirm: () => void confirmArchive()}}>
      <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.body}}>{`「${titleOf(selected)}」会被关掉，对话记录会留着。`}</Text>
    </ConfirmDialog> : null}
  </Frame>;
}
