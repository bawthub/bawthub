/** Touch-keyboard helpers for the composer. Extracted from Composer.tsx. */

export function blurActiveTouchInput(textarea: HTMLTextAreaElement | null) {
  textarea?.blur();
  if (typeof document === "undefined") return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== textarea) {
    active.blur();
  }
}
