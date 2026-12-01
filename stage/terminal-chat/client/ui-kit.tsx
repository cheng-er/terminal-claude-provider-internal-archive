import {useCallback, useEffect, useRef, useState, type ReactNode} from "react";
import {ActivityIndicator, Pressable, ScrollView, Text, View, type StyleProp, type ViewStyle} from "react-native";
import type {PluginSurfaceProps} from "@getpaseo/plugin/client";
import {Icon, Modal, SettingsCard, SettingsSection} from "@getpaseo/plugin/client/ui";
import {copyText, useToast} from "@getpaseo/plugin/client/ui";
import {SCREEN_IDS} from "./admin-icon";
import {themeTokens, type Tokens, type Tone} from "./theme-tokens";

export type ScreenProps = PluginSurfaceProps & {go?: (screenId: string) => void};
export {SCREEN_IDS};
export const isComponent = (v: unknown) => typeof v === "function" || (typeof v === "object" && v !== null);

export function useOptionalToast() {
  const toast = typeof useToast === "function" ? useToast() : null;
  return toast ?? {show(_m: string, _o?: {variant?: string}) {}, error(_m: string) {}};
}

export function useCopyWithFallback(failureToast: string) {
  const toast = useOptionalToast();
  const [failedIds, setFailedIds] = useState<string[]>([]);
  const copy = useCallback(async (id: string, value: string, successToast: string) => {
    try { await copyText(value); toast.show(successToast, {variant: "success"}); }
    catch { setFailedIds(old => [...old, id]); toast.show(failureToast, {variant: "warning"}); }
  }, [toast, failureToast]);
  return {failedIds, copy};
}

export function useLatestLoad<T, Args extends unknown[]>(loader: (...args: Args) => Promise<T | null>, initialArgs: Args) {
  const [data, setData] = useState<T | null>(null);
  const [busy, setBusy] = useState(true);
  const [failed, setFailed] = useState(false);
  const request = useRef(0), initialRef = useRef(initialArgs);
  const load = useCallback(async (...args: Args): Promise<T | null> => {
    const id = ++request.current;
    setBusy(true); setFailed(false);
    try {
      const next = await loader(...args);
      if (id === request.current) { setData(next); setFailed(!next); }
      return next;
    } catch {
      if (id === request.current) { setData(null); setFailed(true); }
      return null;
    } finally { if (id === request.current) setBusy(false); }
  }, [loader]);
  useEffect(() => { void load(...initialRef.current); return () => { request.current++; }; }, [load]);
  const adopt = useCallback((next: T | null) => { request.current++; setData(next); setFailed(!next); setBusy(false); }, []);
  return {data, busy, failed, load, adopt};
}

export const Glyph = ({name, size = 16, color}: {name: string; size?: number; color: string}) =>
  isComponent(Icon) ? <Icon name={name} size={size} color={color}/> : null;

export function Row({gap = 8, wrap = false, style, children}: {
  gap?: number; wrap?: boolean; style?: StyleProp<ViewStyle>; children: ReactNode;
}) {
  return <View style={[{flexDirection: "row", alignItems: "center", gap, ...(wrap ? {flexWrap: "wrap"} : {})}, style]}>{children}</View>;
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
  const {colors} = tokens, primary = variant === "primary", off = disabled || busy;
  const fg = primary ? colors.accentForeground : colors.foreground;
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? label}
    accessibilityState={{disabled: off, busy}} disabled={off} onPress={onPress}
    style={({pressed}) => ({
      flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, flexShrink: 0,
      minHeight: 32, paddingHorizontal: icon && !label ? 8 : 12, borderRadius: tokens.radius.control,
      backgroundColor: primary ? colors.accent : pressed ? tokens.hover : variant === "ghost" ? "transparent" : colors.surface1,
      borderWidth: variant === "secondary" ? 1 : 0, borderColor: colors.border,
      opacity: off ? 0.5 : pressed && primary ? 0.85 : 1,
    })}>
    {busy ? <ActivityIndicator size="small" color={fg}/> : icon ? <Glyph name={icon} size={14} color={fg}/> : null}
    {label ? <Text numberOfLines={1} style={{color: fg, fontSize: tokens.font.small, fontWeight: primary ? "600" : "500"}}>
      {label}
    </Text> : null}
  </Pressable>;
}

