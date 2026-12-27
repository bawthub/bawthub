import { useCallback, type RefObject } from "react";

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
  return useCallback(() => {
    if (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return;
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [textareaRef]);
}
