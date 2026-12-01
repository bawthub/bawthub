import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { scopedKeys, withRow, type ScopedKeys } from "./messageExpansion";

/**
 * Which Spotlight rows show their full message inline. Rows open and close
 * only on an explicit action: the row's expand toggle, or →/← on the selected
 * row. Hovering, scrolling and ↑/↓ never change them. Several rows can be open
 * at once. Any change of search request `context` (query, scope, filters,
 * open state) clears every row, so returning to an earlier query or reopening
 * search never brings old rows back open.
 *
 * Opening or closing a row never moves that row: scroll absorbs any height
 * change. Scroll is only adjusted in that one step, never in response to wheel
 * or trackpad input.
 */
export function useRowExpansion(scrollRef: RefObject<HTMLElement | null>, context: string) {
  const [open, setOpen] = useState<ScopedKeys>();
  // Spotlight stays mounted while closed, so clear on every context transition
  // (adjust-state-during-render) rather than merely masking other contexts.
  const [seen, setSeen] = useState(context);
  if (seen !== context) {
    setSeen(context);
    setOpen(undefined);
  }
  const expandedKeys = scopedKeys(open, context);
  const anchor = useRef<{ key: string; top: number }>(undefined);

  const rowFor = useCallback((key: string) => Array.from(scrollRef.current?.querySelectorAll<HTMLElement>("[data-spotlight-key]") ?? [])
    .find((row) => row.dataset.spotlightKey === key), [scrollRef]);

  /** True when the row currently renders an expand toggle (its text is cut off or already open). */
  const isExpandable = useCallback((key: string) => !!rowFor(key)?.querySelector("[data-expand-toggle]"), [rowFor]);

  const set = useCallback((key: string, isOpen: boolean) => {
    const next = withRow(open, context, key, isOpen);
    if (next === open) return;
    const row = rowFor(key);
    anchor.current = row ? { key, top: row.getBoundingClientRect().top } : undefined;
    setOpen(next);
  }, [context, open, rowFor]);

  const toggle = useCallback((key: string) => set(key, !scopedKeys(open, context).includes(key)), [context, open, set]);

  useLayoutEffect(() => {
    const target = anchor.current;
    anchor.current = undefined;
    const scroller = scrollRef.current;
    const row = target && rowFor(target.key);
    if (!target || !scroller || !row) return;
    const delta = row.getBoundingClientRect().top - target.top;
    if (delta) scroller.scrollTop += delta;
  }, [expandedKeys, rowFor, scrollRef]);

  return { expandedKeys, isExpandable, set, toggle };
}

export type RowExpansion = ReturnType<typeof useRowExpansion>;
