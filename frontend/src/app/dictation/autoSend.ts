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

/**
 * Calls [onEdit] when the user changes the field themselves, so nothing they
 * are working on is sent for them. [isOurs] says the field still reads as
 * dictation left it; it is asked once our own write has finished.
 */
export function watchEdits(field: HTMLTextAreaElement, isOurs: () => boolean, onEdit: () => void): () => void {
  const onInput = () => queueMicrotask(() => { if (!isOurs()) onEdit(); });
  field.addEventListener("input", onInput);
  return () => field.removeEventListener("input", onInput);
}
