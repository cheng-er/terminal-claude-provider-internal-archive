import {Component, type ReactNode} from "react";
import {ScrollView, Text, View} from "react-native";
import {useRpc, type PluginClientContext, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {overviewRpc} from "./shared/admin-contract";
import AdminScreen from "./client/admin-screen";
import {adminIcon} from "./client/admin-icon";

class RpcUnavailable extends Error {}

function RpcProbe({children}: {children: ReactNode}) {
  try {
    if (typeof useRpc !== "function" || typeof useRpc(overviewRpc) !== "function") throw new RpcUnavailable();
  } catch {
    throw new RpcUnavailable();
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
  return <RpcBoundary theme={props.theme}><RpcProbe><AdminScreen {...props}/></RpcProbe></RpcBoundary>;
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
