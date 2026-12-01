/**
 * Derives all UI color variants from a single base hex color.
 * Used for chat bubbles, avatars, typing indicators, accent text, and swatches.
 */

export interface BotColorPalette {
  /** The base hex color */
  hex: string;
  /** Dark bubble background hex */
  bubbleBg: string;
  /** Avatar gradient start (lighter) */
  avatarFrom: string;
  /** Avatar gradient end (darker) */
  avatarTo: string;
  /** Typing indicator dot color */
  typingColor: string;
  /** Accent text color (light for dark backgrounds) */
  accentColor: string;
  /** Swatch/text color for nav elements */
  swatchColor: string;
  /** Text color variant for bot name labels */
  textColor: string;
}

type HSL = [number, number, number];
type RGB = [number, number, number];

function hexToRgb(hex: string): RGB {
  const h = hex.replace("#", "");
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function rgbToHex([r, g, b]: RGB): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;
}

function rgbToHsl([r, g, b]: RGB): HSL {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r
    ? ((g - b) / d + (g < b ? 6 : 0)) / 6
    : max === g
      ? ((b - r) / d + 2) / 6
      : ((r - g) / d + 4) / 6;
  return [h * 360, s, l];
}

function hslToRgb([h, s, l]: HSL): RGB {
  h /= 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const hue2rgb = (p: number, q: number, t: number) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
    Math.round(hue2rgb(p, q, h) * 255),
    Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
  ];
}

function adjustHsl(hex: string, sOverride?: number, lOverride?: number): string {
  const [h, s, l] = rgbToHsl(hexToRgb(hex));
  return rgbToHex(hslToRgb([h, sOverride ?? s, lOverride ?? l]));
}

const USER_BUBBLE_BG = "#2f57a3";
const USER_BUBBLE_SHADOW =
  "inset 0 1px 0 rgba(255,255,255,0.2), inset 0 -1px 0 rgba(255,255,255,0.08), inset 12px 0 18px -14px rgba(255,255,255,0.12), inset -12px 0 18px -14px rgba(255,255,255,0.12), 0 16px 30px -16px rgba(2,6,23,0.9)";

const DEFAULT_COLOR = "#64748b"; // slate-500 fallback

export function derivePalette(hex: string): BotColorPalette {
  const [, s] = rgbToHsl(hexToRgb(hex));
  return {
    hex,
    bubbleBg: hex,
    avatarFrom: adjustHsl(hex, Math.min(s, 0.7), 0.42),
    avatarTo: adjustHsl(hex, Math.min(s, 0.65), 0.30),
    typingColor: adjustHsl(hex, Math.min(s * 1.1, 0.85), 0.65),
    accentColor: adjustHsl(hex, Math.min(s, 0.7), 0.85),
    swatchColor: hex,
    textColor: adjustHsl(hex, Math.min(s, 0.65), 0.70),
  };
}

/** WCAG relative luminance (0 = black, 1 = white) of an sRGB hex color. */
function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Luminance band over which bubble depth ramps from "dark" to "bright" values.
 *  Dark bubbles (≤ LO) keep the original subtle treatment; bright, saturated
 *  bubbles (≥ HI, e.g. orange/amber) get proportionally stronger light/shade,
 *  because a fixed-alpha overlay is perceptually swamped on a bright base. */
const DEPTH_LUMA_LO = 0.04;
const DEPTH_LUMA_HI = 0.25;

const lerp = (a: number, b: number, t: number) => +(a + (b - a) * t).toFixed(3);

