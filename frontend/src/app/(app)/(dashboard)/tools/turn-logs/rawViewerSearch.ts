/** Case-insensitive start offsets of every `query` match in `text`; capped so huge logs stay responsive. */
export function findMatches(text: string, query: string, limit = 5000): number[] {
  const needle = query.toLowerCase();
  if (!needle) return [];
  const haystack = text.toLowerCase();
  const found: number[] = [];
  for (let at = haystack.indexOf(needle); at !== -1 && found.length < limit; at = haystack.indexOf(needle, at + needle.length)) {
    found.push(at);
  }
  return found;
}

/** Path key for a JSON node, as JsonTree reports it in `keys`. */
export const pathKey = (keys: readonly (string | number)[]): string => keys.map(String).join("\u0000");

/**
 * Every container path that must be open to show a case-insensitive `query`
 * match in a key or primitive value (TASK-3608: search inside the tree).
 */
export function matchAncestorPaths(value: unknown, query: string, limit = 5000): Set<string> {
  const needle = query.toLowerCase();
  const open = new Set<string>();
  if (!needle) return open;
  let found = 0;
  const walk = (node: unknown, keys: (string | number)[]): void => {
    if (found >= limit) return;
    if (node !== null && typeof node === "object") {
      const entries: [string | number, unknown][] = Array.isArray(node) ? node.map((v, i) => [i, v]) : Object.entries(node);
      for (const [key, child] of entries) {
        const path = [...keys, key];
        const hit = String(key).toLowerCase().includes(needle)
          || (child === null || typeof child !== "object" ? String(child).toLowerCase().includes(needle) : false);
        if (hit) {
          found += 1;
          for (let i = 0; i <= keys.length; i += 1) open.add(pathKey(keys.slice(0, i)));
        }
        walk(child, path);
      }
    }
  };
  walk(value, []);
  return open;
}
