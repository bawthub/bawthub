// Safe clipboard helper. `navigator.clipboard` is only defined in secure
// contexts (HTTPS or localhost). On a page served over plain HTTP,
// `navigator.clipboard` is undefined and calling `.writeText` blows up. Fall back to the legacy
// `document.execCommand("copy")` trick in that case so the UI still works.
// An aborted `signal` starts no further write; one already handed to the browser can't be recalled.
export async function copyToClipboard(text: string, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy path
    }
  }
  if (signal?.aborted || typeof document === "undefined") return false;
  const previous = document.activeElement as HTMLElement | null;
  const textarea = document.createElement("textarea");
  try {
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.value = "";
    textarea.remove();
    previous?.focus?.({ preventScroll: true });
  }
}

/**
 * Copy text that is still being produced (e.g. needs a fetch). Browsers —
 * Safari strictly — reject clipboard writes once the click's user activation
 * has been spent on an await. A ClipboardItem backed by a promise starts the
 * write synchronously inside the gesture and lets the content resolve later.
 * Falls back to awaiting the text and using copyToClipboard.
 */
export async function copyToClipboardDeferred(text: Promise<string>, signal?: AbortSignal): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    typeof ClipboardItem !== "undefined" &&
    navigator.clipboard?.write
  ) {
    try {
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      // A write refused at once never reads the item; the caller still gets this failure from `text`.
      blob.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    } catch {
      // fall through — promise-backed items unsupported or write denied
    }
  }
  return copyToClipboard(await text, signal);
}

/**
 * Copy a PNG that is still being made; call it straight from the click, for
 * the same reason as above. "unsupported" means this browser won't take
 * pictures; "refused" that the page wasn't in front when the picture was ready.
 * Rejects only when `png` does.
 */
export async function copyImageDeferred(png: Promise<Blob>): Promise<"copied" | "refused" | "unsupported"> {
  const supported = typeof ClipboardItem !== "undefined" && !!navigator.clipboard?.write
    && ClipboardItem.supports?.("image/png") !== false;
  if (supported) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
      return "copied";
    } catch { /* the picture failed, or the browser wants it finished first */ }
  }
  const blob = await png;
  if (!supported) return "unsupported";
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    return "copied";
  } catch {
    return document.hasFocus() ? "unsupported" : "refused";
  }
}
