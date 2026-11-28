import type {ReactNode} from "react";
import {ActivityIndicator, Pressable, ScrollView, Text, View} from "react-native";
import type {PluginSurfaceProps} from "@getpaseo/plugin/client";
import {Icon, Modal, SettingsCard, SettingsSection} from "@getpaseo/plugin/client/ui";
import {SCREEN_IDS} from "./admin-icon";
import {themeTokens, type Tokens, type Tone} from "./theme-tokens";

export type ScreenProps = PluginSurfaceProps & {go?: (screenId: string) => void};
export {SCREEN_IDS};

export function Glyph({name, size = 16, color}: {name: string; size?: number; color: string}) {
  if (typeof Icon !== "function" && (typeof Icon !== "object" || Icon === null)) return null;
  return <Icon name={name} size={size} color={color}/>;
}

export function Frame({theme, layout, children}: Pick<ScreenProps, "theme" | "layout"> & {children: ReactNode}) {
  const compact = !!layout?.compact;
  return <ScrollView style={{flex: 1, backgroundColor: theme.colors.surface0}}
    contentContainerStyle={{flexGrow: 1, width: "100%", paddingTop: compact ? 8 : 4, paddingBottom: 32}}>
    <View style={{width: "100%", maxWidth: 960, gap: 16}}>{children}</View>
  </ScrollView>;
}

type ButtonVariant = "primary" | "secondary" | "ghost";
export function Button({tokens, label, onPress, variant = "secondary", icon, disabled = false, busy = false, accessibilityLabel}: {
  tokens: Tokens; label: string; onPress: () => void; variant?: ButtonVariant; icon?: string;
  disabled?: boolean; busy?: boolean; accessibilityLabel?: string;
}) {
  const {colors} = tokens;
  const primary = variant === "primary";
  const foreground = primary ? colors.accentForeground : colors.foreground;
  const off = disabled || busy;
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{disabled: off, busy}} disabled={off} onPress={onPress}
    style={({pressed}) => ({
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, flexShrink: 0,
      minHeight: 32, paddingHorizontal: icon && !label ? 8 : 12, borderRadius: tokens.radius.control,
      backgroundColor: primary ? colors.accent : pressed ? tokens.hover : variant === "ghost" ? "transparent" : colors.surface1,
      borderWidth: variant === "secondary" ? 1 : 0, borderColor: colors.border,
      opacity: off ? 0.5 : pressed && primary ? 0.85 : 1,
    })}>
    {busy ? <ActivityIndicator size="small" color={foreground}/> : icon ? <Glyph name={icon} size={14} color={foreground}/> : null}
    {label ? <Text numberOfLines={1} style={{color: foreground, fontSize: tokens.font.small, fontWeight: primary ? "600" : "500"}}>{label}</Text> : null}
  </Pressable>;
}

