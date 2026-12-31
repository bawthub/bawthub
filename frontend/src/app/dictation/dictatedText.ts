/**
 * TASK-5034: the one writer of dictated words into a field, for the browser
 * and the phone app. A heard word is written once, where the dictation has got
 * to, and is the user's from then on: nothing here writes it again, so what
 * they delete stays deleted. Three rules follow:
 *
 * - Words that arrive while the user is typing or deleting wait until they
 *   pause. Writing under a phone keyboard's held backspace undoes the deletion.
 * - The user's caret and selection stay where they put them.
 * - Once the user has changed the field, a final wording of the whole
 *   dictation is ignored: it still has the words they changed.
 */

import { joinWord } from "./dictationText";

/** How long after the user's last edit waiting words are written. */
export const EDIT_PAUSE_MS = 1000;

const split = (text: string) => text.trim().split(/\s+/).filter(Boolean);

const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** How many letters `a` and `b` share, in order. */
function shared(a: string, b: string): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const letter of a) {
    const next = [0];
    for (let i = 0; i < b.length; i++) next.push(letter === b[i] ? row[i] + 1 : Math.max(row[i + 1], next[i]));
    row = next;
  }
  return row[b.length];
}

/** What one edit replaced: `from`..`to` of the old text became `from`..`end` of the new. */
function changedRange(old: string, now: string, caret: number | null) {
  // An edit leaves the caret at its end, which settles which of two equal words went.
  let tail = caret === null ? -1 : now.length - caret;
  if (tail < 0 || tail > old.length || !old.endsWith(now.slice(now.length - tail))) {
    tail = 0;
    while (tail < Math.min(old.length, now.length) && old.at(-1 - tail) === now.at(-1 - tail)) tail++;
  }
  const to = old.length - tail;
  const end = now.length - tail;
  let from = 0;
  while (from < Math.min(to, end) && old[from] === now[from]) from++;
  return { from, to, end };
}

export class DictatedText {
  /** Where this dictation began, and where its next word goes. */
  private readonly start: number;
  private at: number;
  /** The field as we last saw it. */
  private shown: string;
  private edited = false;
  /** Heard while the user was editing, not written yet. */
  private waiting = "";
  private pause: ReturnType<typeof setTimeout> | null = null;
  /**
   * TASK-3527: the recognizer's live guess, and how much of the field after
   * `at` shows it. The next guess or the heard words replace it.
   */
  private guessed = "";
  private guessLength = 0;
  /**
   * Guessed words the user took over or deleted, and which of them have since
   * been heard. By letters: the recognizer may still split or respell them.
   */
  private taken = "";
  private takenHeard = "";
  private heardSinceGuess = false;
  private writing = false;

  constructor(private readonly field: HTMLTextAreaElement, private readonly onEdit?: () => void) {
    this.start = this.at = field.selectionEnd ?? field.value.length;
    this.shown = field.value;
    field.addEventListener("input", this.onInput);
    field.addEventListener("beforeinput", this.hold);
  }

  /** Whether the field still reads exactly as this dictation left it. */
  get untouched(): boolean {
    return !this.edited && this.field.isConnected && this.field.value === this.shown;
  }

  /** Newly heard words, each reported once. */
  words(text: string): void {
    this.noticeEdit();
    this.heardSinceGuess = true;
    this.guessed = "";
    const { fresh, heard } = this.withoutTaken(text);
    this.takenHeard = heard;
    this.waiting += joinWord(this.waiting.slice(-1), fresh);
    this.write();
  }

  /** The live guess at what is being said now. */
  guess(text: string): void {
    this.noticeEdit();
    // A guess after heard words is about something new.
    if (text && this.heardSinceGuess) {
      this.heardSinceGuess = false;
      this.taken = this.takenHeard = "";
    }
    this.guessed = this.withoutTaken(text).fresh;
    this.write();
  }

  /** The final wording of everything heard, unless the user changed the field. */
  reword(text: string): void {
    this.noticeEdit();
    if (this.edited || !this.field.isConnected) return;
    this.guess("");
    this.put(this.start, this.at, joinWord(this.shown.slice(0, this.start).slice(-1), text), true);
  }

