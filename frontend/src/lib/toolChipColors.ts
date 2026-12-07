/**
 * Tool-type chip colors (TASK-1999). Each chip family reads its text color from
 * `--tool-chip-<family>` and its fill from `--tool-chip-<family>-bg`; with no
 * saved fill, globals.css derives it (and the Agent border) from the text color. Saved overrides live in the BawtHub DB (`/api/preferences/tool-chip-colors`)
 * and are written to the document root, so a change applies without a reload.
 *
 * Shared by the Hono route (validation) and the client, so it imports no React.
 */
import type { CSSProperties } from "react";

/** Registry defaults: the sRGB values of the family's former Tailwind tint. */
export const TOOL_CHIP_DEFAULTS = {
  shell: "#6ee7b7",     // emerald-300
  read: "#7dd3fc",      // sky-300
  file: "#fcd34d",      // amber-300
  search: "#c4b5fd",    // violet-300
  web: "#fdba74",       // orange-300
  browser: "#5eead4",   // teal-300
  tasks: "#bef264",     // lime-300
  messaging: "#f9a8d4", // pink-300
  memory: "#a5b4fc",    // indigo-300
  ops: "#fda4af",       // rose-300
  agents: "#ddd6fe",    // violet-200
  harness: "#cbd5e1",   // slate-300
  other: "#67e8f9",     // cyan-300
} as const;

export type ToolChipFamily = keyof typeof TOOL_CHIP_DEFAULTS;
/** One family's overrides; an unset part uses the default (text) or the derived fill (bg). */
export type ToolChipColor = { text?: string; bg?: string; bgOpacity?: number; frame?: string; frameOpacity?: number; rim?: string };
/** TASK-2026: the expanded card's REQUEST/RESPONSE panes, saved in the same map. */
export const TOOL_PANE_KEY = "pane";
export const PANE_CLEAR_ATTR = "data-tool-pane-clear";
export const TOOL_PANE_DEFAULTS = { text: "#d9d9d9", bg: "#000000" } as const; // text-white/85 on #000

/** TASK-2026: done-card frame fill and rim; defaults are today's gradient tops. */
export const TOOL_FRAME_DEFAULTS = { frame: "#0e1830", rim: "#2e4874" } as const;

/**
 * Root vars for the done-card frame. Each gradient's stops derive from the
 * picked color (darker toward the end, ratios matching today's stops); with
 * nothing picked the vars stay unset and globals.css keeps the literal stops.
 */
export function toolFrameVars(entry: ToolChipColor | undefined): Record<string, string | undefined> {
  const frame = entry?.frame;
  const rim = entry?.rim;
  const opacity = entry?.frameOpacity;
  const dark = (color: string, pct: number) => `color-mix(in srgb, ${color} ${pct}%, #000)`;
  // Frame opacity fades the fill stops only; rim, hairline and text stay opaque.
  const fill = (picked: string | undefined, fallback: string) => {
    if (opacity === undefined) return picked;
    return `color-mix(in srgb, ${picked ?? fallback} ${opacity}%, transparent)`;
  };
  return {
    "--tool-frame-a": fill(frame, "#0e1830"),
    "--tool-frame-b": fill(frame && dark(frame, 86), "#0c1429"),
    "--tool-frame-alt": fill(frame && `color-mix(in srgb, ${frame} 97%, #fff)`, "#111d38"),
    // TASK-2623: the lighter header band tints the opaque hue, then fades with the frame.
    "--tool-head-a": fill(frame && `color-mix(in srgb, ${frame} 86%, #fff)`, "color-mix(in srgb, #0e1830 86%, #fff)"),
    "--tool-head-b": fill(frame && `color-mix(in srgb, ${frame} 93%, #fff)`, "color-mix(in srgb, #0e1830 93%, #fff)"),
    "--tool-rim-a": rim,
    "--tool-rim-b": rim && dark(rim, 72),
    "--tool-rim-c": rim && dark(rim, 70),
  };
}

/**
 * The pane background's effective fill: the saved (or default) color at the
 * saved opacity. `bgOpacity` is a whole percent, stored only below 100.
 */
export function toolPaneBg(entry: ToolChipColor | undefined): string | undefined {
  if (entry?.bgOpacity === undefined) return entry?.bg;
  return `color-mix(in srgb, ${entry.bg ?? TOOL_PANE_DEFAULTS.bg} ${entry.bgOpacity}%, transparent)`;
}
export type ToolColorKey = ToolChipFamily | typeof TOOL_PANE_KEY;
export type ToolChipColors = Partial<Record<ToolColorKey, ToolChipColor>>;

/**
 * TASK-2896: the instance's starting colors when nothing has been saved yet.
 * They read as saved overrides, so "Reset all" (which saves an empty map)
 * still returns every family to its registry color above.
 */
export const INITIAL_TOOL_CHIP_COLORS: ToolChipColors = {
  messaging: { text: "#eddbdb", bg: "#19369a" },
  tasks: { text: "#ebebeb", bg: "#581e3f" },
  agents: { text: "#ffffff", bg: "#076e4b" },
  browser: { text: "#ffffff", bg: "#492a8d" },
  ops: { text: "#ffffff", bg: "#8d2500" },
  shell: { bg: "#0e3a3a" },
  read: { text: "#a6ccde", bg: "#074c5f" },
  memory: { text: "#aefca5", bg: "#1b6100" },
  pane: { bgOpacity: 38, frame: "#192950", rim: "#455081", frameOpacity: 43 },
};

