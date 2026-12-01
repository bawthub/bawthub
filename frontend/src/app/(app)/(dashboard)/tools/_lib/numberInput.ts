/**
 * Read an <input type="number"> value. A cleared field is "no value"
 * (undefined), never 0 — Number("") is 0, which would silently save a zero
 * (rejected by the server, or turning "unlimited" into a limit) or satisfy a
 * required-argument check. Unparseable text is also no value.
 */
export function parseNumberInput(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}
