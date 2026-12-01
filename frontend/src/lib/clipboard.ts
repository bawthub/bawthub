// Safe clipboard helper. `navigator.clipboard` is only defined in secure
// contexts (HTTPS or localhost). On a page served over plain HTTP,
// `navigator.clipboard` is undefined and calling `.writeText` blows up. Fall back to the legacy
// `document.execCommand("copy")` trick in that case so the UI still works.
export async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy path
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.top = "0";
    textarea.style.left = "0";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

/**
 * Copy text that is still being produced (e.g. needs a fetch). Browsers —
 * Safari strictly — reject clipboard writes once the click's user activation
 * has been spent on an await. A ClipboardItem backed by a promise starts the
 * write synchronously inside the gesture and lets the content resolve later.
 * Falls back to awaiting the text and using copyToClipboard.
 */
export async function copyToClipboardDeferred(text: Promise<string>): Promise<boolean> {
  if (
    typeof navigator !== "undefined" &&
    typeof ClipboardItem !== "undefined" &&
    navigator.clipboard?.write
  ) {
    try {
      const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
      return true;
    } catch {
      // fall through — promise-backed items unsupported or write denied
    }
  }
  return copyToClipboard(await text);
}
