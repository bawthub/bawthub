/**
 * Copy text to the clipboard, working on every host bawthub ships on.
 *
 * `navigator.clipboard` only exists in a **secure context** (HTTPS or
 * localhost). On any page served over plain HTTP, `navigator.clipboard` is
 * `undefined`. The old per-button copy
 * handlers called `navigator.clipboard.writeText(...)` directly inside a
 * `try/catch {}` that swallowed the error — so on those hosts the copy buttons
 * silently did nothing.
 *
 * This helper prefers the async Clipboard API when it's actually available and
 * falls back to the classic hidden-textarea + `execCommand("copy")` trick
 * otherwise. Returns `true` only when the copy succeeded, so callers can gate
 * their "copied!" feedback on a real result.
 *
 * One implementation, used by every copy button (message bubbles, agent
 * activity rows, tool-call cards). Do not re-roll a local copy.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to legacy path
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "0";
    ta.style.left = "0";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
