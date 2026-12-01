/**
 * Pure text helper for dictation (TASK-1003): how a recognised word joins
 * the text before it.
 */

// Moshi emits punctuation attached to words ("dog."), but a bare token can
// still start with closing punctuation; never put a space before those.
const NO_SPACE_BEFORE = /^[.,!?;:%)\]}'’”]/;

/**
 * The text to insert for `word`, given the character right before the caret.
 * Adds a separating space unless at the start of the field, after whitespace
 * or an opening bracket, or the word starts with closing punctuation.
 */
export function joinWord(charBefore: string, word: string): string {
  const trimmed = word.trim();
  if (!trimmed) return "";
  if (!charBefore || /[\s([{“‘"]/.test(charBefore) || NO_SPACE_BEFORE.test(trimmed)) {
    return trimmed;
  }
  return ` ${trimmed}`;
}
