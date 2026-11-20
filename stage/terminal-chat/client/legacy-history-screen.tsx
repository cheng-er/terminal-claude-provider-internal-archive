import { Pressable, ScrollView, Text, View } from "react-native";

type Cursor = number | null;
type HistoryPage = {
  id: string;
  rows: ReadonlyArray<{ role: "user" | "assistant"; text: string }>;
  nextCursor: Cursor;
};
type Props = {
  page: HistoryPage;
  cursor: Cursor;
  busy: boolean;
  onPage: (cursor: Cursor) => void;
};

export default function LegacyHistoryScreen({ page, cursor, busy, onPage }: Props) {
  return (
    <ScrollView>
      <Text accessibilityRole="header">历史记录（只读）</Text>
      {page.rows.length === 0 && <Text>没有可显示的消息。</Text>}
      {page.rows.map(({ role, text }, index) => (
        <View key={(cursor ?? 0) + index}>
          <Text>{role === "user" ? "用户" : "Claude"}</Text>
          <Text selectable>{text}</Text>
        </View>
      ))}
      {cursor !== null && (
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => onPage(null)}>
          <Text>回到首页</Text>
        </Pressable>
      )}
      {page.nextCursor !== null && (
        <Pressable accessibilityRole="button" disabled={busy} onPress={() => onPage(page.nextCursor)}>
          <Text>下一页</Text>
        </Pressable>
      )}
    </ScrollView>
  );
}
