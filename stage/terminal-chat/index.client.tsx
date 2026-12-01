import {Component, Suspense, lazy, useState, type ComponentType, type ReactNode} from "react";
import {Pressable, ScrollView, Text, View} from "react-native";
import {useRpc, type PluginClientContext, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {defineRpc, defineSettings, settingsRpc} from "@getpaseo/plugin";
import {z} from "zod";
import {SCREEN_IDS, adminIcon} from "./client/admin-icon";
import type {ScreenProps} from "./client/ui-kit";

type Icon = string | {svg: string};
type ScreenComponent = ComponentType<ScreenProps>;

const probeContract = {name: "overview", input: z.object({}), output: z.unknown()};
const loadMaint = (key: "CleanupScreen" | "VersionsScreen") =>
  lazy(() => import("./client/maintenance-screens").then(m => ({default: m[key]})));

export const SCREENS: ReadonlyArray<{id: string; title: string; icon: Icon; Component: ScreenComponent}> = [
  {id: SCREEN_IDS.status, title: "状态与会话", icon: adminIcon, Component: lazy(() => import("./client/status-screen"))},
  {id: SCREEN_IDS.settings, title: "设置", icon: "SlidersHorizontal", Component: lazy(() => import("./client/settings-screen"))},
  {id: SCREEN_IDS.cleanup, title: "清理与维护", icon: "Trash2", Component: loadMaint("CleanupScreen")},
  {id: SCREEN_IDS.versions, title: "版本与更新", icon: "History", Component: loadMaint("VersionsScreen")},
];

class RpcUnavailable extends Error {}

function RpcProbe({children}: {children: ReactNode}) {
  try {
    if (typeof defineRpc !== "function" || typeof defineSettings !== "function" || typeof settingsRpc !== "function" ||
        typeof useRpc !== "function" || typeof useRpc(probeContract) !== "function") throw new RpcUnavailable();
  } catch (error) {
    if (error instanceof RpcUnavailable || (error instanceof Error && /useRpc.*(?:context|plugin surface)/i.test(error.message))) {
      throw new RpcUnavailable();
    }
    throw error;
  }
  return children;
}

export function RpcUnavailableNotice({theme, layout}: Pick<PluginSurfaceProps, "theme" | "layout">) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const {foreground, foregroundMuted, surface0, surface1, border} = theme.colors;
  return <ScrollView style={{flex: 1, backgroundColor: surface0}} contentContainerStyle={{paddingTop: layout?.compact ? 8 : 4, paddingBottom: 32}}>
    <View accessibilityRole="alert" style={{maxWidth: 960, gap: 6, padding: 16, borderRadius: 12, borderWidth: 1, borderColor: border, backgroundColor: surface1}}>
      <Text style={{color: foreground, fontWeight: "600"}}>插件页面连不上 Paseo</Text>
      <Text style={{color: foregroundMuted}}>重开 Paseo，再打开「终端 Claude」设置。</Text>
      <Pressable accessibilityRole="button" accessibilityState={{expanded: detailsOpen}} onPress={() => setDetailsOpen(!detailsOpen)}>
        <Text style={{color: foreground}}>查看技术详情</Text>
      </Pressable>
      {detailsOpen ? <Text selectable style={{color: foregroundMuted}}>客户端接口缺失</Text> : null}
    </View>
  </ScrollView>;
}

class RpcBoundary extends Component<Pick<PluginSurfaceProps, "theme" | "layout"> & {children: ReactNode}, {unavailable: boolean}> {
  state = {unavailable: false};
  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof RpcUnavailable)) throw error;
    return {unavailable: true};
  }
  render() {
    return this.state.unavailable ? <RpcUnavailableNotice theme={this.props.theme} layout={this.props.layout}/> : this.props.children;
  }
}

export function protectScreen(Screen: ScreenComponent, go?: ScreenProps["go"]) {
  return function ProtectedScreen(props: PluginSurfaceProps) {
    return <RpcBoundary theme={props.theme} layout={props.layout}><RpcProbe><Suspense fallback={null}><Screen {...props} go={go}/></Suspense></RpcProbe></RpcBoundary>;
  };
}

export default function contribute(client: PluginClientContext) {
  const go = typeof client.openSettings === "function" ? (screenId: string) => {
    if (typeof client.openSettings !== "function") return false;
    try { client.openSettings(screenId); return true; } catch { return false; }
  } : undefined;
  const removers = SCREENS.map(({id, title, icon, Component: Screen}) =>
    client.addSettingsScreen({id, title, icon, Component: protectScreen(Screen, go)}));
  const removeCommand = client.addCommandCenterItem({
    id: SCREEN_IDS.status, title: "终端 Claude", icon: "Settings", context: "global",
    onSelect({openSettings}) { openSettings(SCREEN_IDS.status); },
  });
  return () => { removeCommand?.(); for (const remove of [...removers].reverse()) remove?.(); };
}
