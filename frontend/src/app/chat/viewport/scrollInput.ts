export function discreteScrollDirection(event?: { deltaY?: number; key?: string; shiftKey?: boolean }): number {
  if (event?.deltaY) return Math.sign(event.deltaY);
  switch (event?.key) {
    case "ArrowUp": case "PageUp": case "Home": return -1;
    case "ArrowDown": case "PageDown": case "End": return 1;
    case " ": return event.shiftKey ? -1 : 1;
    default: return 0;
  }
}

/** Scroll keys belong to the transcript only when no editor owns the input. */
export function isKeyboardScrollKey(event: Pick<KeyboardEvent, "key">): boolean {
  return discreteScrollDirection(event) !== 0;
}

export function isEditableElement(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tagName = el.tagName.toLowerCase();
  return tagName === "input" || tagName === "textarea" || tagName === "select";
}