/** Inline style object for a chat bubble */
export function bubbleStyle(
  palette: BotColorPalette | null,
  isUser: boolean,
): React.CSSProperties {
  if (isUser) {
    return { backgroundColor: USER_BUBBLE_BG, boxShadow: USER_BUBBLE_SHADOW };
  }
  const bg = palette?.bubbleBg ?? adjustHsl(DEFAULT_COLOR, 0.15, 0.22);
  const t = Math.min(1, Math.max(0, (relativeLuminance(bg) - DEPTH_LUMA_LO) / (DEPTH_LUMA_HI - DEPTH_LUMA_LO)));
  // Transparent white/black only — the base hue shows through unshifted.
  // Highlight at top, darkening at bottom, rim lines + drop shadow for lift.
  const topLight = lerp(0.09, 0.2, t);
  const bottomShade = lerp(0.14, 0.3, t);
  const rimLight = lerp(0.14, 0.34, t);
  const rimShade = lerp(0.15, 0.3, t);
  const innerGlow = lerp(0.06, 0.1, t);
  return {
    background: `linear-gradient(172deg, rgba(255,255,255,${topLight}) 0%, transparent 40%, rgba(0,0,0,${bottomShade}) 100%), ${bg}`,
    boxShadow:
      `inset 0 1px 0 rgba(255,255,255,${rimLight}), ` +
      `inset 0 0 8px 1px rgba(255,255,255,${innerGlow}), ` +
      `inset 0 -1px 0 rgba(0,0,0,${rimShade}), ` +
      `0 16px 30px -16px rgba(2,6,23,0.9)`,
  };
}

/** Inline style for avatar gradient circle */
export function avatarStyle(palette: BotColorPalette | null): React.CSSProperties {
  if (!palette) {
    const fb = derivePalette(DEFAULT_COLOR);
    return { background: `linear-gradient(to bottom right, ${fb.avatarFrom}, ${fb.avatarTo})` };
  }
  return { background: `linear-gradient(to bottom right, ${palette.avatarFrom}, ${palette.avatarTo})` };
}

/** Inline style for typing indicator dots */
export function typingStyle(palette: BotColorPalette | null, isUser: boolean): React.CSSProperties {
  if (isUser) return { backgroundColor: "#60a5fa" }; // blue-400
  return { backgroundColor: palette?.typingColor ?? "#94a3b8" };
}

/** Inline style for accent text (bot name, etc.) */
export function accentStyle(palette: BotColorPalette | null): React.CSSProperties {
  return { color: palette?.accentColor ?? "#cbd5e1" };
}

/** Inline style for swatch dot */
export function swatchStyle(palette: BotColorPalette | null): React.CSSProperties {
  return { backgroundColor: palette?.swatchColor ?? DEFAULT_COLOR };
}

/** Inline style for bot name text color in nav */
export function textColorStyle(palette: BotColorPalette | null): React.CSSProperties {
  return { color: palette?.textColor ?? "#94a3b8" };
}

/** Shape class (not color-dependent, keep as Tailwind) */
export function getBubbleShapeClass(isUser: boolean): string {
  return isUser ? "rounded-[1.22rem] rounded-br-[0.62rem]" : "rounded-[1.22rem] rounded-bl-[0.62rem]";
}

export type BotChipVariant = "tint" | "outline" | "solid" | "plain" | "glass";

/**
 * Unified surface style for a bot "chip" (avatar + name) — the single source of
 * truth for how a bot label looks anywhere on the site. Change a variant here
 * and every `<BotChip>` repaints. Variants:
 *  - `tint` (default): faint bot-color bg + crisp bot-color border ring + accent
 *     text. Color reads as an outline, never a flat wash.
 *  - `outline`: transparent bg + bot-color border + accent text.
 *  - `solid`: filled with the bot's true color, auto black/white text by luminance.
 *  - `plain`: no bg/border — accent text only (header-style labels).
 *  - `glass`: dark cyan-tinted glass surface with accent-colored text. Reuses
 *     the site-wide floating-glass treatment (see `.chat-author-tab` /
 *     `.floating-glass-surface` in globals.css) so a bot label attached to a
 *     colored card reads as one consistent "author tab" everywhere.
 */
