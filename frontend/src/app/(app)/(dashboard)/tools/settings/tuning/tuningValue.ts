/** Value parsing for the Tuning page's add/edit form. */

export type ParsedValue = { ok: true; value: unknown } | { ok: false; error: string };

function isJsonStructure(value: unknown): boolean {
  return value !== null && typeof value === "object";
}

/**
 * Parses editor text as JSON, falling back to a raw string for convenience
 * (`hello` → "hello"). The fallback is refused when the setting is an array or
 * object (`original`) or the text is plainly meant as one, so a typo such as a
 * trailing comma surfaces as an error instead of silently saving a string.
 */
export function tryParseValue(text: string, original?: unknown): ParsedValue {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: "Value is required." };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch (e) {
    if (isJsonStructure(original) || trimmed.startsWith("[") || trimmed.startsWith("{")) {
      return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
    }
    return { ok: true, value: trimmed };
  }
}

/** Editor text for a value; an absent value starts empty. */
export function valueToEditorText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return JSON.stringify(value);
  return JSON.stringify(value, null, 2);
}