export function Pill({tokens, tone, label, dot = true}: {tokens: Tokens; tone: Tone; label: string; dot?: boolean}) {
  const style = tokens.tones[tone];
  return <View style={{flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", flexShrink: 0,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: tokens.radius.pill, backgroundColor: style.background}}>
    {dot ? <View style={{width: 6, height: 6, borderRadius: 3, backgroundColor: style.dot}}/> : null}
    <Text numberOfLines={1} style={{color: style.foreground, fontSize: tokens.font.tiny, fontWeight: "600"}}>{label}</Text>
  </View>;
}

export function Card({tokens, children, padded = true, tone}: {tokens: Tokens; children: ReactNode; padded?: boolean; tone?: Tone}) {
  const toneStyle = tone ? tokens.tones[tone] : null;
  return <View style={{borderWidth: 1, borderColor: toneStyle?.border ?? tokens.colors.border,
    backgroundColor: toneStyle?.background ?? tokens.colors.surface1, borderRadius: tokens.radius.card,
    padding: padded ? 16 : 0, gap: padded ? 10 : 0, overflow: "hidden"}}>{children}</View>;
}

export function Section({title, trailing, info, children, testID}: {title: string; trailing?: ReactNode; info?: ReactNode; children: ReactNode; testID?: string}) {
  if (typeof SettingsSection === "function" || (typeof SettingsSection === "object" && SettingsSection !== null)) {
    return <SettingsSection title={title} trailing={trailing} info={info} testID={testID}>{children}</SettingsSection>;
  }
  return <View testID={testID} style={{gap: 10}}>
    <View style={{flexDirection: "row", alignItems: "center", gap: 8}}>
      <Text style={{flex: 1, fontWeight: "600"}}>{title}</Text>{trailing}
    </View>
    {children}
  </View>;
}

export function NativeCard({tokens, children}: {tokens: Tokens; children: ReactNode}) {
  if (typeof SettingsCard === "function" || (typeof SettingsCard === "object" && SettingsCard !== null)) return <SettingsCard>{children}</SettingsCard>;
  return <Card tokens={tokens} padded={false}>{children}</Card>;
}

export function InfoRow({tokens, label, value, detail, trailing, labelWidth = 104}: {
  tokens: Tokens; label: string; value: ReactNode; detail?: string | null; trailing?: ReactNode; labelWidth?: number;
}) {
  const {colors} = tokens;
  return <View style={{flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 16, paddingVertical: 12, minHeight: 48}}>
    <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.small, width: labelWidth, flexShrink: 0}}>{label}</Text>
    <View style={{flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8}}>
      {typeof value === "string" ? <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>{value}</Text> : value}
      {detail ? <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{detail}</Text> : null}
    </View>
    {trailing}
  </View>;
}

export function Checkbox({tokens, checked, onToggle, label, disabled = false}: {
  tokens: Tokens; checked: boolean; onToggle: () => void; label: string; disabled?: boolean;
}) {
  const {colors} = tokens;
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} accessibilityState={{checked, disabled}}
    disabled={disabled} onPress={onToggle} hitSlop={8}
    style={{width: 18, height: 18, borderRadius: tokens.radius.check, borderWidth: checked ? 0 : 1.5,
      borderColor: colors.foregroundMuted, backgroundColor: checked ? colors.accent : "transparent",
      alignItems: "center", justifyContent: "center", opacity: disabled ? 0.5 : 1, flexShrink: 0}}>
    {checked ? <Glyph name="Check" size={13} color={colors.accentForeground}/> : null}
  </Pressable>;
}

export function Disclosure({tokens, title, open, onToggle, trailing, dot}: {
  tokens: Tokens; title: string; open: boolean; onToggle: () => void; trailing?: ReactNode; dot?: Tone;
}) {
  const {colors} = tokens;
  return <Pressable accessibilityRole="button" accessibilityState={{expanded: open}} onPress={onToggle}
    style={{flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2}}>
    <Glyph name={open ? "ChevronDown" : "ChevronRight"} size={16} color={colors.foregroundMuted}/>
    {dot ? <View style={{width: 7, height: 7, borderRadius: 4, backgroundColor: tokens.tones[dot].dot}}/> : null}
    <Text style={{flex: 1, color: colors.foreground, fontSize: tokens.font.body, fontWeight: "500"}}>{title}</Text>
    {trailing}
  </Pressable>;
}

export function LoadingState({tokens, label = "正在读取…"}: {tokens: Tokens; label?: string}) {
  return <View accessibilityRole="progressbar" style={{flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 20, justifyContent: "center"}}>
    <ActivityIndicator size="small" color={tokens.colors.foregroundMuted}/>
    <Text style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>{label}</Text>
  </View>;
}

export function EmptyState({tokens, icon = "Inbox", title, detail, action}: {
  tokens: Tokens; icon?: string; title: string; detail?: string; action?: ReactNode;
}) {
  const {colors} = tokens;
  return <View style={{alignItems: "center", gap: 6, paddingVertical: 24, paddingHorizontal: 16}}>
    <Glyph name={icon} size={22} color={colors.foregroundMuted}/>
    <Text style={{color: colors.foreground, fontSize: tokens.font.body, fontWeight: "500", textAlign: "center"}}>{title}</Text>
    {detail ? <Text style={{color: colors.foregroundMuted, fontSize: tokens.font.small, textAlign: "center"}}>{detail}</Text> : null}
    {action ? <View style={{marginTop: 6}}>{action}</View> : null}
  </View>;
}

