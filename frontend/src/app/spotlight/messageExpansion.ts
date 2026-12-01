/**
 * Inline full-message expansion for Spotlight rows. A row is expandable when
 * the provider's snippet is not the whole message (cut around the match or
 * whitespace-collapsed) or when CSS line-clamp hides part of it.
 */

/** Same whitespace collapse the snippet builder applies. */
export function collapseWhitespace(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/** True when `snippet` shows less than `full`. Whitespace-only differences don't count. */
export function isSnippetTruncated(snippet: string | undefined, full: string | undefined): boolean {
  if (!full) return false;
  const collapsed = collapseWhitespace(full);
  if (!collapsed) return false;
  return collapseWhitespace(snippet ?? "") !== collapsed;
}

/** True when a line-clamped element hides overflowing text (1px rounding tolerance). */
export function isClamped(element: Pick<HTMLElement, "scrollHeight" | "clientHeight"> | null | undefined): boolean {
  return !!element && element.scrollHeight - element.clientHeight > 1;
}

/**
 * Expanded text box. Deliberately no `overscroll-contain`: the box is a scroll
 * container even when its text fits, and containment there swallows wheel and
 * trackpad scrolling of the result list whenever the pointer is over it.
 */
export const EXPANDED_TEXT_CLASS = "relative mt-1 block max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words text-body leading-5 text-white/80 motion-safe:transition-opacity motion-safe:duration-150 motion-safe:starting:opacity-0";

/** Open rows tagged with the search request they were opened in. */
export interface ScopedKeys { context: string; keys: readonly string[] }

const NONE: readonly string[] = [];

/**
 * Rows open for `context`. Rows opened under an earlier query, scope or filter
 * set never carry over, even if the same message id shows up in the new
 * results: they need a fresh toggle.
 */
export function scopedKeys(entry: ScopedKeys | undefined, context: string): readonly string[] {
  return entry?.context === context ? entry.keys : NONE;
}

/** Opens or closes `key` within `context`; rows stay open until closed or the context changes. */
export function withRow(entry: ScopedKeys | undefined, context: string, key: string, open: boolean): ScopedKeys {
  const keys = scopedKeys(entry, context);
  if (keys.includes(key) === open) return entry?.context === context ? entry : { context, keys };
  return { context, keys: open ? [...keys, key] : keys.filter((item) => item !== key) };
}

/**
 * →/← on the selected row: the open state to apply, or undefined to leave the
 * key alone. In the query field the arrows only count with the caret at the
 * end and nothing selected, where → is a no-op; ← only collapses an open row,
 * so ordinary caret movement is untouched otherwise.
 */
export function arrowExpansion(key: string, caretAtEnd: boolean, isOpen: boolean, expandable: boolean): boolean | undefined {
  if (!caretAtEnd) return undefined;
  if (key === "ArrowRight") return expandable && !isOpen ? true : undefined;
  if (key === "ArrowLeft") return isOpen ? false : undefined;
  return undefined;
}

/** The row →/← acts on: the focused result row when a row has focus, else the selection. */
export function arrowRowKey(focusedRowKey: string | undefined, selectedKey: string | undefined): string | undefined {
  return focusedRowKey || selectedKey;
}
