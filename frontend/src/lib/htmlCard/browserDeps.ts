/**
 * Browser-side parser + inert sanitizer for HTML cards (TASK-1546).
 *
 * DOMParser documents never execute scripts or fetch resources. The inert
 * sanitizer uses DOMPurify with every navigation control removed: an empty
 * sandbox still lets a clicked link navigate its own frame, so stripping
 * `href` & co. is load-bearing for the no-network guarantee, not cosmetic.
 * Images survive only as data: URLs (the CSP enforces the same).
 */
import DOMPurify from "dompurify";
import { INERT_FORBIDDEN_ATTRS, INERT_FORBIDDEN_TAGS, type NormalizeDeps } from "./document";

const DATA_IMAGE_RE = /^data:image\/(?:png|gif|jpe?g|webp|avif|bmp|svg\+xml)[;,]/i;

let purifier: ReturnType<typeof DOMPurify> | null = null;

function getPurifier() {
  if (purifier) return purifier;
  const instance = DOMPurify(window);
  instance.addHook("uponSanitizeAttribute", (node, data) => {
    // Keep <img src="data:image/..."> only; every other src was forbidden below.
    if (data.attrName === "src" && node.nodeName === "IMG" && DATA_IMAGE_RE.test(data.attrValue.trim())) {
      data.forceKeepAttr = true;
    }
  });
  instance.addHook("afterSanitizeAttributes", (node) => {
    // Any surviving <a>/<area> is decoration only; make sure it cannot navigate.
    if (node.nodeName === "A" || node.nodeName === "AREA") {
      node.removeAttribute("href");
      node.removeAttribute("target");
    }
    if (node.nodeName === "META") node.remove();
  });
  purifier = instance;
  return instance;
}

export function sanitizeInertHtml(html: string): string {
  return getPurifier().sanitize(html, {
    USE_PROFILES: { html: true, svg: true },
    FORBID_TAGS: [...INERT_FORBIDDEN_TAGS, "use", "animate", "set", "animateMotion", "animateTransform", "foreignObject", "image", "feImage"],
    FORBID_ATTR: [...INERT_FORBIDDEN_ATTRS],
    ALLOW_DATA_ATTR: true,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    WHOLE_DOCUMENT: false,
    FORCE_BODY: true,
    ADD_TAGS: ["style"],
  }) as string;
}

export const browserNormalizeDeps: NormalizeDeps = {
  parse: (html) => new DOMParser().parseFromString(html, "text/html"),
  sanitize: sanitizeInertHtml,
};