export function Pill({tokens, tone, label, dot = true}: {tokens: Tokens; tone: Tone; label: string; dot?: boolean}) {
  const s = tokens.tones[tone];
  return <View style={{flexDirection: "row", alignItems: "center", gap: 6, alignSelf: "flex-start", flexShrink: 0,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: tokens.radius.pill, backgroundColor: s.background}}>
    {dot ? <View style={{width: 6, height: 6, borderRadius: 3, backgroundColor: s.dot}}/> : null}
    <Text numberOfLines={1} style={{color: s.foreground, fontSize: tokens.font.tiny, fontWeight: "600"}}>{label}</Text>
  </View>;
}

export function Card({tokens, children, padded = true, tone}: {tokens: Tokens; children: ReactNode; padded?: boolean; tone?: Tone}) {
  const s = tone ? tokens.tones[tone] : null;
  return <View style={{borderWidth: 1, borderColor: s?.border ?? tokens.colors.border,
    backgroundColor: s?.background ?? tokens.colors.surface1, borderRadius: tokens.radius.card,
    padding: padded ? 16 : 0, gap: padded ? 10 : 0, overflow: "hidden"}}>{children}</View>;
}

export function Section({title, trailing, info, children, testID}: {
  title: string; trailing?: ReactNode; info?: ReactNode; children: ReactNode; testID?: string;
}) {
  if (isComponent(SettingsSection)) {
    return <SettingsSection title={title} trailing={trailing} info={info} testID={testID}>{children}</SettingsSection>;
  }
  return <View testID={testID} style={{gap: 10}}>
    <Row><Text style={{flex: 1, fontWeight: "600"}}>{title}</Text>{trailing}</Row>{children}
  </View>;
}

export const NativeCard = ({tokens, children}: {tokens: Tokens; children: ReactNode}) =>
  isComponent(SettingsCard) ? <SettingsCard>{children}</SettingsCard> : <Card tokens={tokens} padded={false}>{children}</Card>;

export function InfoRow({tokens, label, value, detail, trailing, labelWidth = 104}: {
  tokens: Tokens; label: string; value: ReactNode; detail?: string | null; trailing?: ReactNode; labelWidth?: number;
}) {
  const {colors} = tokens;
  return <Row gap={12} style={{paddingHorizontal: 16, paddingVertical: 12, minHeight: 48}}>
    <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.small, width: labelWidth, flexShrink: 0}}>
      {label}
    </Text>
    <Row wrap style={{flex: 1, minWidth: 0}}>
      {typeof value === "string" ? <Text style={{color: colors.foreground, fontSize: tokens.font.body}}>{value}</Text> : value}
      {detail ? <Text numberOfLines={1} style={{color: colors.foregroundMuted, fontSize: tokens.font.tiny}}>{detail}</Text> : null}
    </Row>
    {trailing}
  </Row>;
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
  return <View accessibilityRole="progressbar"
    style={{flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 20, justifyContent: "center"}}>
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

export function CardEmpty(props: Parameters<typeof EmptyState>[0]) {
  return <Card tokens={props.tokens}><EmptyState {...props}/></Card>;
}

const NOTICE_ICONS: Record<Tone, string> = {
  success: "CircleCheck", danger: "CircleAlert", warning: "TriangleAlert", info: "Info", neutral: "Info",
};

