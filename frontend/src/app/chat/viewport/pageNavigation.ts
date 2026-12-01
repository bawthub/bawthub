/** A page leaves enough overlap to keep the last few lines in context. */
export function pageScrollTarget(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  direction: "previous" | "next",
): number {
  const page = Math.max(1, clientHeight - Math.min(96, clientHeight * 0.18));
  return Math.max(0, Math.min(
    Math.max(0, scrollHeight - clientHeight),
    scrollTop + (direction === "previous" ? -page : page),
  ));
}
