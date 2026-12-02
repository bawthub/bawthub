/**
 * keyDiagnostics.ts — temporary DEV-only keyboard diagnostic (TASK-2669).
 *
 * Off by default. Open any page with `?keydiag=1` to turn it on (remembered in
 * localStorage) and `?keydiag=0` to turn it off. While on, it shows a small
 * overlay of recent key, pointer and focus events and posts each line to
 * /api/clog, prefixed "[keydiag]", so it can be read from the server log.
 *
 * For each keydown it records key/code/keyCode/isComposing, target, the active
 * element, whether the default was prevented, which branch the Enter-to-composer
 * fallback took, and whether the conversation scroller moved.
 */
import { lastComposerShortcutDecision } from "./focusComposerShortcut";

const STORAGE_KEY = "bawthub-keydiag";
const MAX_LINES = 10;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

let installed = false;

function enabledFromUrl(): boolean {
  try {
    const flag = new URLSearchParams(window.location.search).get("keydiag");
    if (flag === "1") window.localStorage.setItem(STORAGE_KEY, "1");
    if (flag === "0") window.localStorage.removeItem(STORAGE_KEY);
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function describe(node: EventTarget | Element | null): string {
  if (!node) return "null";
  if (node === window) return "window";
  if (!(node instanceof Element)) return String((node as { nodeName?: string }).nodeName ?? "?");
  const tag = node.tagName.toLowerCase();
  const id = node.id ? `#${node.id}` : "";
  const cls = typeof node.className === "string" && node.className.trim() ? `.${node.className.trim().split(/\s+/)[0]}` : "";
  const extras = [
    node.hasAttribute("tabindex") ? `ti=${node.getAttribute("tabindex")}` : "",
    node.hasAttribute("data-chat-composer") ? "composer" : "",
    node.hasAttribute("data-composer-enter-background") ? "bg" : "",
    node.hasAttribute("data-shortcut-recorder") ? "recorder" : "",
  ].filter(Boolean).join(",");
  return `${tag}${id}${cls}${extras ? `[${extras}]` : ""}`;
}

function transcriptScrollTop(): string {
  const transcript = document.querySelector(".chat-transcript");
  return transcript ? String(Math.round(transcript.scrollTop)) : "none";
}

/** Shell height vs visual viewport: their difference is the accessory-bar reserve. */
function viewportNote(): string {
  const vv = window.visualViewport;
  const shell = document.querySelector<HTMLElement>(".app-page-background");
  const shellHeight = shell ? parseFloat(shell.style.height) : NaN;
  const reserve = vv && Number.isFinite(shellHeight) ? Math.round(vv.height - shellHeight) : "?";
  return `ih=${window.innerHeight} vvh=${vv ? Math.round(vv.height) : "?"} vvTop=${vv ? Math.round(vv.offsetTop) : "?"} shell=${shell?.style.height || "?"} reserve=${reserve}`;
}

export function installKeyDiagnostics(): void {
  if (installed || typeof window === "undefined" || !enabledFromUrl()) return;
  installed = true;

  const overlay = document.createElement("div");
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText = "position:fixed;top:4px;left:4px;right:4px;z-index:2147483647;pointer-events:none;"
    + "font-family:ui-monospace,monospace;font-size:var(--text-caption);line-height:1.3;color:#d1fae5;background:rgba(2,6,23,.86);border:1px solid #10b981;"
    + "border-radius:6px;padding:4px 6px;white-space:pre-wrap;word-break:break-all;max-height:45vh;overflow:hidden";
  document.body.appendChild(overlay);

  const lines: string[] = ["keydiag on — ?keydiag=0 to turn off"];
  const pending: string[] = [];
  let flushScheduled = false;

  const flush = () => {
    flushScheduled = false;
    const batch = pending.splice(0);
    if (batch.length === 0) return;
    void fetch("/api/clog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ua: navigator.userAgent,
        entries: batch.map((text) => ({ ts: Date.now(), level: "info", url: window.location.pathname, text: `[keydiag] ${text}` })),
      }),
      keepalive: true,
    }).catch(() => undefined);
  };

  const record = (text: string) => {
    const stamp = new Date().toISOString().slice(11, 23);
    lines.push(`${stamp} ${text}`);
    if (lines.length > MAX_LINES) lines.splice(0, lines.length - MAX_LINES);
    overlay.textContent = lines.join("\n");
    pending.push(text);
    if (!flushScheduled) {
      flushScheduled = true;
      setTimeout(flush, 300);
    }
  };

  record(`start ua=${navigator.userAgent} pointer=${matchMedia("(pointer: coarse)").matches ? "coarse" : "fine"} vw=${window.innerWidth}`);

  window.addEventListener("pointerdown", (event) => {
    record(`pointerdown type=${event.pointerType} target=${describe(event.target)}`);
  }, true);

  window.addEventListener("focusin", (event) => {
    record(`focusin ${describe(event.target)} ${viewportNote()}`);
    // The shell's last focus re-measure lands ~500 ms after focus.
    setTimeout(() => record(`focus+1s active=${describe(document.activeElement)} ${viewportNote()}`), 1000);
  }, true);

  window.addEventListener("beforeinput", (event) => {
    const inputEvent = event as InputEvent;
    if (inputEvent.inputType === "insertLineBreak" || inputEvent.inputType === "insertParagraph") {
      record(`beforeinput ${inputEvent.inputType} target=${describe(event.target)}`);
    }
  }, true);

  window.addEventListener("keydown", (event) => {
    const scrollBefore = transcriptScrollTop();
    // Printable characters are redacted so typed message text never reaches the log.
    const printable = event.key.length === 1 && event.key !== " ";
    const key = printable ? "<char>" : JSON.stringify(event.key);
    const code = printable ? "-" : event.code || "-";
    const keyCode = printable ? "-" : event.keyCode;
    const base = `keydown key=${key} code=${code} kc=${keyCode} comp=${event.isComposing} rep=${event.repeat}`
      + ` mods=${[event.ctrlKey && "c", event.metaKey && "m", event.altKey && "a", event.shiftKey && "s"].filter(Boolean).join("") || "-"}`
      + ` target=${describe(event.target)} active=${describe(document.activeElement)}`;
    setTimeout(() => {
      const decision = lastComposerShortcutDecision.event === event ? lastComposerShortcutDecision.reason : "not-reached";
      const scrollNote = SCROLL_KEYS.has(event.key) ? ` scroll=${scrollBefore}→${transcriptScrollTop()}` : "";
      // Shortcut recorder (Settings → Navigation): whether it is recording and what each binding field now holds.
      const recorder = document.querySelector('[data-shortcut-recorder][aria-pressed="true"]');
      const fields = [...document.querySelectorAll<HTMLInputElement>('input[id^="shortcut-"]')].map((input) => `${input.id}=${JSON.stringify(input.value)}`);
      const recorderNote = fields.length ? ` recording=${recorder ? 1 : 0} ${fields.join(" ")}` : "";
      record(`${base} prevented=${event.defaultPrevented} enterFallback=${decision} activeAfter=${describe(document.activeElement)}${scrollNote}${recorderNote} ${viewportNote()}`);
    }, 120);
  }, true);
}
