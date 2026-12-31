import { useCallback, useLayoutEffect, type RefObject } from "react";

// Chromium briefly drops a line during native deletion, clamping the chat's
// scroll before restoring the empty line. Hold only during the edit, never
// through a paint: input releases sizing for a genuine newline removal.
function holdDuringDeletion(el: HTMLTextAreaElement) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const release = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    el.style.height = "";
  };
  const before = (event: InputEvent) => {
    if (!event.inputType?.startsWith("delete") || event.defaultPrevented || el.style.height) return;
    el.style.height = `${el.offsetHeight}px`;
    timer = setTimeout(release, 0); // canceled edits have no input event
  };
  el.addEventListener("beforeinput", before);
  el.addEventListener("input", release);
  return () => {
    release();
    el.removeEventListener("beforeinput", before);
    el.removeEventListener("input", release);
  };
}

/**
 * Auto-size a textarea to its content, up to its own CSS max-height.
 *
 * FALLBACK ONLY. Modern browsers grow the textarea via CSS
 * `field-sizing: content` (set on the element), which costs zero JS and no
 * layout reads. This manual path reads scrollHeight after writing height,
 * a forced synchronous reflow on every keystroke and the confirmed typing-lag
 * source, so it is skipped entirely where field-sizing is supported and only
 * runs on browsers that lack it (Firefox/Safari as of 2024).
 */
export function useTextareaFallbackResize(textareaRef: RefObject<HTMLTextAreaElement | null>): () => void {
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el && typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return holdDuringDeletion(el);
  }, [textareaRef]);
  return useCallback(() => {
    if (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return;
    const el = textareaRef.current;
    if (!el) return;
    // Hold the parent's height while measuring: a box inside the chat that
    // collapses, even unpainted, cuts the page short and drags its scroll along.
    const parent = el.parentElement;
    const held = parent?.style.minHeight ?? "";
    if (parent) parent.style.minHeight = `${parent.offsetHeight}px`;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
    if (parent) parent.style.minHeight = held;
  }, [textareaRef]);
}
