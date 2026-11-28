import type {PluginSurfaceProps} from "@getpaseo/plugin/client";

export type Theme = PluginSurfaceProps["theme"];
export type Tone = "success" | "warning" | "danger" | "info" | "neutral";
export type ToneStyle = {background: string; border: string; foreground: string; dot: string};

type Rgb = [number, number, number];

const PALETTE = {
  light: {
    success: {rgb: [22, 163, 74], foreground: "#15803d", alpha: 0.12},
    warning: {rgb: [217, 119, 6], foreground: "#a16207", alpha: 0.14},
    danger: {rgb: [220, 38, 38], foreground: "#b91c1c", alpha: 0.11},
    info: {rgb: [37, 99, 235], foreground: "#1d4ed8", alpha: 0.1},
  },
  dark: {
    success: {rgb: [34, 197, 94], foreground: "#4ade80", alpha: 0.14},
    warning: {rgb: [245, 158, 11], foreground: "#fbbf24", alpha: 0.14},
    danger: {rgb: [239, 68, 68], foreground: "#f87171", alpha: 0.14},
    info: {rgb: [96, 165, 250], foreground: "#93c5fd", alpha: 0.14},
  },
} as const;

export function parseColor(value: unknown): Rgb | null {
  if (typeof value !== "string") return null;
  const text = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map(digit => digit + digit).join("") : hex[1].slice(0, 6);
    return [0, 2, 4].map(index => parseInt(digits.slice(index, index + 2), 16)) as Rgb;
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/.exec(text);
  if (rgb) return [rgb[1], rgb[2], rgb[3]].map(part => Math.min(255, Number(part))) as Rgb;
  return null;
}

export function relativeLuminance(value: unknown): number | null {
  const rgb = parseColor(value);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(channel => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function isDarkTheme(theme: Theme): boolean {
  const luminance = relativeLuminance(theme?.colors?.surface0);
  return luminance !== null && luminance < 0.4;
}

function rgba([r, g, b]: Rgb, alpha: number) {
  return `rgba(${r},${g},${b},${alpha})`;
}

export function withAlpha(color: string, alpha: number, fallback: string): string {
  const rgb = parseColor(color);
  return rgb ? rgba(rgb, alpha) : fallback;
}

export function themeTokens(theme: Theme) {
  const dark = isDarkTheme(theme);
  const colors = theme?.colors ?? ({} as Theme["colors"]);
  const palette = dark ? PALETTE.dark : PALETTE.light;
  const hostTone = {success: colors.statusSuccess, warning: colors.statusWarning, danger: colors.statusDanger, info: undefined};
  const tone = (name: Exclude<Tone, "neutral">): ToneStyle => {
    const base = palette[name];
    const host = parseColor(hostTone[name]);
    const rgb = host ?? (base.rgb as unknown as Rgb);
    return {
      background: rgba(rgb, base.alpha),
      border: rgba(rgb, dark ? 0.38 : 0.3),
      foreground: base.foreground,
      dot: rgba(rgb, 1),
    };
  };
  const tones: Record<Tone, ToneStyle> = {
    success: tone("success"),
    warning: tone("warning"),
    danger: tone("danger"),
    info: tone("info"),
    neutral: {
      background: colors.surface2,
      border: colors.border,
      foreground: colors.foregroundMuted,
      dot: colors.foregroundMuted,
    },
  };
  return {
    dark,
    colors,
    tones,
    overlay: dark ? "rgba(0,0,0,0.6)" : "rgba(15,23,42,0.35)",
    hover: withAlpha(colors.foreground, dark ? 0.06 : 0.04, "rgba(127,127,127,0.06)"),
    selected: withAlpha(colors.accent, dark ? 0.2 : 0.12, "rgba(127,127,127,0.12)"),
    radius: {card: 12, control: 8, pill: 999, check: 5},
    font: {title: 15, body: 14, small: 13, tiny: 12},
  };
}

export type Tokens = ReturnType<typeof themeTokens>;