export function ErrorState({tokens, title, detail, onRetry, retryLabel = "重试"}: {
  tokens: Tokens; title: string; detail?: string; onRetry?: () => void; retryLabel?: string;
}) {
  const tone = tokens.tones.danger;
  return <View accessibilityRole="alert" style={{flexDirection: "row", alignItems: "center", gap: 12, padding: 14,
    borderRadius: tokens.radius.card, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.background}}>
    <Glyph name="CircleAlert" size={18} color={tone.foreground}/>
    <View style={{flex: 1, minWidth: 0, gap: 2}}>
      <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.body, fontWeight: "600"}}>{title}</Text>
      {detail ? <Text style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>{detail}</Text> : null}
    </View>
    {onRetry ? <Button tokens={tokens} label={retryLabel} icon="RefreshCw" onPress={onRetry}/> : null}
  </View>;
}

export function Notice({tokens, tone, title, detail, children}: {tokens: Tokens; tone: Tone; title: string; detail?: string; children?: ReactNode}) {
  const style = tokens.tones[tone];
  const icon = tone === "success" ? "CircleCheck" : tone === "danger" ? "CircleAlert" : tone === "warning" ? "TriangleAlert" : "Info";
  return <View accessibilityRole={tone === "danger" ? "alert" : undefined} style={{flexDirection: "row", alignItems: "flex-start", gap: 10, padding: 12,
    borderRadius: tokens.radius.control + 2, borderWidth: 1, borderColor: style.border, backgroundColor: style.background}}>
    <View style={{paddingTop: 1}}><Glyph name={icon} size={16} color={style.foreground}/></View>
    <View style={{flex: 1, minWidth: 0, gap: 4}}>
      <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.small, fontWeight: "600"}}>{title}</Text>
      {detail ? <Text style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>{detail}</Text> : null}
      {children}
    </View>
  </View>;
}

export function ConfirmDialog({tokens, title, onClose, children}: {tokens: Tokens; title: string; onClose: () => void; children: ReactNode}) {
  const body = <View style={{gap: 16}}>{children}</View>;
  const Content = Modal && (Modal as {Content?: unknown}).Content;
  if ((typeof Modal === "function" || (typeof Modal === "object" && Modal !== null)) && Content) {
    return <Modal title={title} open onOpenChange={open => {if (!open) onClose();}}>
      <Modal.Content>{body}</Modal.Content>
    </Modal>;
  }
  return <View accessibilityViewIsModal style={{gap: 12, padding: 16, borderRadius: tokens.radius.card, borderWidth: 1,
    borderColor: tokens.colors.border, backgroundColor: tokens.colors.surface1}}>
    <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.title, fontWeight: "600"}}>{title}</Text>
    {body}
  </View>;
}

export function useTokens(theme: ScreenProps["theme"]) {
  return themeTokens(theme);
}

export function monthDay(value: number) {
  const date = new Date(value);
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function clock(value: number) {
  const date = new Date(value);
  return [date.getHours(), date.getMinutes()].map(part => String(part).padStart(2, "0")).join(":");
}

export function relativeTime(value: number | null | undefined, now: number) {
  if (value == null) return "—";
  const minutes = Math.floor((now - value) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const date = new Date(value);
  if (date.toDateString() === new Date(now).toDateString()) return `今天 ${clock(value)}`;
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${clock(value)}`;
  return monthDay(value);
}

export function duration(since: number, now: number) {
  const total = Math.max(0, Math.floor((now - since) / 60000));
  const units: Array<[number, string]> = [[Math.floor(total / 1440), "天"], [Math.floor(total % 1440 / 60), "小时"], [total % 60, "分钟"]];
  return units.filter(([value]) => value > 0).slice(0, 2).map(([value, label]) => value + " " + label).join(" ") || "不到 1 分钟";
}