  /** Dictation is over: what is waiting goes in now, and a guess goes out. */
  finish(): void {
    if (this.pause) clearTimeout(this.pause);
    this.pause = null;
    this.guess("");
    this.field.removeEventListener("input", this.onInput);
    this.field.removeEventListener("beforeinput", this.hold);
  }

  /**
   * Leaves out the words of a taken guess heard again. Only a near match counts:
   * a deleted word misheard anew is better kept than a new word lost.
   */
  private withoutTaken(text: string): { fresh: string; heard: string } {
    let heard = this.takenHeard;
    const fresh = split(text).filter((word) => {
      const more = heard + letters(word);
      const matched = shared(more, this.taken) - shared(heard, this.taken);
      const again = matched > 0 && matched >= 0.75 * (more.length - heard.length);
      if (again) heard = more;
      return !again;
    });
    return { fresh: fresh.join(" "), heard };
  }

  private readonly onInput = () => {
    if (this.writing || !this.noticeEdit()) return;
    this.hold();
    this.onEdit?.();
  };

  /** Also hears a backspace still held in an emptied field, which changes nothing. */
  private readonly hold = () => {
    if (this.pause) clearTimeout(this.pause);
    this.pause = setTimeout(() => {
      this.pause = null;
      this.noticeEdit();
      this.write();
    }, EDIT_PAUSE_MS);
  };

  /** Follows the user's edit, so the next word still goes where the dictation had got to. */
  private noticeEdit(): boolean {
    const { value, selectionEnd } = this.field;
    if (value === this.shown) return false;
    const { from, to, end } = changedRange(this.shown, value, selectionEnd);
    const move = (p: number) => (p > to ? p + end - to : p < from || (p === from && to > from) ? p : end);
    const guessEnd = this.at + this.guessLength;
    if (this.guessLength && to > this.at && (from < guessEnd || (from === to && from === guessEnd))) {
      // They changed the guess itself: what is left of it is theirs.
      this.taken += letters(this.shown.slice(this.at, guessEnd));
      this.guessLength = 0;
      this.guessed = "";
      this.at = move(guessEnd);
    } else {
      this.at = move(this.at);
    }
    this.shown = value;
    this.edited = true;
    return true;
  }

  private write(): void {
    if (this.pause || !this.field.isConnected) return;
    const before = () => this.shown.slice(0, this.at).slice(-1);
    if (this.waiting) {
      this.put(this.at, this.at + this.guessLength, joinWord(before(), this.waiting), true);
      this.waiting = "";
      this.guessLength = 0;
    }
    const guess = joinWord(before(), this.guessed);
    if (guess === this.shown.slice(this.at, this.at + this.guessLength)) return;
    this.put(this.at, this.at + this.guessLength, guess, false);
    this.guessLength = guess.length;
  }

  /** Replaces `from`..`to`; heard words move the dictation past them, a guess doesn't. */
  private put(from: number, to: number, text: string, heard: boolean): void {
    const { field } = this;
    const { selectionStart, selectionEnd, selectionDirection } = field;
    field.setRangeText(text, from, to, "preserve");
    if (heard) this.at = from + text.length;
    const grown = text.length - (to - from);
    // A caret in the dictated text goes along with it; a selection keeps what it covers.
    const move = (p: number) =>
      selectionStart === selectionEnd
        ? p < from ? p : p > to ? p + grown : this.at
        : p <= from ? p : Math.max(p, to) + grown;
    const [a, b] = [move(selectionStart), move(selectionEnd)];
    if (field.selectionStart !== a || field.selectionEnd !== b) field.setSelectionRange(a, b, selectionDirection);
    // setRangeText bypasses React's value tracker; the input event updates the composer.
    this.writing = true;
    try {
      field.dispatchEvent(new Event("input", { bubbles: true }));
    } finally {
      this.writing = false;
    }
    this.shown = field.value;
  }
}
