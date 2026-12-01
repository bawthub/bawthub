export type StatusValidationResult<T extends string> =
  | { ok: true; value: T | undefined }
  | { ok: false; error: string };

/** Only ASCII case changes are accepted, never Unicode folds or aliases. */
export function normalizeStatus<T extends string>(
  value: unknown,
  allowed: readonly T[],
  field = "status",
  hints: Readonly<Record<string, string>> = {},
): StatusValidationResult<T> {
  if (value === undefined) return { ok: true, value: undefined };
  const candidate = typeof value === "string" && /^[A-Za-z_]+$/.test(value)
    ? value.toUpperCase()
    : undefined;
  const canonical = allowed.find((status) => status === candidate);
  if (canonical !== undefined) return { ok: true, value: canonical };
  const hint = candidate === undefined ? undefined : hints[candidate];
  return {
    ok: false,
    error: `${field} must be one of: ${allowed.join(", ")}${hint ? `; ${hint}` : ""}`,
  };
}
