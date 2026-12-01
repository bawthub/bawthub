// Keyboard access for bot rail avatars. Pointer navigation runs in onPointerUp
// (it has to tell clicks from drags and long-presses), so onClick only acts on
// keyboard activation, which browsers report as a click with detail === 0.

/** A click synthesized by Enter/Space on a focused button, not a pointer. */
export function isKeyboardClick(event: { detail: number }): boolean {
  return event.detail === 0;
}

/** The ContextMenu key or Shift+F10 asks for the avatar's action card. */
export function isActionCardKey(event: { key: string; shiftKey: boolean }): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}
