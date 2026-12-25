/** TASK-2948: during a call the word the bot is speaking is lit in its reply
 *  bubble, not in a second transcript box. The spoken text arrives word by
 *  word from the call's TTS; the bubble shows the same reply rendered as
 *  markdown, so the two are aligned word by word rather than by offset. */
import { useEffect, useRef, type RefObject } from "react";

const HIGHLIGHT = "call-spoken-word";
const LOOKAHEAD = 6;

const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Index in `bubble` of the last word of `spoken`, or -1. Spoken words the
 *  bubble lacks (markdown it dropped, punctuation) are skipped; each match
 *  must sit within a few words of the previous one.
 *
 *  TASK-3063: when the speech and the bubble part ways for more than a few
 *  words (a span the speech skipped or said differently, or an early false
 *  match on a common word), the window alone never catches up and the light
 *  freezes while the audio runs on. After two misses in a row, re-anchor on
 *  the next place further ahead where the last two spoken words appear
 *  together. */
export function alignSpokenWord(spoken: string[], bubble: string[]): number {
  const b = bubble.map(norm);
  const a = start();
  for (const raw of spoken) {
    const w = norm(raw);
    if (w) step(a, w, b);
  }
  return a.last;
}

/** Where the speech is in one bubble. `spoken`: the speech has moved on. */
type Alignment = { cursor: number; last: number; misses: number; prev: string; spoken: boolean };
const start = (): Alignment => ({ cursor: 0, last: -1, misses: 0, prev: "", spoken: false });

/** Moves `a` on by one spoken word; whether the bubble has it. */
function step(a: Alignment, w: string, b: string[]): boolean {
  let hit = -1;
  for (let i = a.cursor; i < Math.min(b.length, a.cursor + LOOKAHEAD); i++) {
    if (b[i] === w) { hit = i; break; }
  }
  if (hit < 0 && ++a.misses >= 2 && a.prev) {
    for (let i = Math.max(a.cursor, 1); i < b.length; i++) {
      if (b[i] === w && b[i - 1] === a.prev) { hit = i; break; }
    }
  }
  if (hit >= 0) { a.last = hit; a.cursor = hit + 1; a.misses = 0; }
  a.prev = w;
  return hit >= 0;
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

const RECENT_BUBBLES = 4;
/** A bubble's score stops here, so a long bubble that has been read to its end
 *  gives up the light within two words of the next one. */
const MAX_SCORE = 3;

/** The recent bubble being spoken now, and its lit word. One turn's speech can
 *  run through several bubbles (TASK-4105), so the speech is followed word by
 *  word: each bubble scores up on a match and down on a miss, and the light
 *  moves once another bubble fits the latest words better. A tie keeps the lit
 *  bubble; at the start that is `sticky` (the one already lit for this speech),
 *  so a newer reply with the same opening can't take the light. With no
 *  `sticky`, the newest wins. */
export function pickSpokenBubble<T extends { text: string }>(spoken: string[], bubbles: T[][], sticky = -1): { index: number; words: T[]; at: number } | null {
  const tracks = bubbles.map((words) => ({ b: words.map((w) => norm(w.text)), align: start(), score: 0, from: 0 }));
  let lit = -1, litSince = 0;
  spoken.forEach((raw, n) => {
    const w = norm(raw);
    if (!w) return;
    tracks.forEach((t, i) => {
      if (step(t.align, w, t.b)) {
        if (t.score === 0) t.from = n;
        t.score = Math.min(MAX_SCORE, t.score + 1);
        return;
      }
      if (t.score > 0) t.score--;
      if (i === lit || t.align.spoken) return;
      // Not spoken yet, so its matches so far were chance or a shared opening:
      // it may be starting only now.
      const fresh = { ...start(), misses: t.align.misses, prev: t.align.prev };
      if (step(fresh, w, t.b)) Object.assign(t, { align: fresh, score: 1, from: n });
      else if (t.score === 0) t.align = { ...start(), misses: t.align.misses, prev: w };
    });
    let best = lit;
    tracks.forEach((t, i) => {
      const top = best < 0 ? 0 : tracks[best]!.score;
      if (t.score > top || (lit < 0 && t.score > 0 && t.score === top && best !== sticky)) best = i;
    });
    if (best === lit || (lit >= 0 && tracks[best]!.score < 2)) return;
    const next = tracks[best]!;
    if (lit >= 0) {
      // The new bubble fitted all along, so the old one was only a shared opening.
      if (next.from <= litSince) Object.assign(tracks[lit]!, { align: start(), score: 0 });
      else tracks[lit]!.align.spoken = true;
    }
    lit = best;
    litSince = next.from;
  });
  return lit < 0 ? null : { index: lit, words: bubbles[lit]!, at: tracks[lit]!.align.last };
}

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
const registry = (): HighlightRegistry | null =>
  (globalThis.CSS as unknown as { highlights?: HighlightRegistry } | undefined)?.highlights ?? null;

/** Lights the current spoken word in the newest reply bubble under `scope`. */
export function useCallSpokenWordHighlight(scope: RefObject<HTMLElement | null>, spoken: string, active: boolean) {
  const lit = useRef<Element | null>(null);
  useEffect(() => {
    const reg = registry();
    const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
    if (!reg || !Highlight) return;
    const bubbles = active && spoken ? scope.current?.querySelectorAll("[data-assistant-bubble]") : undefined;
    // TASK-3473: a newer reply (another bot's delivery) can land below the
    // one being spoken; light the bubble the speech is from, not the newest.
    const recent = bubbles ? [...bubbles].slice(-RECENT_BUBBLES) : [];
    const sticky = lit.current ? recent.indexOf(lit.current) : -1;
    const picked = recent.length ? pickSpokenBubble(spoken.split(/\s+/), recent.map(bubbleWords), sticky) : null;
    lit.current = picked ? recent[picked.index]! : null;
    if (!picked) { reg.delete(HIGHLIGHT); return; }
    const { words, at } = picked;
    const w = words[at]!;
    const range = document.createRange();
    range.setStart(w.node, w.start);
    range.setEnd(w.node, w.end);
    reg.set(HIGHLIGHT, new Highlight(range));
  }, [scope, spoken, active]);
  useEffect(() => () => registry()?.delete(HIGHLIGHT), []);
}
