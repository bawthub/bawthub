import type { ToolCardDensity } from "./toolCardDensity";

/** How far a card opens on its own (no manual choice). */
export type ToolCardAutoOpen = "preview" | "expanded";

export type ToolCardExpansionState = {
  density: ToolCardDensity | null;
  override: boolean | null;
  /** The reader clicked it open, so it shows everything; holds the override to
   *  go back to on the next click (TASK-4483). */
  full?: { restore: boolean | null };
  /** The reader closed it during the call, so its growing draft never reopens it. */
  closedLive?: boolean;
};

const LONG_DRAFT_LINES = 6;
const LONG_DRAFT_CHARS = 400;

/**
 * More text than Med's four-line draft preview can usefully show: over 6 lines
 * or 400 characters in all arguments together. Shorter calls stay in the
 * preview, so a one-line command never opens and shuts. Stops counting at the
 * limit, because it runs on every draft of a text that may be very long.
 */
export function isLongDraft(args: unknown): boolean {
  if (!args || typeof args !== "object") return false;
  let chars = 0;
  let lines = 0;
  for (const value of Object.values(args)) {
    const text = typeof value === "string" ? value : JSON.stringify(value) ?? "";
    chars += text.length;
    if (chars > LONG_DRAFT_CHARS) return true;
    lines += text.split("\n").length;
    if (lines > LONG_DRAFT_LINES) return true;
  }
  return false;
}

/** A new bulk density choice resets overrides; stream updates do not. */
export function syncToolCardDensity(
  state: ToolCardExpansionState,
  density: ToolCardDensity | null,
): ToolCardExpansionState {
  return state.density === density ? state : { density, override: null };
}

/**
 * Every failed call opens to the level a running card reaches at this density
 * (Min → preview, otherwise fully expanded), however fast it failed and even
 * if it was never seen running. Derived from call status + density alone, so
 * it survives virtual-row remounts without memory. Manual choices win.
 */
export function heldToolCardOpen(
  state: ToolCardExpansionState,
  pending: boolean,
  failed: boolean,
): ToolCardAutoOpen | null {
  if (pending || !failed || state.override !== null) return null;
  return state.density === "minimal" ? "preview" : "expanded";
}

export function resolveToolCardExpansion(
  state: ToolCardExpansionState,
  defaultExpanded: boolean,
  mustStayOpen = false,
  isContainer = false,
  previewReady = false,
  pending = false,
  failed = false,
  liveOpen = false,
) {
  const held = heldToolCardOpen(state, pending, failed);
  const expanded = mustStayOpen || (state.override ?? (
    held === "expanded" || liveOpen ||
    (state.density === null ? defaultExpanded : isContainer || state.density === "expanded")
  ));
  // Min promotes a running call to its preview, after a delay. Both open a long
  // call fully while it is the live end of the reply (`liveOpen`, TASK-3873);
  // otherwise Med stays inside its preview clamp, tailing the live body.
  // Completion returns to the selected density without resetting a manual
  // choice — unless the call failed, which opens per heldToolCardOpen.
  const preview = state.density === "preview" || (state.density === "minimal" && (previewReady || held === "preview"));
  const hideBody = !expanded && (state.override === false || !preview);
  return { expanded, hideBody };
}

/**
 * Whether a card takes a full row in a two-column tool group: it shows more
 * than the group's shared density. Any open card does, however it opened
 * (click, failure, approval, long-running preview), except a preview under Med,
 * where previews are the shared level and pair side by side.
 */
export function toolCardOwnsRow(
  density: ToolCardDensity | null,
  { expanded, hideBody }: { expanded: boolean; hideBody: boolean },
): boolean {
  return !hideBody && (expanded || density !== "preview");
}
