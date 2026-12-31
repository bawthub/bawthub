export function discreteScrollDirection(event?: { deltaY?: number; key?: string; shiftKey?: boolean }): number {
  if (event?.deltaY) return Math.sign(event.deltaY);
  switch (event?.key) {
    case "ArrowUp": case "PageUp": case "Home": return -1;
    case "ArrowDown": case "PageDown": case "End": return 1;
    case " ": return event.shiftKey ? -1 : 1;
    default: return 0;
  }
}

/** A wheel, key or touch event, native or React's. */
export type ScrollInput = { type?: string; timeStamp?: number; deltaY?: number; key?: string; shiftKey?: boolean; touches?: ArrayLike<{ clientY: number }> };

/** Which way a finger's move scrolls the page, 0 for none. Remembers where it is now. */
export function touchScrollDirection(event: ScrollInput, lastY: { current: number | null }): number {
  const y = event.touches?.[0]?.clientY;
  if (y === undefined) return 0;
  const from = lastY.current;
  lastY.current = y;
  return from !== null && Math.abs(y - from) > 0.5 ? Math.sign(from - y) : 0;
}

/** Scroll keys belong to the transcript only when no editor owns the input. */
export function isKeyboardScrollKey(event: Pick<KeyboardEvent, "key">): boolean {
  return discreteScrollDirection(event) !== 0;
}

export type BackgroundScrollAction =
  | { kind: "page"; direction: "previous" | "next" }
  | { kind: "line"; direction: -1 | 1 }
  | { kind: "top" }
  | { kind: "bottom" };

/**
 * The transcript is an inner scroller, so when focus sits on the page
 * background (a touch tap often leaves it on BODY) the browser scrolls nothing
 * (TASK-2669). Scroll keys from the background, and Page Up/Down from the chat
 * composer (Slack-style), drive the transcript instead. Keys aimed inside the
 * transcript keep native scrolling and nested owners; other controls keep theirs.
 */
export function backgroundScrollAction(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "defaultPrevented" | "isComposing" | "repeat">,
  target: Element | null,
  container: Element,
): BackgroundScrollAction | null {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (!target || container.contains(target)) return null;
  const doc = target.ownerDocument;
  const background = target === doc.body || target === doc.documentElement;
  const composer = target.matches("textarea[data-chat-composer]");
  if (!background && !composer) return null;
  if (composer && event.key !== "PageUp" && event.key !== "PageDown") return null;
  if (event.shiftKey && event.key !== " ") return null;
  switch (event.key) {
    case "PageUp": return { kind: "page", direction: "previous" };
    case "PageDown": return { kind: "page", direction: "next" };
    case " ": return { kind: "page", direction: event.shiftKey ? "previous" : "next" };
    case "ArrowUp": return { kind: "line", direction: -1 };
    case "ArrowDown": return { kind: "line", direction: 1 };
    case "Home": return event.repeat ? null : { kind: "top" };
    case "End": return event.repeat ? null : { kind: "bottom" };
    default: return null;
  }
}

export function isEditableElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tagName = el.tagName.toLowerCase();
  return tagName === "input" || tagName === "textarea" || tagName === "select";
}
