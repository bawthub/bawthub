/**
 * Fenced HTML card document construction (TASK-1546).
 *
 * Every card renders in an opaque-origin `srcdoc` iframe (never
 * `allow-same-origin`). Two modes:
 *
 * - `inert` (default): `sandbox=""` — the browser itself refuses to run any
 *   script — plus `script-src 'none'` and a sanitized body with every
 *   navigation control removed (an empty sandbox still lets a clicked link
 *   navigate its own frame). No network: resources are CSP-limited to
 *   data:/blob: images and inline styles.
 * - `run`: the user's explicit per-card consent. `sandbox="allow-scripts allow-forms"`
 *   and inline scripts allowed. The CSP still denies fetch/XHR/WebSocket and
 *   external resources, but script-capable frames can self-navigate or open
 *   WebRTC, so Run is NOT a no-network guarantee (see DESIGN.md §3).
 *
 * The CSP is delivered as the first element of a fixed wrapper. Card content
 * is never interpolated into the prefix, policy, bootstrap or theme.
 */

export type HtmlCardMode = "inert" | "run";

/** Hard cap on fence body size, checked before any parsing or frame build. */
export const HTML_CARD_MAX_BYTES = 262_144;
export const HTML_CARD_CHANNEL = "bawthub.html-card";
export const HTML_CARD_PROTOCOL_VERSION = 1;

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

const COMMON_CSP: ReadonlyArray<readonly [string, string]> = [
  ["default-src", "'none'"],
  ["style-src", "'unsafe-inline'"],
  ["img-src", "data: blob:"],
  ["font-src", "'none'"],
  ["connect-src", "'none'"],
  ["media-src", "'none'"],
  ["frame-src", "'none'"],
  ["child-src", "'none'"],
  ["worker-src", "'none'"],
  ["object-src", "'none'"],
  ["manifest-src", "'none'"],
  ["base-uri", "'none'"],
  ["form-action", "'none'"],
];

export interface CardCspOptions {
  /** App styles (TASK-1981) and the emoji font (TASK-4764) embed web fonts as data: URLs. */
  dataFonts?: boolean;
}

/** Directive list for a mode; exported for structural guard tests. */
export function cardCspDirectives(mode: HtmlCardMode, { dataFonts = false }: CardCspOptions = {}): Array<[string, string]> {
  const script: Array<[string, string]> = mode === "run"
    ? [["script-src", "'unsafe-inline'"], ["script-src-attr", "'unsafe-inline'"]]
    : [["script-src", "'none'"], ["script-src-attr", "'none'"]];
  const common = COMMON_CSP.map(([k, v]) => [k, k === "font-src" && dataFonts ? "data:" : v] as [string, string]);
  return [...common, ...script];
}

export function cardCsp(mode: HtmlCardMode, options: CardCspOptions = {}): string {
  return cardCspDirectives(mode, options).map(([k, v]) => `${k} ${v}`).join("; ");
}

/** The iframe `sandbox` attribute for a mode. Never same-origin, top-navigation,
 * popups, modals or downloads. Forms only reach a running card's own submit code
 * (TASK-5099): the CSP's `form-action 'none'` stops them being sent anywhere. */
export function cardSandbox(mode: HtmlCardMode): string {
  return mode === "run" ? "allow-scripts allow-forms" : "";
}

/** Permissions-policy for the frame: deny powerful features outright. */
export const CARD_IFRAME_ALLOW = [
  "camera", "microphone", "geolocation", "clipboard-read", "clipboard-write",
  "fullscreen", "display-capture", "payment", "usb", "serial",
  "midi", "publickey-credentials-get", "screen-wake-lock", "xr-spatial-tracking",
].map((feature) => `${feature} 'none'`).join("; ");

export interface CardTheme {
  background: string;
  surface: string;
  foreground: string;
  muted: string;
  accent: string;
}

