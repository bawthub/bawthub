import { useLayoutEffect, type RefObject } from "react";

/** Keeps a textarea as tall as its text, from `min` up to `max` pixels; past that it scrolls. */
export function useGrowingTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  text: string,
  { min, max, shown = true }: { min: number; max: number | (() => number); shown?: boolean },
) {
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box || !shown) return;
    const limit = typeof max === "function" ? max() : max;
    box.style.height = "auto";
    const wanted = box.scrollHeight + 2;
    box.style.height = `${Math.min(Math.max(wanted, min), limit)}px`;
    box.style.overflowY = wanted > limit ? "auto" : "hidden";
  }, [ref, text, min, max, shown]);
}
