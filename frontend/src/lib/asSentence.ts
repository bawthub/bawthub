/**
 * An error's words ending in exactly one stop, so more text can follow them.
 * Some errors arrive as a sentence and some as a bare "HTTP 503"; adding a stop
 * by hand turns the first kind into "try again..".
 */
export function asSentence(text: string): string {
  const words = text.trim();
  return !words || /[.!?…]$/.test(words) ? words : `${words}.`;
}
