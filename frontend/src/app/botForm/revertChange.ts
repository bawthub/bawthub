import { applyPatch, structuredPatch } from "diff";

/** Past this many changed pieces the two texts have too little in common to merge. */
const MAX_CHANGED = 2000;
/** Unchanged pieces needed on each side to place a change: about three words. */
const CONTEXT = 5;

// The patch works on lines, so each word, and each space between words, becomes one.
const toLines = (text: string) => (text.match(/\S+|\s+/g) ?? []).map((piece) => `${JSON.stringify(piece)}\n`).join("");
const fromLines = (lines: string) => lines.split("\n").filter(Boolean).map((line) => JSON.parse(line) as string).join("");

/**
 * `text` without the change that turned `before` into `after`, keeping whatever
 * was typed since. Null when the typing is in the same words as the change.
 */
export function revertChange(text: string, before: string, after: string): string | null {
  if (text === after) return before;
  const patch = structuredPatch("", "", toLines(after), toLines(before), "", "", { context: CONTEXT, maxEditLength: MAX_CHANGED });
  const reverted = patch && applyPatch(toLines(text), patch);
  return typeof reverted === "string" ? fromLines(reverted) : null;
}
