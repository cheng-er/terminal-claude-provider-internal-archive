import {Component, Suspense, lazy, type ReactNode} from "react";
import {ScrollView, Text, View} from "react-native";
import {useRpc, type PluginClientContext, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {defineRpc, defineSettings, settingsRpc} from "@getpaseo/plugin";
import {z} from "zod";
import {adminIcon} from "./client/admin-icon";

const AdminScreen = lazy(() => import("./client/admin-screen"));
const probeContract = {name: "overview", input: z.object({}), output: z.unknown()};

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

class RpcBoundary extends Component<{children: ReactNode; theme: PluginSurfaceProps["theme"]}, {unavailable: boolean}> {
  state = {unavailable: false};
  static getDerivedStateFromError(error: unknown) {
    if (!(error instanceof RpcUnavailable)) throw error;
    return {unavailable: true};
  }
  render() {
    if (!this.state.unavailable) return this.props.children;
    const {foreground, foregroundMuted, surface0} = this.props.theme.colors;
    return <ScrollView style={{flex: 1, backgroundColor: surface0}} contentContainerStyle={{padding: 24}}>
      <View style={{gap: 12}}>
        <Text accessibilityRole="alert" style={{color: foreground, fontWeight: "600"}}>设置和诊断暂时读不到：宿主 RPC 不可用</Text>
        <Text style={{color: foregroundMuted}}>请重启 Paseo，并检查终端 Claude 插件是否已启用。如果仍无法读取，请检查宿主和插件的运行状态。</Text>
      </View>
    </ScrollView>;
  }
}

function RpcProtectedAdminScreen(props: PluginSurfaceProps) {
  return <RpcBoundary theme={props.theme}><RpcProbe><Suspense fallback={null}><AdminScreen {...props}/></Suspense></RpcProbe></RpcBoundary>;
}

const id = "terminal-claude-settings";
export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addSettingsScreen({
    id, title: "终端 Claude", icon: adminIcon, Component: RpcProtectedAdminScreen,
  });
  const removeCommand = client.addCommandCenterItem({
    id, title: "终端 Claude", icon: "Settings", context: "global",
    onSelect({openSettings}) { openSettings(id); },
  });
  return () => {
    removeCommand?.();
    removeScreen?.();
  };
}