export function botChipStyle(
  palette: BotColorPalette | null,
  variant: BotChipVariant = "tint",
): React.CSSProperties {
  const hex = palette?.bubbleBg ?? DEFAULT_COLOR;
  const [r, g, b] = hexToRgb(hex);
  const accent = palette?.accentColor ?? "#cbd5e1";
  switch (variant) {
    case "plain":
      return { color: accent };
    case "outline":
      return {
        background: "transparent",
        color: accent,
        border: `1px solid rgba(${r},${g},${b},0.55)`,
      };
    case "solid": {
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      return {
        background: `rgb(${r},${g},${b})`,
        color: lum > 0.6 ? "#0b1220" : "#ffffff",
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.22), 0 1px 3px rgba(0,0,0,0.4)",
      };
    }
    case "glass":
      return {
        color: accent,
        background: "linear-gradient(180deg, rgba(4,15,30,0.72) 0%, rgba(3,11,24,0.82) 100%)",
        border: "1px solid rgba(125,211,252,0.20)",
        boxShadow: "inset 0 1px 0 rgba(255,255,255,0.06), 0 2px 8px rgba(2,6,23,0.38)",
      };
    case "tint":
    default:
      return {
        background: `rgba(${r},${g},${b},0.12)`,
        color: accent,
        border: `1px solid rgba(${r},${g},${b},0.45)`,
      };
  }
}

/** Inline style for bot profile highlight strip gradient */
export function profileHighlightStripStyle(palette: BotColorPalette): React.CSSProperties {
  const hex = palette.hex;
  const [h, s] = rgbToHsl(hexToRgb(hex));
  const light = rgbToHex(hslToRgb([h, Math.min(s, 0.7), 0.75]));
  const mid = rgbToHex(hslToRgb([h, Math.min(s, 0.65), 0.55]));
  const dark = rgbToHex(hslToRgb([h, Math.min(s, 0.5), 0.20]));
  return {
    background: `linear-gradient(to right, color-mix(in srgb, ${light} 70%, transparent), color-mix(in srgb, ${mid} 42%, transparent), color-mix(in srgb, ${dark} 26%, transparent))`,
  };
}

export interface BotColorRecord {
  richName: string;
  label: string;
  hex: string;
  sortOrder: number;
}

/** Semantic author colors emitted by llm-bawt when a profile has no explicit
 * palette assignment. Database mappings override these by rich name. */
export const SEMANTIC_COLOR_RECORDS: readonly BotColorRecord[] = [
  { richName: "cyan", label: "Cyan", hex: "#0891b2", sortOrder: 1000 },
  { richName: "emerald", label: "Emerald", hex: "#059669", sortOrder: 1001 },
  { richName: "violet", label: "Violet", hex: "#7c3aed", sortOrder: 1002 },
  { richName: "amber", label: "Amber", hex: "#d97706", sortOrder: 1003 },
  { richName: "rose", label: "Rose", hex: "#e11d48", sortOrder: 1004 },
  { richName: "sky", label: "Sky", hex: "#0284c7", sortOrder: 1005 },
  { richName: "teal", label: "Teal", hex: "#0d9488", sortOrder: 1006 },
  { richName: "indigo", label: "Indigo", hex: "#4f46e5", sortOrder: 1007 },
  { richName: "slate", label: "Slate", hex: DEFAULT_COLOR, sortOrder: 1008 },
];

export type BotColorMap = Record<string, BotColorPalette>;

/** Merge configured palette records with semantic fallbacks. Configured records
 * win so changing a shared palette mapping still repaints every assigned entity. */
export function mergeColorOptions(records: BotColorRecord[]): BotColorRecord[] {
  const merged = new Map(SEMANTIC_COLOR_RECORDS.map((record) => [record.richName, record]));
  for (const record of records) merged.set(record.richName.toLowerCase(), record);
  return [...merged.values()].sort((a, b) => a.sortOrder - b.sortOrder || a.label.localeCompare(b.label));
}

/** Build a lookup map from DB records plus semantic author fallbacks. */
export function buildColorMap(records: BotColorRecord[]): BotColorMap {
  const map: BotColorMap = {};
  for (const record of mergeColorOptions(records)) {
    map[record.richName.toLowerCase()] = derivePalette(record.hex);
  }
  return map;
}

/** Resolve a named palette assignment or a custom raw hex color. */
export function getPalette(colorMap: BotColorMap, botColor: string | null | undefined): BotColorPalette {
  const color = botColor?.trim() || "slate";
  if (/^#[0-9a-f]{6}$/i.test(color)) return derivePalette(color);
  return colorMap[color.toLowerCase()] ?? derivePalette(DEFAULT_COLOR);
}
