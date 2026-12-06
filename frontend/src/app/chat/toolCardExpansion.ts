import type { ToolCardDensity } from "./toolCardDensity";

/** How far a card opens on its own (no manual choice). */
export type ToolCardAutoOpen = "preview" | "expanded";

export type ToolCardExpansionState = {
  density: ToolCardDensity | null;
  override: boolean | null;
};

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
) {
  const held = heldToolCardOpen(state, pending, failed);
  const expanded = mustStayOpen || (state.override ?? (
    held === "expanded" ||
    (state.density === null ? defaultExpanded : isContainer || state.density === "expanded")
  ));
  // Only Min promotes while running (to its preview, after a delay). Med stays
  // inside its preview clamp, tailing the live body, so the card never grows
  // past the clamp and never shrinks on completion. Completion returns to the
  // selected density without resetting a manual choice — unless the call
  // failed, which opens per heldToolCardOpen.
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
