/**
 * Opt-in app styling for HTML artifacts (TASK-3550).
 *
 * An artifact that carries `<meta name="bawthub-styles" content="app">` gets
 * the app's own compiled stylesheet (the same CSS `styles="app"` html-cards
 * use, collected from the page by `getAppStyles`) and the page's runtime
 * theme variables, so a mockup written with the app's real classes and
 * markup looks like the app. The flag lives in the document, so it survives
 * revisions (pull, edit, push) untouched. Artifacts without it render exactly
 * as before. The frame stays sandboxed without same-origin: only CSS text
 * crosses into it, never a credential.
 */
import { escapeStyleText, safeCssValue, type CardAppStyles } from "@/lib/htmlCard/document";

const META_RE = /<meta\b[^>]*>/gi;
const NAME_RE = /\bname\s*=\s*(["']?)bawthub-styles\1(?=[\s/>])/i;
const CONTENT_RE = /\bcontent\s*=\s*(["']?)app\1(?=[\s/>])/i;

/** True when the document opts into app styles. */
export function wantsAppStyles(html: string): boolean {
  for (const tag of html.match(META_RE) ?? []) {
    if (NAME_RE.test(tag) && CONTENT_RE.test(tag)) return true;
  }
  return false;
}

/** The page's runtime theme variables: `--*` custom properties set inline on <html>. */
export function rootVariables(root: HTMLElement | null = typeof document === "undefined" ? null : document.documentElement): string {
  if (!root) return "";
  const out: string[] = [];
  for (const name of Array.from(root.style)) {
    if (!/^--[A-Za-z0-9_-]{1,80}$/.test(name)) continue;
    const value = safeCssValue(root.style.getPropertyValue(name).trim(), "");
    if (value) out.push(`${name}:${value}`);
  }
  return out.length ? `:root{${out.join(";")}}` : "";
}

/**
 * The app CSS, then the page's variables, then an unlayered frame fix-up: the
 * app pins `html, body` to the viewport with `overflow: clip`, which would stop
 * a full-page artifact scrolling. The artifact's own styles come later in the
 * document and win.
 */
export function appStyleHead(app: CardAppStyles, variables = ""): string {
  const bg = safeCssValue(app.background, "#0b1220");
  const fg = safeCssValue(app.color, "#e2e8f0");
  const font = safeCssValue(app.fontFamily, "system-ui,sans-serif");
  // The app's `overscroll-behavior-y: none` is reset too (TASK-3706): when an
  // artifact makes body its own scroll box, it stopped the wheel reaching the page.
  const frame = `html{height:auto;overflow:auto;overscroll-behavior:auto;color-scheme:dark}`
    + `body{height:auto;min-height:100vh;overflow:visible;overscroll-behavior:auto;margin:0;background:${bg};color:${fg};font-family:${font}}`;
  return `<style data-playground-app-styles="">${escapeStyleText(app.css)}</style>`
    + (variables ? `<style>${escapeStyleText(variables)}</style>` : "")
    + `<style>${frame}</style>`;
}

const DOCTYPE_RE = /^\s*<!doctype[^>]*>/i;
const HEAD_OPEN_RE = /<head\b[^>]*>/i;
const HTML_OPEN_RE = /<html\b[^>]*>/i;

/** Insert the app styles ahead of the artifact's own, never before a doctype. */
export function withAppStyles(html: string, app: CardAppStyles, variables = ""): string {
  const block = appStyleHead(app, variables);
  for (const re of [HEAD_OPEN_RE, HTML_OPEN_RE, DOCTYPE_RE]) {
    const match = re.exec(html);
    if (match) {
      const at = match.index + match[0].length;
      return html.slice(0, at) + block + html.slice(at);
    }
  }
  return block + html;
}
