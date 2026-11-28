import {Component, Suspense, lazy, type ComponentType, type ReactNode} from "react";
import {ScrollView, Text, View} from "react-native";
import {useRpc, type PluginClientContext, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {defineRpc, defineSettings, settingsRpc} from "@getpaseo/plugin";
import {z} from "zod";
import {SCREEN_IDS, adminIcon} from "./client/admin-icon";

type Icon = string | {svg: string};
type ScreenComponent = ComponentType<PluginSurfaceProps & {go?: (screenId: string) => void}>;

const StatusScreen = lazy(() => import("./client/status-screen"));
const SettingsScreen = lazy(() => import("./client/settings-screen"));
const CleanupScreen = lazy(() => import("./client/maintenance-screens").then(module => ({default: module.CleanupScreen})));
const VersionsScreen = lazy(() => import("./client/maintenance-screens").then(module => ({default: module.VersionsScreen})));
const probeContract = {name: "overview", input: z.object({}), output: z.unknown()};

export const SCREENS: ReadonlyArray<{id: string; title: string; icon: Icon; Component: ScreenComponent}> = [
  {id: SCREEN_IDS.status, title: "状态与会话", icon: adminIcon, Component: StatusScreen},
  {id: SCREEN_IDS.settings, title: "设置", icon: "SlidersHorizontal", Component: SettingsScreen},
  {id: SCREEN_IDS.cleanup, title: "清理与维护", icon: "Trash2", Component: CleanupScreen},
  {id: SCREEN_IDS.versions, title: "版本与更新", icon: "History", Component: VersionsScreen},
];

class RpcUnavailable extends Error {}

function RpcProbe({children}: {children: ReactNode}) {
  try {
    if (typeof defineRpc !== "function" || typeof defineSettings !== "function" || typeof settingsRpc !== "function" ||
        typeof useRpc !== "function" || typeof useRpc(probeContract) !== "function") throw new RpcUnavailable();
  } catch (error) {
    if (error instanceof RpcUnavailable || (error instanceof Error && /useRpc.*(?:context|plugin surface)/i.test(error.message))) throw new RpcUnavailable();
    throw error;
  }
  return children;
}

export function RpcUnavailableNotice({theme}: {theme: PluginSurfaceProps["theme"]}) {
  const {foreground, foregroundMuted, surface0, surface1, border} = theme.colors;
  return <ScrollView style={{flex: 1, backgroundColor: surface0}} contentContainerStyle={{paddingVertical: 8}}>
    <View accessibilityRole="alert" style={{gap: 6, padding: 16, borderRadius: 12, borderWidth: 1, borderColor: border, backgroundColor: surface1}}>
      <Text style={{color: foreground, fontWeight: "600", fontSize: 15}}>设置和诊断暂时读不到：宿主 RPC 不可用</Text>
      <Text style={{color: foregroundMuted, fontSize: 13}}>请重启 Paseo，并检查终端 Claude 插件是否已启用。如果仍无法读取，请检查宿主和插件的运行状态。</Text>
    </View>
  </ScrollView>;
}

class RpcBoundary extends Component<{children: ReactNode; theme: PluginSurfaceProps["theme"]}, {unavailable: boolean}> {
  state = {unavailable: false};
  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof RpcUnavailable)) throw error;
    return {unavailable: true};
  }
  render() {
    if (!this.state.unavailable) return this.props.children;
    return <RpcUnavailableNotice theme={this.props.theme}/>;
  }
}

export function protectScreen(Screen: ScreenComponent, go: (screenId: string) => void) {
  return function ProtectedScreen(props: PluginSurfaceProps) {
    return <RpcBoundary theme={props.theme}><RpcProbe><Suspense fallback={null}><Screen {...props} go={go}/></Suspense></RpcProbe></RpcBoundary>;
  };
}

export default function contribute(client: PluginClientContext) {
  const go = (screenId: string) => {
    try {
      if (typeof client.openSettings === "function") client.openSettings(screenId);
    } catch {
      return;
    }
  };
  const removers = SCREENS.map(({id, title, icon, Component}) => client.addSettingsScreen({
    id, title, icon, Component: protectScreen(Component, go),
  }));
  const removeCommand = client.addCommandCenterItem({
    id: SCREEN_IDS.status, title: "终端 Claude", icon: "Settings", context: "global",
    onSelect({openSettings}) { openSettings(SCREEN_IDS.status); },
  });
  return () => {
    removeCommand?.();
    for (const remove of [...removers].reverse()) remove?.();
  };
}