export const DEFAULT_CARD_THEME: CardTheme = {
  background: "#0b1220",
  surface: "#111a2b",
  foreground: "#e2e8f0",
  muted: "#94a3b8",
  accent: "#38bdf8",
};

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function themeCss(theme: CardTheme): string {
  const safe = (value: string, fallback: string) => (HEX_COLOR_RE.test(value) ? value : fallback);
  const t = {
    background: safe(theme.background, DEFAULT_CARD_THEME.background),
    surface: safe(theme.surface, DEFAULT_CARD_THEME.surface),
    foreground: safe(theme.foreground, DEFAULT_CARD_THEME.foreground),
    muted: safe(theme.muted, DEFAULT_CARD_THEME.muted),
    accent: safe(theme.accent, DEFAULT_CARD_THEME.accent),
  };
  return `:root{color-scheme:dark;--card-bg:${t.background};--card-surface:${t.surface};--card-fg:${t.foreground};--card-muted:${t.muted};--card-accent:${t.accent}}`
    + "html,body{margin:0;padding:0}body{background:var(--card-bg);color:var(--card-fg);"
    + "font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:max(var(--minimum-text-size, 12px), 14px);line-height:1.5;padding:12px;box-sizing:border-box;overflow-wrap:anywhere}"
    + "a{color:var(--card-accent)}";
}

/**
 * Opt-in app stylesheet (TASK-1981). Trusted parent content only: the CSS the
 * BawtHub page itself loaded, never anything from the card. `background`,
 * `color` and `fontFamily` are the parent body's computed values so copied
 * component markup sits on the same surface as the real thing.
 */
export interface CardAppStyles {
  css: string;
  background: string;
  color: string;
  fontFamily: string;
}

/** The site's emoji font for a frame that shows emoji, with the page's font stack that names it. */
export interface EmojiFont {
  css: string;
  fontFamily: string;
}

/** Before the author's styles, so a card that sets its own fonts keeps them. */
export function emojiFontBlock(emoji: EmojiFont): string {
  const font = safeCssValue(emoji.fontFamily, "");
  return `<style data-emoji-font="">${escapeStyleText(emoji.css)}${font ? `body{font-family:${font}}` : ""}</style>`;
}

/** Keep trusted CSS inside its <style>: `<` is only legal CSS inside strings,
 * where the `\3c ` escape means the same character. */
export function escapeStyleText(css: string): string {
  return css.replace(/<\/(style)/gi, "\\3c /$1").replace(/<!--/g, "\\3c !--");
}

/** Computed CSS values are plain; refuse anything that could close the rule. */
export function safeCssValue(value: string, fallback: string): string {
  return value && !/[;{}<>\\]/.test(value) && value.length <= 400 ? value : fallback;
}

/**
 * App mode: the base theme drops into the lowest cascade layer so the app's own
 * layers (Tailwind theme/base/components/utilities) win, then the app CSS, then
 * a small unlayered frame fix-up. The app's `html, body { height: 100%;
 * overflow: clip }` would otherwise stop inline cards scrolling and break Run
 * sizing. Author styles follow in the body and win over all of it.
 */
function appStyleBlocks(theme: CardTheme, app: CardAppStyles): string {
  const bg = safeCssValue(app.background, "var(--card-bg)");
  const fg = safeCssValue(app.color, "var(--card-fg)");
  const font = safeCssValue(app.fontFamily, "system-ui,sans-serif");
  const frame = `html{height:auto;overflow:auto}body{height:auto;min-height:0;overflow:visible;margin:0;padding:12px;box-sizing:border-box;background:${bg};color:${fg};font-family:${font}}`;
  return `<style>@layer bawthub-card-theme{${themeCss(theme)}}</style>`
    + `<style data-card-app-styles="">${escapeStyleText(app.css)}</style>`
    + `<style>${frame}</style>`;
}

/** JSON for embedding inside an inline <script>: no `</script>` or HTML comment openers. */
function scriptJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/[\u2028\u2029]/g, (c) => (c === "\u2028" ? "\\u2028" : "\\u2029"));
}

/**
 * TASK-3603: a srcdoc frame takes the parent's URL as its base, so a plain
 * `<a href="#id">` resolves to the app page + hash and navigates the frame
 * away. Handle same-document hash links in the frame instead: scroll to the
 * id (or named anchor), or to the top for a bare `#`.
 */
