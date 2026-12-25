import { accountPreferenceDefault } from "@/lib/productDefaults";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

/**
 * Global tool-card output-wrap preference.
 *
 * Controls the DEFAULT line-wrap behavior of tool-call card bodies across the
 * transcript — set once from the composer popup (StatusActionsPopover) and read
 * by each tool card (ClaudeToolCallCard) as the initial `wrap` value.
 *
 *   false → wide output scrolls horizontally
 *   true  → wide output soft-wraps to the card width  [default]
 *
 * A card can still be flipped individually via its inline WrapText header
 * button; that per-card override wins over this global default. Cards the user
 * hasn't manually touched follow this preference live.
 */

/** Preferences key (persisted via usePreference). */
export const TOOL_WRAP_KEY = ACCOUNT_PREF_KEYS.toolWrap;

/** On by default (TASK-2896): long tool output wraps instead of scrolling sideways. */
export const DEFAULT_TOOL_WRAP = accountPreferenceDefault(TOOL_WRAP_KEY, true);
