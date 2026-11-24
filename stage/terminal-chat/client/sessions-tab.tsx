import {useCallback, useEffect, useRef, useState} from "react";
import {Modal, Pressable, ScrollView, Text, View} from "react-native";
import {useRpc, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {sessionsArchiveRpc, sessionsListRpc, type SessionItem} from "../shared/sessions-contract";

type Props = PluginSurfaceProps & {now: number; openCleanup?: () => void};
const filters = {all:"全部", running:"运行中", problems:"有问题"} as const;
type Filter = keyof typeof filters;
const filterKeys: readonly Filter[] = ["all", "running", "problems"];
const statuses = {
  running:{label:"运行中", color:"#1b6340"},
  failed:{label:"没能启动", color:"#9a3a31"},
  leftover:{label:"留下的旧记录", color:"#7a4a06"},
};

function startedTime(startedAt: number | null, now: number) {
  if (startedAt === null) return "—";
  const date = new Date(startedAt);
  if (date.toDateString() !== new Date(now).toDateString()) {
    return `${date.getMonth()+1} 月 ${date.getDate()} 日`;
  }
  return `今天 ${String(date.getHours()).padStart(2,"0")}:${String(date.getMinutes()).padStart(2,"0")}`;
}

function titleOf(item: SessionItem) {
  return item.title ?? "（原会话已不在）";
}

export default function SessionsTab({theme, now, layout, navigation, openCleanup}: Props) {
  const {foreground, foregroundMuted, border, surface0, surface1} = theme.colors;
  const [items, setItems] = useState<SessionItem[] | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<SessionItem | null>(null);
  const [busy, setBusy] = useState(true);
  const [archiving, setArchiving] = useState(false);
  const [archiveError, setArchiveError] = useState(false);
  const request = useRef(0);
  const pending = useRef(false);
  const list = useRpc(sessionsListRpc);
  const archive = useRpc(sessionsArchiveRpc);

  const reload = useCallback(async () => {
    const id = ++request.current;
    setBusy(true);
    try {
      const result = await list({});
      if (id === request.current) setItems("items" in result ? result.items : null);
    } catch {
      if (id === request.current) setItems(null);
    } finally {
      if (id === request.current) setBusy(false);
    }
  }, [list]);
  useEffect(() => {
    void reload();
    return () => {request.current++;};
  }, [reload]);

  function cancelArchive() {
    if (!pending.current) setSelected(null);
  }

  async function confirmArchive() {
    if (!selected || pending.current) return;
    pending.current = true;
    setArchiving(true);
    setArchiveError(false);
    try {
      const result = await archive({id:selected.id});
      setArchiveError(!("ok" in result && result.ok));
    } catch {
      setArchiveError(true);
    } finally {
      pending.current = false;
      setArchiving(false);
      setSelected(null);
      await reload();
    }
  }

  const all = items ?? [];
  const running = all.filter(item => item.state === "running");
  const problems = all.filter(item => item.state !== "running");
  const groups = {all, running, problems};
  const columnWidths = [0, 126, 104, 72];
  const cell = {paddingHorizontal:10, paddingVertical:10};
  const buttonStyle = {borderWidth:1, borderColor:border, borderRadius:8, paddingHorizontal:10, paddingVertical:6};
  const button = (label: string, onPress: () => void, disabled = false) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={buttonStyle}>
      <Text style={{color:foreground, fontSize:13}}>{label}</Text>
    </Pressable>
  );
  const message = busy ? "读取中…" : items ? "还没有会话" : "读取会话失败";

  return <View style={{gap:16}}>
    {items ? <View style={{flexDirection:"row", flexWrap:"wrap", gap:8}}>
      {filterKeys.map(key => {
        const label = `${filters[key]} ${groups[key].length}`;
        return <Pressable key={key} accessibilityRole="button" accessibilityLabel={label}
          accessibilityState={{selected:filter === key}} onPress={() => setFilter(key)}
          style={{...buttonStyle, borderRadius:99, backgroundColor:filter === key ? foreground : surface0}}>
          <Text style={{color:filter === key ? surface0 : foreground, fontSize:13}}>{label}</Text>
        </Pressable>;
      })}
    </View> : null}
    <View style={{borderWidth:1, borderColor:border, borderRadius:12, overflow:"hidden"}}>
      <ScrollView horizontal>
        <View style={{flexGrow:1, minWidth:layout.compact ? 460 : 540}}>
          <View style={{flexDirection:"row", backgroundColor:surface1}}>
            {["会话","状态","开始于","操作"].map((label, index) => <Text key={label}
              style={{...cell, color:foregroundMuted, fontSize:13, flex:index ? undefined : 1,
                width:index ? columnWidths[index] : undefined}}>{label}</Text>)}
          </View>
          {groups[filter].length === 0 ? <Text style={{...cell, color:foregroundMuted}}>{message}</Text> : null}
          {groups[filter].map(item => {
            const status = statuses[item.state];
            const ref = item.agentRef;
            return <View key={item.id} style={{flexDirection:"row", alignItems:"center", borderTopWidth:1, borderColor:border}}>
              <View style={{...cell, flex:1, gap:3}}>
                <Text style={{color:foreground, fontWeight:"500"}}>{titleOf(item)}</Text>
                {item.cwd ? <Text numberOfLines={1} style={{color:foregroundMuted, fontSize:12}}>{item.cwd}</Text> : null}
              </View>
              <View style={{...cell, width:columnWidths[1], flexDirection:"row", alignItems:"center", gap:6}}>
                <View style={{width:7, height:7, borderRadius:4, backgroundColor:status.color}}/>
                <Text style={{color:foreground}}>{status.label}</Text>
              </View>
              <Text style={{...cell, width:columnWidths[2], color:foregroundMuted}}>{startedTime(item.startedAt, now)}</Text>
              <View style={{...cell, width:columnWidths[3], alignItems:"flex-end"}}>
                {item.state === "running" && ref && navigation ? button("打开", () => navigation.openAgent(ref)) : null}
                {item.state === "failed" ? button("归档", () => setSelected(item), archiving) : null}
                {item.state === "leftover" && openCleanup ? button("去清理", openCleanup) : null}
              </View>
            </View>;
          })}
        </View>
      </ScrollView>
    </View>
    <Text style={{color:foregroundMuted, fontSize:13}}>归档会关掉这个会话，对话记录会留着。</Text>
    {archiveError ? <Text accessibilityRole="alert" style={{color:foreground}}>归档失败</Text> : null}
    {selected ? <Modal transparent visible onRequestClose={cancelArchive}>
      <View style={{flex:1, backgroundColor:"#0006", justifyContent:"center", alignItems:"center", padding:20}}>
        <View accessibilityViewIsModal style={{width:"100%", maxWidth:460, backgroundColor:surface0,
          borderColor:border, borderWidth:1, borderRadius:12, padding:20, gap:16}}>
          <Text style={{color:foreground}}>{`归档「${titleOf(selected)}」？会关掉这个会话，对话记录会留着。`}</Text>
          <View style={{flexDirection:"row", justifyContent:"flex-end", gap:8}}>
            {button("取消", cancelArchive, archiving)}
            {button("归档", confirmArchive, archiving)}
          </View>
        </View>
      </View>
    </Modal> : null}
  </View>;
}