export const HASH_LINK_SCRIPT = "(function(){document.addEventListener('click',function(e){if(e.defaultPrevented||e.button)return;"
  + "var a=e.target&&e.target.closest?e.target.closest('a[href]'):null;if(!a)return;var h=a.getAttribute('href')||'';"
  + "if(h.charAt(0)!=='#'){try{var u=new URL(h,document.baseURI),b=new URL(document.baseURI);if(!u.hash||u.origin+u.pathname+u.search!==b.origin+b.pathname+b.search)return;h=u.hash}catch(x){return}}"
  + "e.preventDefault();var id=h.slice(1);try{id=decodeURIComponent(id)}catch(x){}"
  + "var t=id?(document.getElementById(id)||document.getElementsByName(id)[0]):null;"
  // Instant jump, then re-align for 2s while lazy images above it load and shift it.
  + "if(!t){if(!id)window.scrollTo(0,0);return}var go=function(){t.scrollIntoView({block:'start'})};go();"
  + "var end=Date.now()+2000;var f=function(){if(Date.now()<end)go();else document.removeEventListener('load',f,true)};"
  + "document.addEventListener('load',f,true);setTimeout(function(){document.removeEventListener('load',f,true)},2100);});})();";

/** Trusted bootstrap for run mode: ready, bounded resize and error codes only. */
function runBootstrap(instance: string, parentOrigin: string): string {
  const cfg = scriptJson({ channel: HTML_CARD_CHANNEL, version: HTML_CARD_PROTOCOL_VERSION, instance, parentOrigin });
  return `(function(){var c=${cfg};var p=window.parent;function s(m){m.channel=c.channel;m.version=c.version;m.instance=c.instance;try{p.postMessage(m,c.parentOrigin)}catch(e){}}`
    + "var last=0;function r(){var b=document.body;if(!b)return;var h=Math.ceil(Math.max(b.scrollHeight,b.getBoundingClientRect().height));if(h&&Math.abs(h-last)>1){last=h;s({type:'resize',height:h})}}"
    + "window.addEventListener('error',function(){s({type:'error',code:'runtime-error'})});"
    + "window.addEventListener('unhandledrejection',function(){s({type:'error',code:'unhandled-rejection'})});"
    + "window.addEventListener('load',function(){s({type:'ready'});r();try{new ResizeObserver(r).observe(document.body)}catch(e){setInterval(r,500)}});"
    + "})();" + HASH_LINK_SCRIPT;
}

export interface BuildCardDocumentOptions {
  /** Author body, already normalized/sanitized for the mode by `normalizeCardBody`. */
  body: string;
  mode: HtmlCardMode;
  instance: string;
  parentOrigin: string;
  theme?: CardTheme;
  /** Opt-in app stylesheet (``styles="app"``); trusted parent CSS only. */
  appStyles?: CardAppStyles | null;
  /** Set when the card shows emoji. */
  emojiFont?: EmojiFont | null;
}

/**
 * Build the full srcdoc. Order matters: doctype, charset, then the CSP meta
 * before any author byte. Later author CSP metas can only tighten it.
 */
export function buildCardDocument({ body, mode, instance, parentOrigin, theme = DEFAULT_CARD_THEME, appStyles = null, emojiFont = null }: BuildCardDocumentOptions): string {
  const head = [
    "<!doctype html>",
    "<html><head>",
    `<meta http-equiv="Content-Security-Policy" content="${cardCsp(mode, { dataFonts: appStyles !== null || emojiFont !== null })}">`,
    '<meta charset="utf-8">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    appStyles ? appStyleBlocks(theme, appStyles) : `<style>${themeCss(theme)}</style>`,
    emojiFont ? emojiFontBlock(emojiFont) : "",
    mode === "run" ? `<script>${runBootstrap(instance, parentOrigin)}</script>` : "",
    "</head><body>",
  ].join("");
  return `${head}${body}</body></html>`;
}

/** Elements that may only belong to the wrapper's document head/control. */
export const DOCUMENT_CONTROL_TAGS = ["base", "meta", "link", "title"] as const;

/** Navigation-bearing attributes stripped in inert mode. */
export const INERT_FORBIDDEN_ATTRS = [
  "href", "xlink:href", "action", "formaction", "ping", "srcset", "src",
  "background", "poster", "data", "codebase", "cite", "longdesc", "target",
] as const;

export const INERT_FORBIDDEN_TAGS = [
  ...DOCUMENT_CONTROL_TAGS, "script", "noscript", "iframe", "frame", "frameset",
  "object", "embed", "applet", "portal", "form", "template",
] as const;

export interface NormalizeDeps {
  /** HTML parser producing an inert Document (no script execution, no loads). */
  parse: (html: string) => Document;
  /** Restrictive sanitizer for inert mode (DOMPurify in the browser). */
  sanitize: (html: string) => string;
}