export function Notice({tokens, tone, title, detail, trailing, children}: {
  tokens: Tokens; tone: Tone; title: string; detail?: string; trailing?: ReactNode; children?: ReactNode;
}) {
  const s = tokens.tones[tone];
  return <View accessibilityRole={tone === "danger" ? "alert" : undefined}
    style={{flexDirection: "row", alignItems: trailing ? "center" : "flex-start", gap: trailing ? 12 : 10, padding: trailing ? 14 : 12,
      borderRadius: trailing ? tokens.radius.card : tokens.radius.control + 2,
      borderWidth: 1, borderColor: s.border, backgroundColor: s.background}}>
    <View style={{paddingTop: trailing ? 0 : 1}}><Glyph name={NOTICE_ICONS[tone]} size={trailing ? 18 : 16} color={s.foreground}/></View>
    <View style={{flex: 1, minWidth: 0, gap: trailing ? 2 : 4}}>
      <Text style={{color: tokens.colors.foreground, fontSize: trailing ? tokens.font.body : tokens.font.small, fontWeight: "600"}}>
        {title}
      </Text>
      {detail ? <Text style={{color: tokens.colors.foregroundMuted, fontSize: tokens.font.small}}>{detail}</Text> : null}
      {children}
    </View>
    {trailing}
  </View>;
}

export function ErrorState({tokens, title, detail, onRetry, retryLabel = "重试"}: {
  tokens: Tokens; title: string; detail?: string; onRetry?: () => void; retryLabel?: string;
}) {
  return <Notice tokens={tokens} tone="danger" title={title} detail={detail}
    trailing={onRetry ? <Button tokens={tokens} label={retryLabel} icon="RefreshCw" onPress={onRetry}/> : undefined}/>;
}

export function LoadingFrame({theme, layout, tokens, label}: Pick<ScreenProps, "theme" | "layout"> & {tokens: Tokens; label: string}) {
  return <Frame theme={theme} layout={layout}><Card tokens={tokens}><LoadingState tokens={tokens} label={label}/></Card></Frame>;
}

export function ConfirmDialog({tokens, title, onClose, confirm, children}: {
  tokens: Tokens; title: string; onClose: () => void;
  confirm?: {label: string; icon?: string; busy?: boolean; cancelDisabled?: boolean; onConfirm: () => void};
  children: ReactNode;
}) {
  const body = <View style={{gap: 16}}>
    {children}
    {confirm ? <Row style={{justifyContent: "flex-end"}}>
      <Button tokens={tokens} label="取消" onPress={onClose} disabled={confirm.cancelDisabled}/>
      <Button tokens={tokens} variant="primary" label={confirm.label} icon={confirm.icon} busy={confirm.busy} onPress={confirm.onConfirm}/>
    </Row> : null}
  </View>;
  const Content = Modal && (Modal as {Content?: unknown}).Content;
  if (isComponent(Modal) && Content) {
    return <Modal title={title} open onOpenChange={open => { if (!open) onClose(); }}><Modal.Content>{body}</Modal.Content></Modal>;
  }
  return <View accessibilityViewIsModal style={{gap: 12, padding: 16, borderRadius: tokens.radius.card, borderWidth: 1,
    borderColor: tokens.colors.border, backgroundColor: tokens.colors.surface1}}>
    <Text style={{color: tokens.colors.foreground, fontSize: tokens.font.title, fontWeight: "600"}}>{title}</Text>
    {body}
  </View>;
}

export const useTokens = (theme: ScreenProps["theme"]) => themeTokens(theme);
export const monthDay = (v: number) => { const d = new Date(v); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };
export const clock = (v: number) => {
  const d = new Date(v);
  return [d.getHours(), d.getMinutes()].map(p => String(p).padStart(2, "0")).join(":");
};

export function relativeTime(value: number | null | undefined, now: number) {
  if (value == null) return "—";
  const minutes = Math.floor((now - value) / 60000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const date = new Date(value), yesterday = new Date(now);
  if (date.toDateString() === yesterday.toDateString()) return `今天 ${clock(value)}`;
  yesterday.setDate(yesterday.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? `昨天 ${clock(value)}` : monthDay(value);
}

export function duration(since: number, now: number) {
  const total = Math.max(0, Math.floor((now - since) / 60000));
  const units: Array<[number, string]> = [[Math.floor(total / 1440), "天"], [Math.floor(total % 1440 / 60), "小时"], [total % 60, "分钟"]];
  return units.filter(([v]) => v > 0).slice(0, 2).map(([v, l]) => `${v} ${l}`).join(" ") || "不到 1 分钟";
}
