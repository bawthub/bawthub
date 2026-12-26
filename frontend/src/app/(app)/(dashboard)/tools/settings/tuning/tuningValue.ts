/** Value parsing for the Tuning page's add/edit form. */

/** Editor text for a value; an absent value starts empty. */
export function valueToEditorText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return JSON.stringify(value);
  return JSON.stringify(value, null, 2);
}