/**
 * Turn author fence text (a fragment or a whole document, as bots often write)
 * into a body fragment for the fixed wrapper. Parse-based, not regex-based:
 * head styles/scripts are kept in order ahead of the body content; document
 * control elements are dropped. Inert mode then runs the restrictive sanitizer.
 */
export function normalizeCardBody(source: string, mode: HtmlCardMode, deps: NormalizeDeps): string {
  const doc = deps.parse(source);
  for (const tag of DOCUMENT_CONTROL_TAGS) {
    doc.querySelectorAll(tag).forEach((el) => el.remove());
  }
  const headParts = Array.from(doc.head?.children ?? [])
    .filter((el) => el.tagName === "STYLE" || el.tagName === "SCRIPT")
    .map((el) => el.outerHTML);
  const fragment = headParts.join("") + (doc.body?.innerHTML ?? "");
  return mode === "inert" ? deps.sanitize(fragment) : fragment;
}

export type CardMessage =
  | { type: "ready" }
  | { type: "resize"; height: number }
  | { type: "error"; code: "runtime-error" | "unhandled-rejection" };

const ENVELOPE_KEYS = ["channel", "version", "instance", "type"];

/**
 * Validate a frame → parent message against the exact v1 schema. The caller
 * must ALSO check `event.source === iframe.contentWindow`; opaque frames report
 * origin "null", which is not authentication.
 */
export function parseCardMessage(data: unknown, instance: string): CardMessage | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  if (Object.getPrototypeOf(data) !== Object.prototype) return null;
  const msg = data as Record<string, unknown>;
  if (msg.channel !== HTML_CARD_CHANNEL || msg.version !== HTML_CARD_PROTOCOL_VERSION || msg.instance !== instance) return null;
  const keys = Object.keys(msg);
  const only = (...extra: string[]) => keys.length === ENVELOPE_KEYS.length + extra.length
    && keys.every((k) => ENVELOPE_KEYS.includes(k) || extra.includes(k));
  switch (msg.type) {
    case "ready":
      return only() ? { type: "ready" } : null;
    case "resize": {
      const h = msg.height;
      if (!only("height") || typeof h !== "number" || !Number.isFinite(h) || h < 0 || h > 100_000) return null;
      return { type: "resize", height: h };
    }
    case "error":
      if (!only("code") || (msg.code !== "runtime-error" && msg.code !== "unhandled-rejection")) return null;
      return { type: "error", code: msg.code };
    default:
      return null;
  }
}

/** Title from the fence info string: only `title="…"` / `title='…'`, plain text, max 120 chars. */
export function parseCardTitle(meta: string | null | undefined): string {
  const fallback = "Interactive card";
  if (!meta) return fallback;
  const match = /(?:^|\s)title=(?:"([^"]*)"|'([^']*)')/.exec(meta);
  const raw = (match?.[1] ?? match?.[2] ?? "").replace(/\s+/g, " ").trim();
  if (!raw) return fallback;
  const chars = Array.from(raw);
  return chars.length > 120 ? `${chars.slice(0, 119).join("")}…` : raw;
}

export type CardStyles = "app" | null;

/** Opt-in stylesheet from the fence info string: only `styles="app"` / `styles='app'`. */
export function parseCardStyles(meta: string | null | undefined): CardStyles {
  if (!meta) return null;
  const match = /(?:^|\s)styles=(?:"([^"]*)"|'([^']*)')/.exec(meta);
  return (match?.[1] ?? match?.[2] ?? "").trim().toLowerCase() === "app" ? "app" : null;
}

/**
 * Raw-source closure check for a fenced code node: the slice must end in a
 * closing fence line of the same character and at least the opening length.
 * While streaming, a close at the very end of the text is provisional (more
 * characters may still extend it), so it only counts once a newline follows
 * or the text is complete.
 */
export function isFenceClosed(fenceSource: string, followedByNewline: boolean, complete: boolean): boolean {
  const lines = fenceSource.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  if (lines.length < 2) return false;
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0]);
  if (!open) return false;
  const char = open[1][0];
  const close = new RegExp(`^ {0,3}\\${char}{${open[1].length},}[ \\t]*$`);
  if (!close.test(lines[lines.length - 1])) return false;
  return followedByNewline || complete;
}
