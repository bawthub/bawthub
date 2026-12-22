/** This open page's name, sent on its call and call-window sockets so the voice
 *  server can tell that a page which lost one still has the other (TASK-3794). */
export const PAGE_ID = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (b) =>
  b.toString(16).padStart(2, "0"),
).join("");
