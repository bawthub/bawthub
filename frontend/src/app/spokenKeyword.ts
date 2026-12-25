/**
 * TASK-4093: a phrase the caller says to finish, instead of tapping a button.
 * It counts only as the last sentence of an utterance, or all of it, and is left
 * out of the text. "Draft the email and send it" is an instruction, not the phrase.
 */
export const DEFAULT_SEND_KEYWORD = "send it";

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;

function words(text: string): { word: string; at: number; end: number }[] {
  return [...text.matchAll(WORD)].map((m) => ({ word: m[0].toLowerCase().replace(/’/g, "'"), at: m.index, end: m.index + m[0].length }));
}

export const MAX_KEYWORD_CHARS = 40;

/** The phrase as saved, or null when there is nothing in it to say. */
export function usableKeyword(keyword: string | null | undefined): string | null {
  const trimmed = (keyword ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_KEYWORD_CHARS).trim();
  return words(trimmed).length ? trimmed : null;
}

/** `spoken` without a closing `keyword`, and whether it was there. */
export function takeEndKeyword(spoken: string, keyword: string = DEFAULT_SEND_KEYWORD): { text: string; matched: boolean } {
  const wanted = words(keyword);
  const heard = words(spoken);
  const tail = heard.slice(heard.length - wanted.length);
  const matched = wanted.length > 0 && heard.length >= wanted.length
    && wanted.every(({ word }, i) => tail[i]!.word === word)
    // "Did you send? It broke" is two sentences, not the phrase.
    && tail.every((w, i) => i === 0 || !/[.!?]/.test(spoken.slice(tail[i - 1]!.end, w.at)))
    && (heard.length === wanted.length
      || /[.!?…]/.test(spoken.slice(heard[heard.length - wanted.length - 1]!.end, tail[0]!.at)));
  if (!matched) return { text: spoken.trim(), matched: false };
  return { text: heard.length === wanted.length ? "" : spoken.slice(0, tail[0]!.at).trim(), matched: true };
}
