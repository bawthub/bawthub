/**
 * Mockup tags (TASK-3876): `<bh-…>` elements in an app-styled page become
 * BawtHub's real components.
 *
 * The page around the sandboxed frame renders each tag's component to static
 * HTML and only that markup goes into the frame, so tags work with scripts off
 * (previews, inert cards), need no app bundle inside the sandbox, and can't
 * drift from the app. The page's own HTML is only ever parsed into an inert
 * document here, never attached to the app or handed to React as markup.
 */

/** Attributes and content of one tag, as the renderer sees them. */
export interface MockupTag {
  name: string;
  attrs: Record<string, string>;
  /** The tag's text, common indentation removed: Markdown, output, a label. */
  text: string;
  /** Stands for the tag's HTML content: put it where children go. "" when empty. */
  slot: string;
  /** Drawn for the phone frame of a `<bh-page>`. */
  phone?: boolean;
  /** `<bh-page>` only: its states, each as the documents its frames show. */
  states?: PageState[];
}

export interface PageState {
  name: string;
  phone: string;
  desktop: string;
}

/** Static HTML for a tag, or null when the tag doesn't exist. */
export type RenderTag = (tag: MockupTag) => string | null;

const TAG_RE = /<bh-[a-z]/i;
const SELF_CLOSING_RE = /<(bh-[a-z0-9-]+)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>]+?))?)*)\s*\/>/gi;
/** Private-use characters: React leaves them alone and no page writes them. */
const SLOT_RE = /\uE000(\d+)\uE001/g;

export function hasMockupTags(html: string): boolean {
  return TAG_RE.test(html);
}

/** HTML ignores `/>` on custom elements and would swallow everything after one. */
export function closeSelfClosing(html: string): string {
  return html.replace(SELF_CLOSING_RE, "<$1$2></$1>");
}

