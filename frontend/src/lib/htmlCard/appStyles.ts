/**
 * Parent-side collector for app-styled HTML cards (TASK-1981).
 *
 * Reads the page's own compiled, same-origin stylesheets (Tailwind theme
 * tokens, the utilities the app actually uses, globals/typography) once and
 * caches the string. Cross-origin sheets (CDN highlight themes) are unreadable
 * by design and skipped. Same-origin web fonts are inlined as data: URLs so
 * cards can use custom fonts without network; a font that cannot be read is dropped and
 * the card falls back to the system font. Nothing here ever reads card content.
 *
 * The cache is keyed by a cheap stylesheet signature, so dev HMR CSS edits are
 * picked up by the next card that mounts.
 */
import type { CardAppStyles } from "./document";

type FontCache = Map<string, Promise<string | null>>;

const fontData: FontCache = new Map();
let cached: { signature: string; promise: Promise<CardAppStyles> } | null = null;

function readableSheets(doc: Document): CSSStyleSheet[] {
  const sheets: CSSStyleSheet[] = [];
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      void sheet.cssRules; // throws SecurityError for cross-origin sheets
      if (!sheet.disabled) sheets.push(sheet);
    } catch {
      /* cross-origin: skipped */
    }
  }
  return sheets;
}

/** Cheap change detector: sheet count, rule counts and owner identity order. */
function signature(sheets: CSSStyleSheet[]): string {
  return sheets
    .map((sheet) => {
      const owner = sheet.ownerNode as Element | null;
      const id = owner?.getAttribute?.("data-vite-dev-id") ?? sheet.href ?? owner?.tagName ?? "";
      return `${id}:${sheet.cssRules.length}`;
    })
    .join("|");
}

const URL_RE = /url\(\s*(["']?)([^"')]+)\1\s*\)/g;

function fontToDataUrl(href: string): Promise<string | null> {
  let pending = fontData.get(href);
  if (!pending) {
    pending = fetch(href, { credentials: "same-origin" })
      .then(async (res) => {
        if (!res.ok) return null;
        const blob = await res.blob();
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      })
      .catch(() => null);
    fontData.set(href, pending);
  }
  return pending;
}

/** @font-face with every same-origin url() inlined, or null to drop the rule. */
async function inlineFontFace(cssText: string, base: string, origin: string): Promise<string | null> {
  const urls = Array.from(cssText.matchAll(URL_RE), (m) => m[2]);
  let out = cssText;
  for (const raw of urls) {
    if (raw.startsWith("data:")) continue;
    let href: URL;
    try {
      href = new URL(raw, base);
    } catch {
      return null;
    }
    if (href.origin !== origin) return null;
    const data = await fontToDataUrl(href.href);
    if (!data) return null;
    out = out.split(raw).join(data);
  }
  return out;
}

async function collect(sheets: CSSStyleSheet[], doc: Document): Promise<CardAppStyles> {
  const origin = doc.location?.origin ?? "";
  const parts: string[] = [];
  for (const sheet of sheets) {
    const base = sheet.href ?? doc.baseURI;
    for (const rule of Array.from(sheet.cssRules)) {
      // @import would be a network fetch from the card (blocked by its CSP), so
      // imported rules are dropped. The app bundle has none today.
      if (rule.constructor.name === "CSSImportRule" || rule.cssText.startsWith("@import")) continue;
      if (rule.cssText.startsWith("@font-face")) {
        const inlined = await inlineFontFace(rule.cssText, base, origin);
        if (inlined) parts.push(inlined);
        continue;
      }
      parts.push(rule.cssText);
    }
  }
  const body = doc.body ? getComputedStyle(doc.body) : null;
  return {
    css: parts.join("\n"),
    background: body?.backgroundColor ?? "",
    color: body?.color ?? "",
    fontFamily: body?.fontFamily ?? "",
  };
}

/** The page's compiled CSS for `styles="app"` cards; cached until the sheets change. */
export function getAppStyles(doc: Document = document): Promise<CardAppStyles> {
  const sheets = readableSheets(doc);
  const sig = signature(sheets);
  if (!cached || cached.signature !== sig) {
    const entry = { signature: sig, promise: collect(sheets, doc) };
    cached = entry;
    // A failed collection must not stick: the next card retries.
    entry.promise.catch(() => { if (cached === entry) cached = null; });
  }
  return cached.promise;
}

/** Test seam. */
export function resetAppStylesCache(): void {
  cached = null;
  fontData.clear();
}
