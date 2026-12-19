import type { BotColorPalette } from "@/lib/botColorUtils";

/** TASK-3548: the sender's color, lightened for dark glass, at 50% alpha. */
export function directReplyRim(palette: BotColorPalette | null): string {
  return palette ? `color-mix(in srgb, ${palette.textColor} 50%, transparent)` : "rgba(148, 163, 184, 0.5)";
}
