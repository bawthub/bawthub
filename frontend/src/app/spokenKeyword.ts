/**
 * TASK-4093: a phrase the caller says to finish, instead of tapping a button.
 * The same rule as the call's own (bawthub/send_keyword.py): both are tested
 * against tests/send_keyword_cases.json. It counts only as the last words heard
 * and is left out of the text. Speech engines differ in case, punctuation and
 * word breaks and mishear a letter now and then, so the letters are compared.
 */
export const DEFAULT_SEND_KEYWORD = "send it";

const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
const SENTENCE_END = /[.!?…。！？]/;
/** "Draft the email and send it" is an instruction. Only a new sentence makes the phrase stand on its own after one of these. */
const RUNS_ON = new Set(("and or then to not don't didn't can't please "
  + "i i'll i've you we we'll we've he she they who").split(" "));
/** One wrong letter is forgiven for this many letters of the keyword. */
const LETTERS_PER_SLIP = 6;

function words(text: string): { word: string; at: number; end: number }[] {
  return [...text.matchAll(WORD)].map((m) => ({ word: m[0], at: m.index, end: m.index + m[0].length }));
}

function letters(text: string): string[] {
  return text.normalize("NFKD").toLowerCase().replace(/ß/g, "ss").match(/[\p{L}\p{N}]/gu) ?? [];
}

function soundsLike(heard: string[], wanted: string[]): boolean {
  if (heard.length !== wanted.length) return false;
  const slips = heard.filter((letter, i) => letter !== wanted[i]).length;
  return slips === 0 || (heard[0] === wanted[0] && slips <= Math.floor(wanted.length / LETTERS_PER_SLIP));
}

export const MAX_KEYWORD_CHARS = 40;

/** The phrase as saved, or null when there is nothing in it to say. */
export function usableKeyword(keyword: string | null | undefined): string | null {
  const trimmed = (keyword ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_KEYWORD_CHARS).trim();
  return words(trimmed).length ? trimmed : null;
}

/** `spoken` without a closing `keyword`, and whether it was there. */
export function takeEndKeyword(spoken: string, keyword: string = DEFAULT_SEND_KEYWORD): { text: string; matched: boolean } {
  const wanted = letters(keyword);
  const count = words(keyword).length;
  const heard = words(spoken);
  // The engine may split or join the words ("sendit").
  for (const size of wanted.length ? [count, count - 1, count + 1] : []) {
    if (size < 1 || size > heard.length) continue;
    const tail = heard.slice(-size);
    const { at } = tail[0]!;
    if (!soundsLike(tail.flatMap(({ word }) => letters(word)), wanted)) continue;
    // "Did you send? It broke" is two sentences, not the phrase.
    if (SENTENCE_END.test(spoken.slice(at, tail.at(-1)!.end))) continue;
    const before = heard.at(-size - 1);
    if (before && RUNS_ON.has(before.word.replace(/’/g, "'").toLowerCase())
      && !SENTENCE_END.test(spoken.slice(before.end, at))) continue;
    return { text: spoken.slice(0, at).trim().replace(/[,;:\-–—]+$/, "").trim(), matched: true };
  }
  return { text: spoken.trim(), matched: false };
}
