/**
 * Global tool-card output-wrap preference.
 *
 * Controls the DEFAULT line-wrap behavior of tool-call card bodies across the
 * transcript — set once from the composer popup (StatusActionsPopover) and read
 * by each tool card (ClaudeToolCallCard) as the initial `wrap` value.
 *
 *   false → wide output scrolls horizontally  [default, historic behavior]
 *   true  → wide output soft-wraps to the card width
 *
 * A card can still be flipped individually via its inline WrapText header
 * button; that per-card override wins over this global default. Cards the user
 * hasn't manually touched follow this preference live.
 */

/** Preferences key (persisted via usePreference). */
export const TOOL_WRAP_KEY = "chat-tool-wrap";

/** Off by default — preserves the historic horizontal-scroll behavior. */
export const DEFAULT_TOOL_WRAP = false;
