import {useState} from "react";
import {Pressable, Text, View} from "react-native";
import {Modal, type PluginSurfaceProps} from "@getpaseo/plugin/client";

type Props = Pick<PluginSurfaceProps, "theme"> & {
  version: string | null;
  messages: readonly string[];
  onOpenVersions: () => void;
};

export default function OverviewWarningHelp({theme, version, messages, onOpenVersions}: Props) {
  const [open, setOpen] = useState(false);
  const {foreground, border, surface1} = theme.colors;
  const title = version ? "Paseo 自动升级到了 " + version : "终端 Claude 暂时用不了";
  const button = {borderWidth: 1, borderColor: border, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: surface1};
  return <>
    <Pressable accessibilityRole="button" onPress={() => setOpen(true)}
      style={{...button, borderColor: "#e8cf92", alignSelf: "flex-start"}}>
      <Text style={{color: foreground}}>查看办法</Text>
    </Pressable>
    <Modal title={title} open={open} onOpenChange={setOpen}>
      <Modal.Content>
        {version ? <Text style={{color: foreground}}>终端 Claude 还没在这个版本上测试过。目前能用；如果用着出问题，先在「版本与备份」里看怎么恢复。</Text> : <>
          {messages.map(message => <Text key={message} style={{color: foreground}}>{message}</Text>)}
          <Text style={{color: foreground}}>如果一直这样，可以在「版本与备份」里看怎么恢复。</Text>
        </>}
        <View style={{flexDirection: "row", flexWrap: "wrap", gap: 8}}>
          <Pressable accessibilityRole="button" onPress={() => {setOpen(false); onOpenVersions();}} style={button}>
            <Text style={{color: foreground}}>去版本与备份</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={() => setOpen(false)} style={button}>
            <Text style={{color: foreground}}>知道了</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  </>;
}
