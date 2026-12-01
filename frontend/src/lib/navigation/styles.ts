import type { LauncherStyleDefinition } from "./types";

export const LAUNCHER_STYLES = [
  {
    key: "voice",
    label: "Violet pink",
    gradient: "from-violet-600 via-fuchsia-500 to-pink-500",
    hoverGlow: "shadow-[0_0_60px_-4px_rgba(192,38,211,0.7)]",
  },
  {
    key: "avatar",
    label: "Rose red",
    gradient: "from-pink-500 via-rose-500 to-red-500",
    hoverGlow: "shadow-[0_0_60px_-4px_rgba(244,63,94,0.7)]",
  },
  {
    key: "tools",
    label: "Amber orange",
    gradient: "from-amber-500 via-orange-500 to-red-500",
    hoverGlow: "shadow-[0_0_80px_-4px_rgba(245,158,11,0.7)]",
  },
  {
    key: "docker",
    label: "Emerald cyan",
    gradient: "from-emerald-500 via-teal-500 to-cyan-600",
    hoverGlow: "shadow-[0_0_80px_-4px_rgba(16,185,129,0.7)]",
  },
  {
    key: "tasks",
    label: "Blue violet",
    gradient: "from-blue-500 via-indigo-500 to-violet-600",
    hoverGlow: "shadow-[0_0_80px_-4px_rgba(59,130,246,0.7)]",
  },
  {
    key: "repos",
    label: "Cyan blue",
    gradient: "from-cyan-400 via-sky-500 to-blue-600",
    hoverGlow: "shadow-[0_0_80px_-4px_rgba(56,189,248,0.7)]",
  },
  {
    key: "studio",
    label: "Fuchsia indigo",
    gradient: "from-fuchsia-500 via-purple-500 to-indigo-500",
    hoverGlow: "shadow-[0_0_80px_-4px_rgba(217,70,239,0.7)]",
  },
  {
    key: "chat",
    label: "Cyan indigo",
    gradient: "from-cyan-500 via-blue-500 to-indigo-600",
    hoverGlow: "shadow-[0_0_80px_-4px_rgba(34,211,238,0.65)]",
  },
  {
    key: "slate",
    label: "Slate sky",
    gradient: "from-slate-400 via-slate-500 to-sky-600",
    hoverGlow: "shadow-[0_0_70px_-6px_rgba(125,211,252,0.45)]",
  },
] as const satisfies ReadonlyArray<LauncherStyleDefinition>;

export const DEFAULT_LAUNCHER_STYLE = "slate";

export function launcherStyleFor(key: string | undefined): LauncherStyleDefinition {
  return LAUNCHER_STYLES.find((style) => style.key === key)
    ?? LAUNCHER_STYLES.find((style) => style.key === DEFAULT_LAUNCHER_STYLE)!;
}

export function isLauncherStyleKey(value: unknown): value is string {
  return typeof value === "string" && LAUNCHER_STYLES.some((style) => style.key === value);
}
