/** Touch-keyboard helpers for the composer. Extracted from Composer.tsx. */

export function dispatchTouchComposerEvent(name: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(name));
}

export function blurActiveTouchInput(textarea: HTMLTextAreaElement | null) {
  textarea?.blur();
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== textarea) {
    active.blur();
  }
}
