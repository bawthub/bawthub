import { resolveNavigationTarget } from "./targets";
import { TOOLS_LAUNCHER_TONES } from "./types";
import type {
  NavigationPayload,
  ResolvedToolsMenuItem,
  ToolsLauncherTone,
  ToolsMenuConfig,
  ToolsMenuItemConfig,
} from "./types";
import { PRODUCT_DEFAULTS } from "../productDefaults";

export const DEFAULT_TOOLS_MENU: ToolsMenuConfig = PRODUCT_DEFAULTS.menus.tools;

export const TOOLS_LAUNCHER_RGB: Record<ToolsLauncherTone, readonly [string, string]> = {
  slate: ["148, 163, 184", "203, 213, 225"],
  sky: ["14, 165, 233", "125, 211, 252"],
  blue: ["59, 130, 246", "147, 197, 253"],
  violet: ["139, 92, 246", "196, 181, 253"],
  amber: ["245, 158, 11", "252, 211, 77"],
  emerald: ["16, 185, 129", "110, 231, 183"],
  pink: ["236, 72, 153", "249, 168, 212"],
  orange: ["249, 115, 22", "253, 186, 116"],
  rose: ["244, 63, 94", "253, 164, 175"],
  teal: ["20, 184, 166", "94, 234, 212"],
  indigo: ["99, 102, 241", "165, 180, 252"],
  lime: ["132, 204, 22", "190, 242, 100"],
};

export function resolveToolsMenu(payload: NavigationPayload): ResolvedToolsMenuItem[] {
  return payload.tools.items
    .map((entry) => resolveToolsMenuItem(entry, payload))
    .filter((entry): entry is ResolvedToolsMenuItem => entry !== null && !entry.hidden);
}

export function resolveToolsMenuItem(
  config: ToolsMenuItemConfig,
  payload: Pick<NavigationPayload, "catalog" | "customDestinations">,
): ResolvedToolsMenuItem | null {
  if (config.target.kind === "PATH") return null;
  const resolved = resolveNavigationTarget(config.target, payload);
  if (!resolved) return null;
  return {
    id: config.id,
    destinationKey: resolved.destinationKey,
    label: config.label?.trim() || resolved.label,
    description: config.description?.trim() || resolved.description,
    emoji: config.emoji?.trim() || resolved.emoji,
    tone: validToolsTone(config.tone, toneFromNavigation(resolved.tone)),
    href: resolved.href,
    external: resolved.external,
    hidden: Boolean(config.hidden),
  };
}

function validToolsTone(value: string | undefined, fallback: ToolsLauncherTone): ToolsLauncherTone {
  return TOOLS_LAUNCHER_TONES.includes(value as ToolsLauncherTone) ? value as ToolsLauncherTone : fallback;
}

function toneFromNavigation(value: string): ToolsLauncherTone {
  if (TOOLS_LAUNCHER_TONES.includes(value as ToolsLauncherTone)) return value as ToolsLauncherTone;
  return "sky";
}
