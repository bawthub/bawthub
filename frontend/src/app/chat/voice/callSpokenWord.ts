/** TASK-2948: during a call the word the bot is speaking is lit in its reply
 *  bubble, not in a second transcript box. The spoken text arrives word by
 *  word from the call's TTS; the bubble shows the same reply rendered as
 *  markdown, so the two are aligned word by word rather than by offset. */
import { useEffect, type RefObject } from "react";

const HIGHLIGHT = "call-spoken-word";
const LOOKAHEAD = 6;

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Index in `bubble` of the last word of `spoken`, or -1. Spoken words the
 *  bubble lacks (markdown it dropped, punctuation) are skipped; each match
 *  must sit within a few words of the previous one. */
export function alignSpokenWord(spoken: string[], bubble: string[]): number {
  let cursor = 0, last = -1;
  for (const raw of spoken) {
    const w = norm(raw);
    if (!w) continue;
    for (let i = cursor; i < Math.min(bubble.length, cursor + LOOKAHEAD); i++) {
      if (norm(bubble[i]!) === w) { last = i; cursor = i + 1; break; }
    }
  }
  return last;
}

type Word = { node: Text; start: number; end: number; text: string };

function bubbleWords(root: Element): Word[] {
  const words: Word[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text;
    if (!node.parentElement?.closest(".markdown-body")) continue;
    for (const m of node.data.matchAll(/\S+/g)) words.push({ node, start: m.index!, end: m.index! + m[0].length, text: m[0] });
  }
  return words;
}

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
const registry = (): HighlightRegistry | null =>
  (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights ?? null;

/** Lights the current spoken word in the newest reply bubble under `scope`. */
export function useCallSpokenWordHighlight(scope: RefObject<HTMLElement | null>, spoken: string, active: boolean) {
  useEffect(() => {
    const reg = registry();
    const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!reg || !Highlight) return;
    const bubbles = active && spoken ? scope.current?.querySelectorAll("[data-assistant-bubble]") : undefined;
    const bubble = bubbles?.[bubbles.length - 1];
    if (!bubble) { reg.delete(HIGHLIGHT); return; }
    const words = bubbleWords(bubble);
    const at = alignSpokenWord(spoken.split(/\s+/), words.map((w) => w.text));
    if (at < 0) { reg.delete(HIGHLIGHT); return; }
    const w = words[at]!;
    const range = document.createRange();
    range.setStart(w.node, w.start);
    range.setEnd(w.node, w.end);
    reg.set(HIGHLIGHT, new Highlight(range));
  }, [scope, spoken, active]);
  useEffect(() => () => registry()?.delete(HIGHLIGHT), []);
}
