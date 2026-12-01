// Shared highlight.js language registry + a `common`-free rehype plugin.
//
// Both the canonical RichMarkdown pipeline and the standalone HighlightedCode
// component use the same curated language set.
//
// Why this file and not plain `rehype-highlight`: rehype-highlight v7 does
// `import {common, createLowlight} from 'lowlight'` at module top, which
// pulls all 35 lowlight "common" language modules into the dev module graph
// even when you pass your own `{ languages }`. Importing `lowlight` directly
// with our own thin plugin loads only what we register here.

import type { ElementContent, Element, Root } from "hast";
import type { LanguageFn } from "highlight.js";
import { toText } from "hast-util-to-text";
import { createLowlight } from "lowlight";
import { visit } from "unist-util-visit";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import python from "highlight.js/lib/languages/python";
import bash from "highlight.js/lib/languages/bash";
import json from "highlight.js/lib/languages/json";
import css from "highlight.js/lib/languages/css";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import sql from "highlight.js/lib/languages/sql";
import markdown from "highlight.js/lib/languages/markdown";
import diff from "highlight.js/lib/languages/diff";
import ini from "highlight.js/lib/languages/ini";
import plaintext from "highlight.js/lib/languages/plaintext";

export const highlightLanguages: Record<string, LanguageFn> = {
  typescript,
  javascript,
  python,
  bash,
  json,
  css,
  xml,
  yaml,
  sql,
  markdown,
  diff,
  ini,
  plaintext,
};

// Module-level singleton — cheaper than re-registering on every plugin call.
const lowlight = createLowlight(highlightLanguages);
// Useful aliases so ```sh / ```ts / etc. resolve to the right grammar.
lowlight.registerAlias({
  bash: ["sh", "shell", "zsh", "dockerfile"],
  typescript: ["ts", "tsx", "prisma"],
  javascript: ["js", "jsx"],
  python: ["py"],
  xml: ["html", "htm", "svg", "vue"],
  yaml: ["yml"],
  ini: ["toml", "conf", "cfg"],
  markdown: ["md", "mdx"],
});

function detectLangFromClassName(node: Element): string | false | undefined {
  const list = node.properties?.className;
  if (!Array.isArray(list)) return undefined;
  let name: string | undefined;
  for (const raw of list) {
    const value = String(raw);
    if (value === "no-highlight" || value === "nohighlight") return false;
    if (!name && value.startsWith("lang-")) name = value.slice(5);
    if (!name && value.startsWith("language-")) name = value.slice(9);
  }
  return name;
}

/**
 * Minimal rehype plugin replicating the parts of rehype-highlight we use,
 * minus the `lowlight/common` import bloat.  Highlights `<pre><code>` blocks
 * using ONLY the languages registered above.  Unknown languages render as
 * plain text (no error thrown), matching rehype-highlight's behaviour with
 * `plainText` for unregistered names.
 */
export function rehypeHighlightCurated(): (tree: Root) => undefined {
  return function transform(tree) {
    visit(tree, "element", function (node, _, parent) {
      if (
        node.tagName !== "code" ||
        !parent ||
        parent.type !== "element" ||
        (parent as Element).tagName !== "pre"
      ) {
        return;
      }

      const lang = detectLangFromClassName(node);
      if (lang === false) return; // explicit no-highlight
      // No detection fallback — saves CPU and avoids surprises.  If the
      // codeblock has no `language-*` class, just leave it as plain text.
      if (!lang) return;

      // Skip languages we don't register — avoids "Unknown language" throws.
      if (!lowlight.registered(lang)) return;

      if (!Array.isArray(node.properties.className)) {
        node.properties.className = [];
      }
      if (!node.properties.className.includes("hljs")) {
        node.properties.className.unshift("hljs");
      }

      const text = toText(node, { whitespace: "pre" });
      try {
        const result = lowlight.highlight(lang, text);
        if (result.children.length > 0) {
          node.children = result.children as Array<ElementContent>;
        }
      } catch {
        // Silently fall back to plain text on any highlighter error.
      }
    });
  };
}
