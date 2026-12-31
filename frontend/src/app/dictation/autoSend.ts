/**
 * TASK-4823: dictation that sends by itself after a pause. The server decides
 * when (`?auto=1`): it reports a review with the final wording, which is put in
 * the field and sent when the seconds run out unless the speaker talks on.
 */

/**
 * Where a dictation that sends by itself is: hearing words, reading the final
 * wording after a pause, or that wording is in the field and goes out in this
 * many seconds. A dictation the user sends themselves has none.
 */
export type AutoSendState = "listening" | "checking" | { seconds: number };

/** A draft that was already there is the user's to send. */
export function canAutoSend(field: HTMLTextAreaElement): boolean {
  return field.value.trim() === "";
}
