/** TASK-2948: during a call the word the bot is speaking is lit in its reply
 *  bubble, not in a second transcript box. The spoken text arrives word by
 *  word from the call's TTS; the bubble shows the same reply rendered as
 *  markdown, so the two are aligned word by word rather than by offset. */
import { useEffect, useRef, type RefObject } from "react";
import { useVoiceCallControls } from "../../voiceCallControls";
import { readWords, wordRange, type TextWord } from "../responseAudio/replyText";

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
function step(a: Alignment, w: string, b: string[], fits?: (at: number) => boolean): boolean {
  let hit = -1;
  for (let i = a.cursor; i < Math.min(b.length, a.cursor + LOOKAHEAD); i++) {
    if (b[i] === w) { hit = i; break; }
  }
  if (hit < 0 && ++a.misses >= 2 && a.prev) {
    for (let i = Math.max(a.cursor, 1); i < b.length; i++) {
      if (b[i] === w && b[i - 1] === a.prev && (!fits || fits(i))) { hit = i; break; }
    }
  }
  if (hit >= 0) { a.last = hit; a.cursor = hit + 1; a.misses = 0; }
  a.prev = w;
  return hit >= 0;
}

/** The word of `text` each word of `spoken` is, or -1, for speech that is
 *  known well past the word being heard (TASK-4196). A jump ahead counts only
 *  when the words after it fit there too, so a common pair can't skip a part. */
export function alignWords(spoken: readonly string[], text: readonly string[]): number[] {
  const b = text.map(norm);
  const said = spoken.map(norm);
  const a = start();
  return said.map((w, n) => {
    if (!w) return -1;
    const next = said.slice(n + 1, n + 1 + CONFIRM * 2).filter(Boolean).slice(0, CONFIRM);
    const fits = (i: number) => {
      const near = b.slice(i + 1, i + 1 + LOOKAHEAD);
      return next.filter((x) => near.includes(x)).length >= Math.min(2, b.length - 1 - i);
    };
    return step(a, w, b, fits) ? a.last : -1;
  });
}
const CONFIRM = 3;

const RECENT_BUBBLES = 4;
/** A bubble's score stops here, so a long bubble that has been read to its end
 *  gives up the light within two words of the next one. */
const MAX_SCORE = 3;

/** The recent bubble being spoken now, and its lit word. One turn's speech can
 *  run through several bubbles (TASK-4105), so the speech is followed word by
 *  word: each bubble scores up on a match and down on a miss, and the light
 *  moves once another bubble fits the latest words better. A tie keeps the lit
 *  bubble until it has been read to its end; at the start that is `sticky` (the one already lit for this speech),
 *  so a newer reply with the same opening can't take the light. With no
 *  `sticky`, the newest wins. */
export function pickSpokenBubble<T extends { text: string }>(spoken: string[], bubbles: T[][], sticky = -1): { index: number; words: T[]; at: number } | null {
  const tracks = bubbles.map((words) => ({ b: words.map((w) => norm(w.text)), align: start(), score: 0, from: 0 }));
  let lit = -1, litSince = 0;
  spoken.forEach((raw, n) => {
    const w = norm(raw);
    if (!w) return;
    const readOut = lit >= 0 && tracks[lit]!.align.last === tracks[lit]!.b.findLastIndex(Boolean);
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
    // The lit bubble has been read to its end, so a later one that starts with
    // this very word is where the speech goes on: its first word lights too.
    const goesOn = readOut
      ? tracks.findIndex((t, i) => i > lit && !t.align.spoken && t.score > 0 && t.from === n && t.align.last === t.b.findIndex(Boolean))
      : -1;
    if (goesOn >= 0) best = goesOn;
    else if (best === lit || (lit >= 0 && tracks[best]!.score < 2)) return;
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

/** One word is lit at a time; whoever lit it last (a call, a reply being read) puts it out. */
let litBy: unknown = null;

export function lightWord(by: unknown, word: TextWord): void {
  const Highlight = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight;
  const reg = registry();
  if (!reg || !Highlight) return;
  litBy = by;
  reg.set(HIGHLIGHT, new Highlight(wordRange(word)));
}

export function clearWord(by: unknown): void {
  if (litBy !== by) return;
  litBy = null;
  registry()?.delete(HIGHLIGHT);
}

/** The last word goes dark once the sound has been out this long. Longer than
 *  the gaps inside running speech, so it doesn't flicker there. */
export const SPOKEN_HOLD_MS = 800;

/** Calls `done` once the call's voice has been quiet that long; returns the cancel. */
export function whenCallQuiet(done: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = ({ botSpeaking }: { botSpeaking: boolean }) => {
    if (botSpeaking) {
      clearTimeout(timer);
      timer = undefined;
    } else timer ??= setTimeout(done, SPOKEN_HOLD_MS);
  };
  const stop = useVoiceCallControls.subscribe(check);
  check(useVoiceCallControls.getState());
  return () => { stop(); clearTimeout(timer); };
}

/** Lights the current spoken word in the newest reply bubble under `scope`. */
export function useCallSpokenWordHighlight(scope: RefObject<HTMLElement | null>, spoken: string, active: boolean) {
  const lit = useRef<Element | null>(null);
  /** The word that went dark in the quiet. Speech can start again before its
   *  next word is found in the bubble; until then this one is not lit again. */
  const said = useRef<number | null>(null);
  useEffect(() => {
    const bubbles = active && spoken ? scope.current?.querySelectorAll("[data-assistant-bubble]") : undefined;
    // TASK-3473: a newer reply (another bot's delivery) can land below the
    // one being spoken; light the bubble the speech is from, not the newest.
    const recent = bubbles ? [...bubbles].slice(-RECENT_BUBBLES) : [];
    const sticky = lit.current ? recent.indexOf(lit.current) : -1;
    const picked = recent.length ? pickSpokenBubble(spoken.split(/\s+/), recent.map(readWords), sticky) : null;
    const bubble = picked ? recent[picked.index]! : null;
    if (bubble !== lit.current || picked?.at !== said.current) said.current = null;
    lit.current = bubble;
    if (!picked) { clearWord(scope); return; }
    const { words, at } = picked;
    if (said.current !== null) return;
    lightWord(scope, words[at]!);
    return whenCallQuiet(() => { said.current = at; clearWord(scope); });
  }, [scope, spoken, active]);
  useEffect(() => () => clearWord(scope), [scope]);
}
