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