export const TOOL_CHIP_FAMILIES = Object.keys(TOOL_CHIP_DEFAULTS) as ToolChipFamily[];
export const TOOL_CHIP_COLORS_PREF_KEY = "tool-chip-colors";
/** TASK-2026: instance-wide on/off for the tool-header text outline (default on). */
export const TOOL_HEADER_OUTLINE_PREF_KEY = "tool-header-outline";

export function isToolChipFamily(value: unknown): value is ToolChipFamily {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TOOL_CHIP_DEFAULTS, value);
}

export function toolChipVar(family: ToolChipFamily): string {
  return `--tool-chip-${family}`;
}

export function toolChipBgVar(family: ToolChipFamily): string {
  return `--tool-chip-${family}-bg`;
}

const AUTO_BASE = "#0a1018";
/** Fill when no background is saved: the text color at 15% in a dark base. */
export const TOOL_CHIP_AUTO_BG = `color-mix(in srgb, currentColor 15%, ${AUTO_BASE})`;
/** Chip fill: the saved background (`--tool-chip-bg`, set by the chip style), else the derived one. */
export const TOOL_CHIP_BG = `var(--tool-chip-bg, ${TOOL_CHIP_AUTO_BG})`;

/**
 * Chip text color (saved override, else the registry default) and the chip's
 * `--tool-chip-bg`. When the family has no saved fill, its root variable is
 * undefined, so `--tool-chip-bg` is invalid and TOOL_CHIP_BG falls back to the
 * derived fill.
 */
export function toolChipColorStyle(family: ToolChipFamily): CSSProperties {
  return {
    color: `var(${toolChipVar(family)}, ${TOOL_CHIP_DEFAULTS[family]})`,
    "--tool-chip-bg": `var(${toolChipBgVar(family)})`,
  } as CSSProperties;
}

/** The derived (auto) fill as #rrggbb, so the background picker opens at what the chip shows. */
export function autoToolChipBg(text: string): string {
  const a = Number.parseInt(text.slice(1), 16);
  const b = Number.parseInt(AUTO_BASE.slice(1), 16);
  const mix = (shift: number) => Math.round(((a >> shift) & 255) * 0.15 + ((b >> shift) & 255) * 0.85);
  return `#${[16, 8, 0].map((shift) => hex2(mix(shift))).join("")}`;
}

const hex2 = (n: number) => n.toString(16).padStart(2, "0");

/**
 * Exact color entry: `#rgb`, `#rrggbb` (with or without `#`), `rgb(r, g, b)`
 * or bare `r, g, b` / `r g b` with 0–255 channels. Returns lowercase
 * `#rrggbb`, or null when the text is not a complete color.
 */
export function parseColorInput(input: string): string | null {
  const text = input.trim().toLowerCase();
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/.exec(text);
  if (hex) {
    const digits = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join("") : hex[1];
    return `#${digits}`;
  }
  const rgb = /^(?:rgb\(\s*)?(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*\)?$/.exec(text);
  if (!rgb || text.startsWith("rgb(") !== text.endsWith(")")) return null;
  const channels = rgb.slice(1, 4).map(Number);
  if (channels.some((c) => c > 255)) return null;
  return `#${channels.map(hex2).join("")}`;
}

export function hexToRgbText(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
}

/**
 * One family's saved entry. A bare string is the original text-only format.
 * An object may only carry `text`/`bg`, each a valid color; anything else
 * rejects the whole entry so a PUT can't half-save it.
 */
function sanitizeEntry(value: unknown, allowOpacity = false): ToolChipColor | null {
  if (typeof value === "string") {
    const text = parseColorInput(value);
    return text ? { text } : null;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: ToolChipColor = {};
  for (const [part, color] of Object.entries(value)) {
    if ((part === "bgOpacity" || part === "frameOpacity") && allowOpacity) {
      if (color === undefined || color === null || color === 100) continue;
      if (typeof color !== "number" || !Number.isInteger(color) || color < 0 || color > 100) return null;
      out[part] = color;
      continue;
    }
    const paneColor = allowOpacity && (part === "frame" || part === "rim");
    if (part !== "text" && part !== "bg" && !paneColor) return null;
    if (color === undefined || color === null) continue;
    const parsed = typeof color === "string" ? parseColorInput(color) : null;
    if (!parsed) return null;
    out[part as "text" | "bg" | "frame" | "rim"] = parsed;
  }
  return out.text || out.bg || out.frame || out.rim || out.bgOpacity !== undefined || out.frameOpacity !== undefined ? out : null;
}

/** Keep only known families (and the pane entry) with valid colors; drops anything else. */
export function sanitizeToolChipColors(value: unknown): ToolChipColors {
  const out: ToolChipColors = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [family, entry] of Object.entries(value)) {
    if (!isToolChipFamily(family) && family !== TOOL_PANE_KEY) continue;
    const parsed = sanitizeEntry(entry, family === TOOL_PANE_KEY);
    if (parsed) out[family] = parsed;
  }
  return out;
}
