import type { PluginClientContext } from "@getpaseo/plugin/client";
import SettingsScreen, {
  TERMINAL_CLAUDE_SETTINGS_SCREEN_ID,
} from "./provider/client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const removeScreen = client.addScreen({
    id: TERMINAL_CLAUDE_SETTINGS_SCREEN_ID,
    title: "终端 Claude 设置",
    Component: SettingsScreen,
  });
  const removeCommand = client.addCommandCenterItem({
    id: "terminal-claude-settings",
    title: "终端 Claude 设置",
    icon: "Settings",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: TERMINAL_CLAUDE_SETTINGS_SCREEN_ID });
    },
  });
  return () => {
    removeCommand?.();
    removeScreen?.();
  };
}
