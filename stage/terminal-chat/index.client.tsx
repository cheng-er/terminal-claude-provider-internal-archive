import type { PluginClientContext } from "@getpaseo/plugin/client";
import AdminScreen from "./client/admin-screen";
import {adminIcon} from "./client/admin-icon";

const id = "terminal-claude-settings";
export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addSettingsScreen({
    id, title: "终端 Claude", icon: adminIcon, Component: AdminScreen,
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
