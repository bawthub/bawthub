/** When each sentence of a reply is said, so one can be marked and tapped (TASK-4196). */
import { alignWords, SPOKEN_HOLD_MS } from "../voice/callSpokenWord";
import type { SpokenWord } from "../spokenWords";
import type { TextSentence } from "./replyText";

export interface SentenceTimes {
  /** Seconds each sentence starts at; null when it isn't spoken, or not yet. */
  starts: (number | null)[];
  /** Words whose own time is known, in order: when, and which word of the text. */
  words: { at: number; word: number }[];
}

/** The sound starts just before the word, never inside it. */
export const LEAD_SEC = 0.08;
/** A word nobody timed, roughly. */
const WORD_SEC = 0.3;
/** Speech speed for a voice without word times whose length isn't known yet. */
const CHARS_PER_SEC = 14;

export function sentenceTimes(
  text: readonly string[], sentences: readonly TextSentence[], spoken: readonly SpokenWord[], duration: number | null,
): SentenceTimes {
  const said = spoken.flatMap((w) => w.text.split(/\s+/).filter(Boolean).map((t) => ({ ...w, text: t })));
  if (!said.length) return byLength(text, sentences, duration);
  const atWord = new Map<number, number>();
  const words: SentenceTimes["words"] = [];
  alignWords(said.map((w) => w.text), text).forEach((word, i) => {
    if (word < 0) return;
    atWord.set(word, said[i]!.at);
    if (!said[i]!.estimated) words.push({ at: said[i]!.at, word });
  });
  let before = 0; // the last word timed so far
  const starts = sentences.map(({ from, to }) => {
    let start: number | null = null;
    for (let i = from; i < to; i++) {
      const at = atWord.get(i);
      if (at === undefined) continue;
      start ??= Math.max(before, at - (i - from) * WORD_SEC);
      before = Math.max(before, at);
    }
    return start;
  });
  return { starts, words };
}

function byLength(text: readonly string[], sentences: readonly TextSentence[], duration: number | null): SentenceTimes {
  const total = text.reduce((n, w) => n + w.length + 1, 0);
  const perChar = duration && total ? duration / total : 1 / CHARS_PER_SEC;
  let chars = 0;
  const starts = sentences.map(({ from, to }) => {
    const at = chars * perChar;
    for (let i = from; i < to; i++) chars += text[i]!.length + 1;
    return at;
  });
  return { starts, words: [] };
}

/** Sentence starts from the speech alone, while a reply's text is folded away. */
export function spokenStarts(spoken: readonly SpokenWord[]): number[] {
  return spoken.filter((_, i) => i === 0 || /[.!?…]["'”’)\]]*\s*$/.test(spoken[i - 1]!.text)).map((w) => w.at);
}

/** Reading is a hair ahead of the sound, so a sentence just picked is the marked one. */
const EARLY = 0.1;

export function sentenceAt(starts: SentenceTimes["starts"], position: number): number {
  return starts.findLastIndex((at) => at !== null && at <= position + EARLY);
}

/** Out of sound this close to the end of what has arrived. */
const RUN_OUT_SEC = 0.05;

/** Whether everything that arrived has been said and the bot is now quiet, as
 *  while it works between two lines. New sound can open with a breath, so the
 *  quiet lasts until something said after it has `begun`. A watch that starts
 *  with everything said picks up a reply that is about to speak again, so it
 *  starts quiet. Asked again as the reply plays; a pause by the listener keeps
 *  the last answer. */
export function quietWatch(): (audio: { position: number; arrived: number }, begun: number, playing: boolean, now: number) => boolean {
  let since: number | null | undefined; // undefined: not asked yet
  let quietFrom: number | null = null;
  return ({ position, arrived }, begun, playing, now) => {
    if (quietFrom !== null && (begun >= quietFrom || position < quietFrom)) quietFrom = null;
    if (since === undefined && playing && arrived * 1000 > SPOKEN_HOLD_MS) since = now - SPOKEN_HOLD_MS;
    if (Math.abs(arrived - position) > RUN_OUT_SEC || !playing) since = null;
    else if (now - (since ??= now) >= SPOKEN_HOLD_MS) quietFrom ??= position - RUN_OUT_SEC;
    return quietFrom !== null;
  };
}

/** Into a sentence by this much, Left goes to its own start first. */
export const RESTART_AFTER = 1.5;

/** Where Left or Right lands: the start of the sentence before or after. */
export function stepSentence(starts: SentenceTimes["starts"], position: number, by: -1 | 1): number | null {
  const at = starts.filter((s): s is number => s !== null);
  if (by > 0) return at.find((s) => s > position + EARLY) ?? null;
  const here = at.findLast((s) => s <= position + EARLY) ?? 0;
  if (position - here > RESTART_AFTER) return here;
  return at.findLast((s) => s < here) ?? here;
}
