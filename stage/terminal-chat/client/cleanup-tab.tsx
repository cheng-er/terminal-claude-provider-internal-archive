import {useEffect, useState} from "react";
import {Clipboard, Modal, Pressable, Text, View} from "react-native";
import {useRpc, type PluginSurfaceProps} from "@getpaseo/plugin/client";
import {cleanupApplyRpc, cleanupPreviewDataSchema, cleanupBlockedItemSchema} from "../shared/cleanup-contract";
import type {z} from "zod";

export type CleanupData = z.infer<typeof cleanupPreviewDataSchema>;
export type CleanupBlocked = z.infer<typeof cleanupBlockedItemSchema>;
type Blocked = CleanupBlocked;
type Props = PluginSurfaceProps & {cleanup: CleanupData | null; cleanupBusy: boolean; refreshCleanup: (refresh: boolean) => Promise<CleanupData | null>; onSwitchTab: (id: string) => void; now: number; reload: () => void; applying: boolean; setApplying: (value: boolean) => void; pending: {current: boolean}; message: string; setMessage: (value: string) => void; skipped: Blocked[]; setSkipped: (value: Blocked[]) => void};
const titles = {
  "run-not-ended":"会话已结束，但没收尾",
  "orphan-delivery-ledger":"已结束会话留下的旧消息记录",
  "stale-intent-conflict":"残留的旧启动请求",
  "mcp-notice-residue":"旧会话残留的状态提示",
  "clear-receipt-residue":"残留的清空会话收据",
  "bindings-rebuild-residue":"旧索引重建留下的标记和留证",
  "attachment-retention-unverified":"已结束会话的旧图片清理标记",
};
function blockedText(item: Blocked) {
  const name = item.sessionTitle === null ? "有一个会话" : `「${item.sessionTitle}」`;
  switch (item.reason) {
    case "SESSION_RUNNING": return `${name}还在运行，先在「会话」里关掉它。`;
    case "SESSION_START_FAILED": return `${name}上次没能启动，先在「会话」里归档它。`;
    case "PROCESS_ALIVE_OR_UNCONFIRMED": return "有一条会话可能还在运行或还没确认退出，先在「会话」里检查并关掉它。";
    case "DELIVERY_UNCONFIRMED": return "有消息还没确认是否送到，先去原会话确认后再处理。";
    case "SERVICE_RUNNING_GLOBAL_LEDGER": return "后台服务还在运行，等会话都关掉、后台停下来后再清理。";
    case "LEGACY_TAKEOVER_PENDING": return "有一条旧终端切换还没完成，暂时不能清理。";
    case "NEEDS_MANUAL_REVIEW": return `有 ${item.count} 条异常旧记录需要手动核查，不能在这里自动清理。`;
  }
}
function dateText(value: number, now: number, history = false) {
  const date = new Date(value);
  const time = `${String(date.getHours()).padStart(2,"0")}:${String(date.getMinutes()).padStart(2,"0")}`;
  if (!history && date.toDateString() === new Date(now).toDateString()) return `今天 ${time}`;
  return `${date.getMonth()+1} 月 ${date.getDate()} 日${history ? ` ${time}` : ""}`;
}

