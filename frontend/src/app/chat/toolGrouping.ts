/**
 * Consecutive same-name tool-call grouping — the single source of truth for the
 * "pair adjacent same-type cards into a 2-column grid" behavior.
 *
 * Previously this logic (the SKIP set + the reducer) was copy-pasted in
 * AssistantTurn and AgentActivityRow and simply MISSING from the subagent
 * child-card renderer, so tool cards nested under an Agent never gridded (the
 * one place you actually get long runs of consecutive Reads). Centralized here
 * so all three render paths share one implementation and can't drift again.
 *
 * Pure + framework-free (no JSX) so the grid component's Fast Refresh stays
 * component-only — see the ChildToolCallsContext split note in toolMeta.
 */

import { normalizeToolName } from "./toolPresentation";

/** Tools excluded from the 2-column grid, by routing name (`normalizeToolName`),
 *  so Codex's `shell` and `exec_command` count as Bash.
 *  - Shells already render their own internal command|output split; gridding
 *    them produces a cramped, unreadable 2×2 nested grid.
 *  - Agent/Workflow/Task are heavyweight, grow unboundedly at wildly uneven
 *    rates, and side-by-side produce a tall card next to an empty stub (the
 *    lopsided-gap bug). They always stack full-width. */
const SKIP_GRID_TOOLS = new Set(["Bash", "Agent", "Workflow", "Task"]);

export interface SameNameGroup<T> {
  name: string;
  items: T[];
}

/**
 * Bucket a flat, already-ordered list of tool calls into runs of the same tool
 * name. Grid-skipped tools (see {@link SKIP_GRID_TOOLS}) each land in their own
 * singleton group so they never merge into a grid. Mixed types break the run.
 *
 * @param items    ordered tool-call items (any shape)
 * @param getName  extracts the tool name from an item
 */
export function groupConsecutiveSameName<T>(
  items: T[],
  getName: (item: T) => string,
): SameNameGroup<T>[] {
  const groups: SameNameGroup<T>[] = [];
  for (const item of items) {
    const name = getName(item);
    const last = groups[groups.length - 1];
    if (last && last.name === name && !SKIP_GRID_TOOLS.has(normalizeToolName(name))) {
      last.items.push(item);
    } else {
      groups.push({ name, items: [item] });
    }
  }
  return groups;
}
