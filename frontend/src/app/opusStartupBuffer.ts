export function isOpusHeaderPage(page: Uint8Array): boolean {
  if (page.length < 27 || page[0] !== 79 || page[1] !== 103 || page[2] !== 103 || page[3] !== 83) return false;
  const payloadOffset = 27 + page[26];
  if (page.length < payloadOffset + 8) return false;
  const signature = String.fromCharCode(...page.subarray(payloadOffset, payloadOffset + 8));
  return signature === "OpusHead" || signature === "OpusTags";
}

// Preserve the beginning of the Ogg stream while the voice socket/session is
// connecting. Dropping OpusHead makes the server discard every later page.
export function createOpusStartupBuffer(send: (page: Uint8Array) => void) {
  const maxBytes = 256 * 1024;
  const maxPages = 512;
  let pages: Uint8Array[] = [];
  let bytes = 0;
  let active = false;
  let stopped = false;
  let overflow = false;

  return {
    push(page: Uint8Array) {
      if (stopped || overflow) return;
      if (active) {
        send(page);
        return;
      }
      // A stalled handshake must not retain unlimited microphone audio. Fail
      // on activation instead of silently truncating the indispensable header.
      if (bytes + page.byteLength > maxBytes || pages.length >= maxPages) {
        overflow = true;
        pages = [];
        bytes = 0;
        return;
      }
      pages.push(page.slice());
      bytes += page.byteLength;
    },
    start() {
      if (stopped) throw new Error("Voice input was cancelled");
      if (overflow) throw new Error("Voice connection took too long to accept microphone audio. Call again");
      if (active) return;
      active = true;
      const initialPages = pages;
      pages = [];
      bytes = 0;
      for (const page of initialPages) {
        if (stopped) break;
        send(page);
      }
    },
    stop() {
      stopped = true;
      pages = [];
      bytes = 0;
    },
  };
}