export default function CleanupTab({theme, cleanup, cleanupBusy, refreshCleanup, onSwitchTab, now, reload, applying, setApplying, pending, message, setMessage, skipped, setSkipped}: Props) {
  const {foreground, foregroundMuted, border, surface1} = theme.colors;
  const card = {borderWidth:1, borderColor:border, backgroundColor:surface1, borderRadius:12, padding:14, gap:8};
  const button = {borderWidth:1, borderColor:border, borderRadius:8, padding:8, alignSelf:"flex-start" as const};
  const [selected, setSelected] = useState<string[] | null>(null);
  const [expanded, setExpanded] = useState<string[]>([]);
  const [blockedOpen, setBlockedOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState<string[]>([]);
  const apply = useRpc(cleanupApplyRpc);
  useEffect(() => {
    if (!cleanup) return;
    setSelected(old => old === null ? cleanup.groups.map(group => group.kind) : old.filter(kind => cleanup.groups.some(group => group.kind === kind)));
  }, [cleanup]);
  const keys = cleanup?.groups.filter(group => selected?.includes(group.kind)).flatMap(group => group.items.map(item => item.key)) ?? [];
  function blockedRow(item: Blocked, index: number) {
    const text = blockedText(item);
    const position = text.lastIndexOf("「会话」");
    return <Text key={index} style={{color:foregroundMuted}}>{item.canOpenSessions && position >= 0 ? <>{text.slice(0,position + 1)}<Text accessibilityRole="link" onPress={() => onSwitchTab("sessions")} style={{color:foreground}}>会话</Text>{text.slice(position + 3)}</> : text}</Text>;
  }
  async function inspect() {
    const latest = await refreshCleanup(true);
    if (latest) setExpanded(latest.groups.filter(group => selected?.includes(group.kind)).map(group => group.kind));
  }
  async function perform() {
    if (!cleanup || !keys.length || pending.current) return;
    pending.current = true;
    setApplying(true);
    setConfirm(false);
    setSkipped([]);
    try {
      const result = await apply({reviewHash:cleanup.reviewHash, selectedKeys:keys.slice(0,500)});
      if ("ok" in result && result.ok) {
        setMessage(`已清理 ${result.cleanedCount} 项，备份在下面的清理记录里。${result.skipped.length ? `这次跳过了 ${result.skipped.reduce((sum, item) => sum + item.count, 0)} 条：` : ""}`);
        setSkipped(result.skipped);
      } else if ("ok" in result && result.code === "SELECTION_INVALID") setMessage("选中的记录少了它要一起清的另一项，请把同一组一起勾上再清理。");
      else if ("code" in result && ["STALE_PREVIEW","STATE_DRIFT","SERVICE_STATE_CHANGED"].includes(result.code)) setMessage("记录在这期间有变化，已经重新检查，请再确认一次。");
      else if ("code" in result && result.code === "RUN_PROCESS_ALIVE") setMessage("有会话还没完全退出，已经重新检查，请稍后再试。");
      else if ("ok" in result && result.code === "LOCK_BUSY" && result.cleanedKeys?.length) setMessage(`已清理 ${result.cleanedKeys.length} 项，还有 ${result.remainingKeys?.length ?? 0} 项因为有别的操作在进行没做，稍后再点一次清理。`);
      else if ("code" in result && result.code === "LOCK_BUSY") setMessage("有别的操作在进行，稍后再试。");
      else if ("code" in result && result.code === "BACKUP_FAILED") setMessage("备份没能完成，清理已停下。请点「重新检查」看看现在的情况。");
      else setMessage("清理没能完成，请点「重新检查」看看现在的情况。");
    } catch {
      setMessage("清理没能完成，请点「重新检查」看看现在的情况。");
    } finally {
      await refreshCleanup(true);
      pending.current = false;
      setApplying(false);
    }
  }
  async function copy(id: string, path: string) {
    try {if ((Clipboard.setString(path) as unknown) === false || await Clipboard.getString() !== path) throw new Error(); setCopied(id); setTimeout(() => setCopied(current => current === id ? null : current), 2000);}
    catch {setCopyFailed(old => [...old, id]);}
  }
  if (cleanupBusy) return <Text style={{color:foregroundMuted}}>正在检查…</Text>;
  if (!cleanup) return <View style={card}>{message ? <Text style={{color:foreground}}>{message}</Text> : null}<Text style={{color:foreground}}>暂时读不到要清理的记录</Text><Pressable accessibilityRole="button" onPress={reload} style={button}><Text style={{color:foreground}}>重新检查</Text></Pressable></View>;
  return <View style={{gap:16}}>
    {cleanup.cleanableCount ? <View style={card}><Text style={{color:foreground}}>有 {cleanup.cleanableCount} 项旧记录可以清理</Text><Text style={{color:foregroundMuted}}>都是已经结束、但没收好尾的记录。不清理不影响使用，但会挡住以后的升级。</Text></View> : <Text style={{color:foreground}}>现在没有要清理的旧记录</Text>}
    {message ? <View style={card}><Text style={{color:foreground}}>{message}</Text>{skipped.map(blockedRow)}<Pressable accessibilityRole="button" onPress={reload} style={button}><Text style={{color:foreground}}>重新检查</Text></Pressable></View> : null}
    {cleanup.groups.length ? <View style={card}><Text style={{color:foreground,fontWeight:"600"}}>要清理的记录</Text>{cleanup.groups.map(group => <View key={group.kind} style={{gap:6}}>
      <View style={{flexDirection:"row", gap:10, alignItems:"center"}}><Pressable accessibilityRole="checkbox" accessibilityState={{checked:!!selected?.includes(group.kind)}} onPress={() => setSelected(old => old?.includes(group.kind) ? old.filter(kind => kind !== group.kind) : [...(old ?? []),group.kind])}><Text style={{color:foreground}}>{selected?.includes(group.kind) ? "☑" : "☐"}</Text></Pressable><View style={{flex:1}}><Text style={{color:foreground}}>{titles[group.kind]}</Text><Text style={{color:foregroundMuted}}>{group.count} 条{group.dates.length ? ` · ${group.dates.map(date => dateText(date,now)).join("、")}` : ""}</Text></View><Pressable accessibilityRole="button" onPress={() => setExpanded(old => old.includes(group.kind) ? old.filter(kind => kind !== group.kind) : [...old,group.kind])}><Text style={{color:foreground}}>{expanded.includes(group.kind) ? "收起" : "详情"}</Text></Pressable></View>
      {expanded.includes(group.kind) ? group.items.flatMap(item => item.actions.map((action, index) => <Text key={item.key + index} style={{color:foregroundMuted}}>会{action.operation === "update" ? "修改" : "删除"} {action.relativePath}</Text>)) : null}
    </View>)}</View> : null}
    {cleanup.blocked.length ? <View style={card}><Pressable accessibilityRole="button" onPress={() => setBlockedOpen(!blockedOpen)}><Text style={{color:foreground}}>另有 {cleanup.blocked.reduce((sum,item) => sum + item.count,0)} 条暂时不能清理</Text></Pressable>{blockedOpen ? cleanup.blocked.map(blockedRow) : null}</View> : null}
    {cleanup.groups.length ? <View style={{gap:8}}><Pressable accessibilityRole="button" disabled={!keys.length || applying} onPress={() => setConfirm(true)} style={button}><Text style={{color:foreground}}>清理选中的 {keys.length} 项</Text></Pressable><Pressable accessibilityRole="button" disabled={applying} onPress={() => void inspect()} style={button}><Text style={{color:foreground}}>先看会改哪些</Text></Pressable><Text style={{color:foregroundMuted}}>清理前自动备份，可以恢复。</Text></View> : null}
    <View style={card}><Text style={{color:foreground,fontWeight:"600"}}>清理记录</Text>{cleanup.history.length ? [...cleanup.history].sort((a,b) => b.completedAt - a.completedAt).map(entry => <View key={entry.id} style={{gap:4}}><Text style={{color:foreground}}>{dateText(entry.completedAt,now,true)} · 清理 {entry.cleanedCount} 项{entry.status === "partial" ? "（部分完成）" : ""}</Text>{copyFailed.includes(entry.id) ? <Text selectable style={{color:foregroundMuted}}>{entry.backupPath}</Text> : <View style={{flexDirection:"row",gap:8}}><Pressable accessibilityRole="button" onPress={() => void copy(entry.id,entry.backupPath)}><Text style={{color:foreground}}>复制备份位置</Text></Pressable>{copied === entry.id ? <Text style={{color:foregroundMuted}}>已复制</Text> : null}</View>}</View>) : <Text style={{color:foregroundMuted}}>还没有清理记录</Text>}</View>
    <Modal visible={confirm} transparent animationType="fade" onRequestClose={() => setConfirm(false)}><View style={{flex:1,justifyContent:"center",padding:24,backgroundColor:"#0008"}}><View style={card}><Text style={{color:foreground}}>清理选中的 {keys.length} 项？清理前会自动备份，可以恢复。</Text>{keys.length > 500 ? <Text style={{color:foreground}}>一次最多清理 500 项，这次先清前 500 项，剩下的清完后再点一次。</Text> : null}<Pressable accessibilityRole="button" disabled={applying} onPress={() => void perform()} style={button}><Text style={{color:foreground}}>清理</Text></Pressable><Pressable accessibilityRole="button" onPress={() => setConfirm(false)} style={button}><Text style={{color:foreground}}>取消</Text></Pressable></View></View></Modal>
  </View>;
}
