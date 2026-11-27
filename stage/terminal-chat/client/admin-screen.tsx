import {useCallback, useEffect, useRef, useState} from "react";
import {Image, Pressable, ScrollView, Text, View} from "react-native";
import {useRpc, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {Modal} from "@getpaseo/plugin/client/ui";
import {cleanupPreviewRpc} from "../shared/cleanup-contract";
import {runtimeDiagnosticsRpc, runtimeSettingsRpc} from "../shared/settings-contract";
import CleanupTab, {type CleanupData, type CleanupBlocked} from "./cleanup-tab";
import {overviewRpc, type OverviewData} from "../shared/admin-contract";
import {headerIcon} from "./admin-icon";
import SessionsTab from "./sessions-tab";
import SettingsScreen from "./settings-screen";
import VersionsTab from "./versions-tab";

type PageProps = PluginSurfaceProps & {
  data: OverviewData | null;
  cleanup: CleanupData | null;
  cleanupBusy: boolean;
  busy: boolean;
  reload: () => void;
  now: number;
  onSwitchTab: (tabId: string) => void;
};
const labels = {ok: "运行正常", attention: "需要留意", unavailable: "暂时不可用"};
const colors = {ok: "#1b6340", attention: "#855500", unavailable: "#a73532"};
const backgrounds = {ok: "#ecf6f0", attention: "#fff6dc", unavailable: "#fff0ed"};
const reasons = {
  SERVICE_STATUS_UNAVAILABLE: "状态读取失败",
  SERVICE_DOWN: "后台服务没有运行",
  CLAUDE_UNUSABLE: "找不到能用的 Claude",
  PROVIDER_UNAVAILABLE: "终端 Claude 的运行文件或目录不可用",
};

export function OverviewWarningHelp({theme, version, messages, title: heading, reason, onSwitchTab}: Pick<PageProps, "theme" | "onSwitchTab"> & {
  version: string | null;
  messages: readonly string[];
  title?: string;
  reason?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const {foreground, border, surface1} = theme.colors;
  const title = heading ?? (version ? "Paseo 自动升级到了 " + version : "终端 Claude 暂时用不了");
  const button = {borderWidth: 1, borderColor: border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: surface1};
  const details = <View style={{gap: 8}}>
        {version ? <Text style={{color: foreground}}>终端 Claude 还没在这个版本上测试过。目前能用；如果用着出问题，先在「版本与备份」里看怎么恢复。</Text> : <>
          {reason ? <Text style={{color: foreground}}>{reason}</Text> : null}
          {messages.map(message => <Text key={message} style={{color: foreground}}>{message}</Text>)}
          <Text style={{color: foreground}}>如果一直这样，可以在「版本与备份」里看怎么恢复。</Text>
        </>}
        <View style={{flexDirection: "row", flexWrap: "wrap", gap: 8}}>
          <Pressable accessibilityRole="button" onPress={() => {setOpen(false); onSwitchTab("versions");}} style={button}>
            <Text style={{color: foreground}}>去版本与备份</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => setOpen(false)} style={button}>
            <Text style={{color: foreground}}>知道了</Text>
          </Pressable>
        </View>
  </View>;
  return <>
    <Pressable accessibilityRole="button" onPress={() => setOpen(true)}
      style={{...button, borderColor: "#e8cf92", alignSelf: "flex-start"}}>
      <Text style={{color: foreground}}>查看办法</Text>
    </Pressable>
    {open ? Modal && Modal.Content ? <Modal title={title} open={open} onOpenChange={setOpen}>
      <Modal.Content>{details}</Modal.Content>
    </Modal> : <View style={{gap: 8, borderWidth: 1, borderColor: border, borderRadius: 8, padding: 12}}>
      <Text style={{color: foreground, fontWeight: "600"}}>{title}</Text>{details}
    </View> : null}
  </>;
}

function OverviewWarning({data, theme, onSwitchTab}: Pick<PageProps, "data" | "theme" | "onSwitchTab">) {
  const status = data?.status ?? "unavailable";
  const version = status === "attention" ? data?.paseo.version ?? null : null;
  const messages = data ? data.reasons.flatMap(reason => reason === "PASEO_UNTESTED" ? [] : [reasons[reason]]) : ["读取运行情况失败，请重新检查。"];
  const title = version ? "Paseo 自动升级到了 " + version : status === "attention" ? "无法读取 Paseo 版本" : "终端 Claude 暂时用不了";
  const reason = data && data.paseo.version === null && data.reasons.includes("PASEO_UNTESTED") ? "读不到 Paseo 的版本号，没法确认这个版本测试过，目前能用。" : null;
  return <View style={{borderWidth: 1, borderColor: theme.colors.border, backgroundColor: backgrounds[status], borderRadius: 12, padding: 16, gap: 6}}>
    <Text style={{color: colors[status], fontWeight: "600"}}>{title}</Text>
    {version ? <Text style={{color: colors.attention}}>这个版本还没测试过，目前能用。</Text> : reason ? <Text style={{color: colors.attention}}>{reason}</Text> : null}
    {messages.map(message => <Text key={message} style={{color: colors.unavailable}}>{message}</Text>)}
    <OverviewWarningHelp theme={theme} version={version} messages={messages} title={title} reason={reason} onSwitchTab={onSwitchTab}/>
  </View>;
}

function Overview({data, cleanup, cleanupBusy, theme, layout, reload, busy, now, onSwitchTab}: PageProps) {
  const {foreground, foregroundMuted, border, surface1} = theme.colors;
  const card = {borderWidth: 1, borderColor: border, backgroundColor: surface1, borderRadius: 12, padding: 16, gap: 6};
  const status = data?.status;
  const minutes = (since: number) => Math.max(0, Math.floor((now - since) / 60000));
  const duration = (since: number) => {
    const total = minutes(since);
    const units: Array<[number, string]> = [[Math.floor(total / 1440), "天"], [Math.floor(total % 1440 / 60), "小时"], [total % 60, "分钟"]];
    return units.filter(([value]) => value > 0).slice(0, 2).map(([value, label]) => value + " " + label).join(" ") || "0 分钟";
  };
  const date = data?.plugin.installedAt == null ? null : new Date(data.plugin.installedAt);
  const checked = data ? minutes(data.checkedAt) : null;
  const service = data?.service;
  const entries = [
    ["正在运行", data?.sessions.running == null ? "—" : data.sessions.running + " 个会话", data && data.sessions.running === null ? "读取失败" : ""],
    ["待清理", cleanupBusy || !cleanup ? "—" : cleanup.cleanableCount + " 项", !cleanupBusy && !cleanup ? "读取失败" : ""],
    ["Paseo", data?.paseo.version ?? "—", data ? (data.paseo.version === null ? "版本读取失败" : data.paseo.tested ? "已测试过" : "还没测试过") : ""],
    ["Claude", data?.claude.version ?? "—", data ? (data.claude.version === null ? "版本读取失败" : data.claude.usable ? "可以使用" : "用不了") : ""],
  ];
  const rows = [
    ["后台服务", !service ? "—" : service.running === null ? "状态读取失败" : !service.running ? "没有运行" : service.since === null ? "运行中" : "运行中 · 已持续 " + duration(service.since)],
    ["插件版本", date ? (date.getMonth()+1) + " 月 " + date.getDate() + " 日版" : data || busy ? "—" : "读取失败"],
    ["上次检查", checked === null ? "—" : checked === 0 ? "刚刚" : checked + " 分钟前"],
  ];
  return <View style={{gap: 18}}>
    {status === "attention" || status === "unavailable" || (!data && !busy) ? <OverviewWarning data={data} theme={theme} onSwitchTab={onSwitchTab}/> : null}
    <View style={{flexDirection: layout.compact ? "column" : "row", gap: 12}}>
      {entries.map(([title, value, hint]) => <View key={title} style={{...card, flex: 1}}>
        <Text style={{color: foregroundMuted}}>{title}</Text><Text style={{color: foreground, fontSize: 24, fontWeight: "600"}}>{value}</Text>
        {hint ? <Text style={{color: foregroundMuted, fontSize: 12}}>{hint}</Text> : null}
        {title === "待清理" && !cleanupBusy && cleanup && cleanup.cleanableCount > 0 ? <Pressable accessibilityRole="button" onPress={() => onSwitchTab("cleanup")}><Text style={{color: "#20744A"}}>去清理 →</Text></Pressable> : null}
      </View>)}
    </View>
    <Text style={{color: foreground, fontSize: 16, fontWeight: "600"}}>运行情况</Text>
    <View style={{...card, paddingVertical: 0, gap: 0}}>
      {rows.map(([title, value], i) => <View key={title} style={{flexDirection: "row", alignItems: "center", paddingVertical: 12, gap: 8, borderColor: border, borderTopWidth: i ? 1 : 0}}>
        <Text style={{color: foregroundMuted, flex: 1}}>{title}</Text><Text style={{color: foreground}}>{value}</Text>
        {i === 1 && data?.plugin.commit ? <Text style={{color: foregroundMuted, fontSize: 11}}>{data.plugin.commit.slice(0,7)}</Text> : null}
      </View>)}
    </View>
    <Pressable accessibilityRole="button" disabled={busy} onPress={reload} style={{...card, alignSelf: "flex-start", paddingVertical: 8}}>
      <Text style={{color: foreground}}>{busy ? "检查中…" : "重新检查"}</Text>
    </Pressable>
  </View>;
}

const tabs = [
  {id: "overview", title: "概览", Component: Overview},
  {id: "sessions", title: "会话", Component: SessionsTab},
  {id: "cleanup", title: "清理", Component: CleanupTab},
  {id: "settings", title: "设置", Component: SettingsScreen},
  {id: "versions", title: "版本与备份", Component: VersionsTab},
];

export default function AdminScreen(props: PluginSurfaceProps) {
  const {theme, layout} = props;
  const [active, select] = useState(tabs[0].id);
  const onSwitchTab = useCallback((tabId: string) => {
    if (tabs.some(tab => tab.id === tabId)) select(tabId);
  }, []);
  const [data, setData] = useState<OverviewData | null>(null);
  const [busy, setBusy] = useState(true);
  const [cleanup, setCleanup] = useState<CleanupData | null>(null);
  const [cleanupBusy, setCleanupBusy] = useState(true);
  const [overviewFailed, setOverviewFailed] = useState(false);
  const [cleanupFailed, setCleanupFailed] = useState(false);
  const [rpcUnavailable, setRpcUnavailable] = useState(false);
  const [applying, setApplying] = useState(false);
  const pendingCleanup = useRef(false);
  const [cleanupMessage, setCleanupMessage] = useState("");
  const [cleanupSkipped, setCleanupSkipped] = useState<CleanupBlocked[]>([]);
  const cleanupRequest = useRef(0);
  const preview = useRpc(cleanupPreviewRpc);
  const refreshCleanup = useCallback(async (refresh: boolean) => {
    const id = ++cleanupRequest.current;
    setCleanupBusy(true);
    setCleanupFailed(false);
    try {
      const model = await preview(refresh ? {refresh:true} : {});
      if (id === cleanupRequest.current) setCleanup("groups" in model ? model : null);
      return "groups" in model ? model : null;
    } catch {
      if (id === cleanupRequest.current) {setCleanup(null); setCleanupFailed(true);}
      return null;
    } finally {
      if (id === cleanupRequest.current) setCleanupBusy(false);
    }
  }, [preview]);
  const [now, setNow] = useState(Date.now);
  const request = useRef(0);
  const read = useRpc(overviewRpc);
  const reload = useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    setOverviewFailed(false);
    try {
      const model = await read({});
      if (id === request.current) setData("status" in model ? model : null);
    } catch {
      if (id === request.current) {setData(null); setOverviewFailed(true);}
    } finally {
      if (id === request.current) {setBusy(false); setNow(Date.now());}
    }
  }, [read]);
  const readSettings = useRpc(runtimeSettingsRpc.read);
  const readDiagnostics = useRpc(runtimeDiagnosticsRpc);
  useEffect(() => {
    let active = true;
    if (!overviewFailed || !cleanupFailed) {
      setRpcUnavailable(false);
    } else {
      void Promise.allSettled([readSettings({}), readDiagnostics({})]).then(results => {
        if (active) setRpcUnavailable(results.every(result => result.status === "rejected"));
      });
    }
    return () => {active = false;};
  }, [overviewFailed, cleanupFailed, readSettings, readDiagnostics]);
  const reloadAll = useCallback(() => {void reload(); void refreshCleanup(true);}, [reload, refreshCleanup]);
  useEffect(() => {
    void reload();
    void refreshCleanup(false);
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => {request.current++; cleanupRequest.current++; clearInterval(timer);};
  }, [reload, refreshCleanup]);
  const {Component} = tabs.find(item => item.id === active) ?? tabs[0];
  const status = data?.status ?? "unavailable";
  return <ScrollView style={{flex:1, backgroundColor:theme.colors.surface0}} contentContainerStyle={{maxWidth: 920, width: "100%", padding: layout.compact ? 16 : 32, gap: 22}}>
    {rpcUnavailable ? <View accessibilityRole="alert" style={{padding: 12, gap: 8, borderWidth: 1, borderColor: theme.colors.border, borderRadius: 8}}>
      <Text style={{color: theme.colors.foreground, fontWeight: "600"}}>设置和诊断暂时读不到：宿主 RPC 不可用</Text>
      <Text style={{color: theme.colors.foregroundMuted}}>请重启 Paseo，并检查终端 Claude 插件是否已启用。如果仍无法读取，请检查宿主和插件的运行状态。</Text>
    </View> : null}
    <View style={{flexDirection:"row", gap:14, alignItems:"center", flexWrap:"wrap"}}>
      <Image accessibilityLabel="终端 Claude" source={{uri: headerIcon}} style={{width:44,height:44}}/>
      <View style={{flexGrow:1, gap:3}}><Text style={{color:theme.colors.foreground, fontWeight:"600", fontSize:20}}>终端 Claude</Text>
        <Text style={{color:theme.colors.foregroundMuted, fontSize:13}}>在 Paseo 里使用原版 Claude 终端</Text></View>
      {data || !busy ? <View style={{backgroundColor:backgrounds[status], paddingHorizontal:10, paddingVertical:4, borderRadius:18}}>
        <Text style={{color:colors[status]}}>● {labels[status]}</Text></View> : null}
    </View>
    <View accessibilityRole="tablist" style={{flexDirection:"row", gap:4, borderBottomWidth:1, borderColor:theme.colors.border}}>
      {tabs.map(({id,title}) => <Pressable key={id} accessibilityRole="tab" accessibilityState={{selected:active===id}} onPress={() => onSwitchTab(id)}
        style={{paddingHorizontal:16, paddingVertical:9, borderBottomWidth:2, borderColor:active===id ? theme.colors.foreground : "transparent"}}>
        <Text style={{color:active===id ? theme.colors.foreground : theme.colors.foregroundMuted}}>{id === "cleanup" && !cleanupBusy && cleanup && cleanup.cleanableCount > 0 ? <>{title}<Text style={{backgroundColor:theme.colors.foreground, color:theme.colors.surface0, borderRadius:9, fontSize:11}}> {cleanup.cleanableCount} </Text></> : title}</Text>
      </Pressable>)}
    </View>
    <Component {...props} data={data} cleanup={cleanup} cleanupBusy={cleanupBusy} refreshCleanup={refreshCleanup} applying={applying} setApplying={setApplying} pending={pendingCleanup} message={cleanupMessage} setMessage={setCleanupMessage} skipped={cleanupSkipped} setSkipped={setCleanupSkipped} now={now} busy={busy} reload={reloadAll}
      onSwitchTab={onSwitchTab} hasCleanupTab={tabs.some(item => item.id === "cleanup")}/>
  </ScrollView>;
}
