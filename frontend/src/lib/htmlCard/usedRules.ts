/**
 * Picks the stylesheet rules a page can match (TASK-4818). A rule goes only
 * when a class it needs appears nowhere in the page's text, scripts included,
 * so what is left draws the page exactly as the whole stylesheet would.
 *
 * A class name a script glues together keeps every class with its first half:
 * `"bg-" + color` keeps all of `bg-…`.
 */

/** A rule, or a group (`@media`, `@layer`…) with the rules inside it. */
export type StyleRule =
  | { text: string; /** One list per selector: any class in it will do. Null always applies. */ needs: string[][] | null }
  | { open: string; layer: boolean; rules: StyleRule[] };

const GROUP_RE = /^@(?:media|supports|container|layer)\b/;
const CLASS_RE = /\.((?:\\[0-9a-f]{1,6}\s?|\\[^0-9a-f]|[\w-]|[\u0080-\uffff])+)/gi;

const unescapeClass = (name: string) =>
  name.replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, hex?: string, char?: string) => (hex ? String.fromCodePoint(parseInt(hex, 16)) : char ?? ""));

/** Split at the commas between selectors, not those inside `:is(a, b)`. */
function selectors(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") i++;
    else if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === "," && depth === 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.map((selector) => selector.trim());
}

/** Classes a rule can't match without, by selector; null when one of them needs none. */
export function neededClasses(selectorText: string): string[][] | null {
  const needs: string[][] = [];
  for (const selector of selectors(selectorText)) {
    const classes = Array.from(selector.matchAll(CLASS_RE), (match) => unescapeClass(match[1]));
    // `:not(.x)` can match a page without x.
    if (!classes.length || (!selector.startsWith(".") && selector.includes(":not("))) return null;
    // A selector that opens with a class needs that one; elsewhere it may be one of several choices.
    needs.push(selector.startsWith(".") ? classes.slice(0, 1) : classes);
  }
  return needs;
}

export function styleRule(rule: CSSRule, text = rule.cssText): StyleRule {
  const inner = (rule as CSSGroupingRule).cssRules;
  if (inner && GROUP_RE.test(text)) {
    return { open: text.slice(0, text.indexOf("{") + 1), layer: text.startsWith("@layer"), rules: Array.from(inner, (child) => styleRule(child)) };
  }
  const selectorText = (rule as CSSStyleRule).selectorText;
  return { text, needs: selectorText ? neededClasses(selectorText) : null };
}

/** Whether a page's text mentions a class. */
function classFinder(html: string): (name: string) => boolean {
  // A frame inside the page has its document escaped once more.
  let text = html;
  while (text.includes("&amp;")) text = text.replaceAll("&amp;", "&");
  text = text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&#x27;", "'");
  const words = new Set(text.split(/[\s"'`\\]+/));
  const starts = new Set<string>();
  // Also inside unquoted attributes and code: `class=flex>`, `bg-${color}`.
  for (const word of text.split(/[\s"'`\\<>=;,{}()$+]+/)) {
    words.add(word);
    if (/[a-z]/i.test(word) && /[-:/[]$/.test(word)) starts.add(word);
  }
  const known = new Map<string, boolean>();
  return (name) => {
    let found = known.get(name);
    if (found === undefined) {
      found = words.has(name) || (/[\s"'`\\]/.test(name) && text.includes(name));
      for (let i = 1; !found && i < name.length; i++) found = "-:/[".includes(name[i - 1]) && starts.has(name.slice(0, i));
      known.set(name, found);
    }
    return found;
  };
}

/** The CSS of the rules `html` can match, in their order. */
export function rulesFor(rules: StyleRule[], html: string): string {
  const has = classFinder(html);
  const write = (list: StyleRule[]): string => {
    const out: string[] = [];
    for (const rule of list) {
      if ("text" in rule) {
        if (!rule.needs || rule.needs.some((classes) => classes.some(has))) out.push(rule.text);
        continue;
      }
      const inner = write(rule.rules);
      // An empty layer still fixes the order of the layers after it.
      if (inner || rule.layer) out.push(`${rule.open}${inner}}`);
    }
    return out.join("\n");
  };
  return write(rules);
}
