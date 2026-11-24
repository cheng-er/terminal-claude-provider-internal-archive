import {useEffect, useState} from "react";
import {Text, View} from "react-native";
import {useRpc, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {versionsRpc, type VersionsData} from "../shared/versions-contract";

const rollbackText = {
  switched: ["不能一键退回", "换过一次版本后不支持一键退回，只能从备份手动恢复。"],
  available: ["可以退回", "可以用部署工具退回上一个版本，要先关掉 Paseo。"],
  unknown: ["不确定", "看不出能不能一键退回，需要时先从备份手动恢复。"],
};

const monthDay = (date: Date) => `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
const clock = (date: Date) => [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");

export default function VersionsTab({theme, layout, now}: PluginSurfaceProps & {now: number}) {
  const read = useRpc(versionsRpc);
  const [data, setData] = useState<VersionsData | null>(null);
  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const result = await read({});
        if (active) setData("commit" in result ? result : null);
      } catch {
        if (active) setData(null);
      }
    }
    void refresh();
    return () => {active = false;};
  }, [read]);

  const {foreground, foregroundMuted, border, surface1} = theme.colors;
  const card = {borderWidth: 1, borderColor: border, backgroundColor: surface1, borderRadius: 12, padding: 16, gap: 8};
  const muted = {color: foregroundMuted, fontSize: 13};
  const heading = {color: foreground, fontSize: 18, fontWeight: "600" as const};
  const installedAt = data?.installedAt.value;
  const date = installedAt == null ? null : new Date(installedAt);
  const today = date?.toDateString() === new Date(now).toDateString();
  const commit = data?.commit.value?.slice(0, 7);
  const change = data?.latestChange.value;
  const [rollback, detail] = rollbackText[data?.rollback.value ?? "unknown"];
  return <View style={{gap: 18}}>
    <View style={{flexDirection: layout.compact ? "column" : "row", gap: 12}}>
      <View style={{...card, flex: 1}}>
        <Text style={muted}>当前版本</Text>
        <View style={{flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 8}}>
          <Text style={heading}>{date ? monthDay(date) + "版" : "—"}</Text>
          {commit ? <Text style={{color: foregroundMuted, fontSize: 12}}>{commit}</Text> : null}
        </View>
        <Text style={muted}>{date ? (today ? "今天 " + clock(date) : monthDay(date)) + " 装上" : "—"}</Text>
      </View>
      <View style={{...card, flex: 1, ...(data?.rollback.value === "switched" ? {borderColor: "#e8cf92"} : {})}}>
        <Text style={muted}>退回上一个版本</Text>
        <Text style={heading}>{rollback}</Text>
        <Text style={muted}>{detail}</Text>
      </View>
    </View>
    <View style={{gap: 10}}>
      <Text style={{color: foreground, fontWeight: "600"}}>更新记录</Text>
      <View style={card}>
        {date && change ? <>
          <Text style={muted}>{monthDay(date) + " " + clock(date)}</Text>
          <View style={{flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", gap: 8}}>
            <Text style={{color: foreground}}>{change === "installed" ? "首次安装，旧版终端 Claude 换成插件" : "更新到 " + monthDay(date) + "版"}</Text>
            {change === "updated" && commit ? <Text style={{color: foregroundMuted, fontSize: 12}}>{commit}</Text> : null}
          </View>
          <Text style={muted}>仅显示最近一次记录。</Text>
        </> : <Text style={muted}>这里看不到记录</Text>}
      </View>
    </View>
    <View style={{gap: 10}}>
      <Text style={{color: foreground, fontWeight: "600"}}>备份</Text>
      <View style={card}><Text style={muted}>这里看不到记录</Text></View>
    </View>
    <Text style={muted}>更新和退回都要先关掉 Paseo，所以只能在 Paseo 外面操作，这里只显示状态。</Text>
  </View>;
}
