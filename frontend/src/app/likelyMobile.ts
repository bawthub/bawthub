/** A phone or tablet, by pointer or browser name: calls and dictation record lighter there. */
export function isLikelyMobile(): boolean {
  if (typeof window === "undefined") return false;
  const coarsePointer = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return coarsePointer || /Mobi|Android|iPhone|iPad|iPod/i.test(window.navigator?.userAgent || "");
}