export function dedent(text: string): string {
  const lines = text.replace(/\t/g, "  ").split("\n");
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  // Text that starts right after the opening tag has no indentation of its own.
  const body = lines.length > 1 && !/^\s/.test(lines[0]) ? lines.slice(1) : lines;
  const indent = Math.min(...body.filter((line) => line.trim()).map((line) => line.length - line.trimStart().length));
  if (!Number.isFinite(indent) || indent === 0) return lines.join("\n");
  return lines.map((line) => (body.includes(line) ? line.slice(Math.min(indent, line.length - line.trimStart().length)) : line)).join("\n");
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Shown in place of a tag that can't be drawn, so a typo is never blank space. */
export function tagNote(message: string): string {
  return `<span data-bh-note style="display:inline-block;padding:4px 8px;border:1px dashed #f87171;border-radius:6px;background:#450a0a;color:#fecaca;font-family:system-ui,sans-serif;font-size:var(--text-caption);line-height:1.4">${escapeHtml(message)}</span>`;
}

/** Attributes the page's own CSS and scripts may need on the drawn element. */
const isHook = (name: string) => name === "id" || name === "class" || name === "style" || name === "hidden" || /^(data-|aria-|on)/.test(name);

function applyHooks(from: Element, html: string): string {
  const hooks = Array.from(from.attributes).filter((attr) => isHook(attr.name));
  if (!hooks.length) return html;
  const template = from.ownerDocument.createElement("template");
  template.innerHTML = html;
  const root = template.content.firstElementChild;
  if (!root) return html;
  for (const { name, value } of hooks) {
    if (name === "class") root.setAttribute("class", `${root.getAttribute("class") ?? ""} ${value}`.trim());
    else if (name === "style") root.setAttribute("style", `${root.getAttribute("style") ?? ""};${value}`.replace(/^;/, ""));
    else root.setAttribute(name, value);
  }
  return template.innerHTML;
}

/** Stands for the app stylesheet in a frame's document; filled in by `fillAppStyles`. */
export const APP_STYLES_MARK = "bh-app-styles-go-here";
/** Ends the part every frame's document shares, so later states can reuse it. */
export const FRAME_HEAD_END = '<meta name="bh-frame-head-end">';

/** Give the frames the app's styles: they sit inside escaped srcdoc attributes. */
export function fillAppStyles(html: string, styles: string): string {
  if (!html.includes(APP_STYLES_MARK)) return html;
  const escaped = styles.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  return html.split(APP_STYLES_MARK).join(escaped);
}

/**
 * What a frame shows for one state: everything in the page, minus the other states.
 * `styles`: the `<style>` blocks written outside the page, which a frame can't see by itself.
 */
function frameDocument(page: Element, state: string, render: RenderTag, phone: boolean, styles: string): string {
  const content = page.cloneNode(true) as Element;
  for (const el of Array.from(content.querySelectorAll("bh-state"))) {
    if (el.getAttribute("name") === state) el.replaceWith(...Array.from(el.childNodes));
    else el.remove();
  }
  expandTags(content, render, phone);
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${APP_STYLES_MARK}${styles}${FRAME_HEAD_END}</head><body class="app-page-background">${content.innerHTML}</body></html>`;
}

function pageStates(page: Element, render: RenderTag, styles: string): PageState[] {
  const names = new Set(Array.from(page.querySelectorAll("bh-state"), (el) => el.getAttribute("name") ?? ""));
  return Array.from(names.size ? names : [""], (name) => ({
    name,
    phone: frameDocument(page, name, render, true, styles),
    desktop: frameDocument(page, name, render, false, styles),
  }));
}

/** Draw every tag under an inert document or element, innermost first. */
export function expandTags(root: Document | Element, render: RenderTag, phone = false): void {
  const doc = root.ownerDocument ?? (root as Document);
  const tags = Array.from(root.querySelectorAll("*")).filter((el) => el.localName.startsWith("bh-")).reverse()
    // A page draws its own content, once per frame, so it goes before that content.
    .sort((a, b) => Number(b.localName === "bh-page") - Number(a.localName === "bh-page"));
  // Read before any tag is drawn, so a drawn component's own styles aren't among them.
  const styles = Array.from(root.querySelectorAll("style")).filter((el) => !el.closest("bh-page")).map((el) => el.outerHTML).join("");
  tags.forEach((el, index) => {
    // Already drawn inside its page's frames.
    if (!root.contains(el)) return;
    const inner = el.innerHTML;
    const token = `\uE000${index}\uE001`;
    let html: string | null;
    try {
      html = render({
        name: el.localName,
        attrs: Object.fromEntries(Array.from(el.attributes, (attr) => [attr.name, attr.value])),
        text: dedent(el.textContent ?? ""),
        slot: inner.trim() ? token : "",
        phone,
        states: el.localName === "bh-page" ? pageStates(el, render, styles) : undefined,
      });
      html = html === null
        ? tagNote(`Unknown tag <${el.localName}>`) + inner
        : applyHooks(el, html.replace(SLOT_RE, (match) => (match === token ? inner : match)));
    } catch (error) {
      html = tagNote(`<${el.localName}>: ${error instanceof Error ? error.message : "couldn't be drawn"}`);
    }
    const template = doc.createElement("template");
    template.innerHTML = html;
    el.replaceWith(template.content);
  });
}

/**
 * What AppMainNav measures and does on a phone: the menu's last section clears
 * the controls tab, and the menu opens scrolled to the current section.
 */
export const PHONE_BAR = `<style>.app-primary-nav{--phone-nav-trailing:48px}</style><script>addEventListener("DOMContentLoaded",function(){var s=document.querySelector("[data-active-section]");if(s)s.scrollIntoView({block:"nearest",inline:"nearest"})})</script>`;

/**
 * A whole page with its tags drawn. Pages without tags come back untouched.
 * `phone`: the page itself is shown phone-wide, so tags outside a `<bh-page>`
 * are drawn for a phone too (TASK-4085); a `<bh-page>` draws both either way.
 */
export function expandPage(html: string, render: RenderTag, phone = false): string {
  if (!hasMockupTags(html)) return html;
  const doc = new DOMParser().parseFromString(closeSelfClosing(html), "text/html");
  const bareBar = phone && Array.from(doc.querySelectorAll("bh-top-bar")).some((el) => !el.closest("bh-page"));
  expandTags(doc, render, phone);
  if (bareBar) doc.head.insertAdjacentHTML("beforeend", PHONE_BAR);
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}
