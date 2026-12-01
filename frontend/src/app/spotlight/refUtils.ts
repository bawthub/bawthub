/**
 * Helpers for the paste-to-bot copy refs (the row copy icon).
 *
 * Each provider builds a one-line string: an inline gist (task title, message
 * text, project name) plus a tool call the bot can run for more detail. These
 * live here so the quoting/escaping stays identical across providers.
 */

/** Make a string safe to embed inside a double-quoted ref: collapse
 *  whitespace/newlines to single spaces and downgrade embedded double quotes
 *  to single quotes so they can't terminate the surrounding `"…"`. */
export function quoteSafe(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/\s+/g, " ").replace(/"/g, "'").trim();
}
