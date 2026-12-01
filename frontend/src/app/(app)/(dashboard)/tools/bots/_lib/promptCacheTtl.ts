/**
 * Per-bot prompt cache TTL (TASK-1636). The runtime setting `prompt_cache_ttl`
 * (scope bot, falling back to global) is sent to Claude Code as
 * CLAUDE_CODE_PROMPT_CACHE_TTL on the native Anthropic path. The backend's
 * RuntimeSettingsResolver picks the first PRESENT row (bot, else global), then
 * normalizes it against llm-bawt's agent_bridge.prompt_cache.PROMPT_CACHE_TTLS:
 * any other value (including JSON null or "") resolves to unset, which leaves
 * the CLI default. A present row of any value therefore shadows global, so the
 * form tracks row presence separately from the value: Save never deletes a
 * row unless the user explicitly picks Inherit.
 */
export const PROMPT_CACHE_TTL_KEY = "prompt_cache_ttl";
export const PROMPT_CACHE_TTLS = ["5m", "1h"] as const;
export type PromptCacheTtl = (typeof PROMPT_CACHE_TTLS)[number];

/** A present runtime_settings row (any JSON value), or null when there is no row. */
export type StoredSettingRow = { value: unknown } | null;

export function normalizePromptCacheTtl(value: unknown): PromptCacheTtl | null {
  if (typeof value !== "string") return null;
  const v = value.trim().toLowerCase();
  return (PROMPT_CACHE_TTLS as readonly string[]).includes(v) ? (v as PromptCacheTtl) : null;
}

/** Row presence from a settings list: a row whose value is null is still present. */
export function storedRow(settings: Array<{ key: string; value: unknown }> | undefined, key: string): StoredSettingRow {
  const row = settings?.find((s) => s.key === key);
  return row ? { value: row.value } : null;
}

export interface EffectivePromptCacheTtl {
  value: PromptCacheTtl | null;
  source: "bot" | "global" | "default";
  /** JSON of the present row that won but isn't in the allowlist. */
  invalid?: string;
}

/** Mirrors the backend: first present row wins (bot, then global), then normalize. */
export function resolvePromptCacheTtl(bot: StoredSettingRow, global: StoredSettingRow): EffectivePromptCacheTtl {
  const [row, source] = bot ? [bot, "bot" as const] : global ? [global, "global" as const] : [null, null];
  if (!row || !source) return { value: null, source: "default" };
  const value = normalizePromptCacheTtl(row.value);
  return value ? { value, source } : { value: null, source, invalid: JSON.stringify(row.value) ?? "undefined" };
}

export function describeEffectivePromptCacheTtl(e: EffectivePromptCacheTtl): string {
  const where = e.source === "bot" ? "this bot's override" : "global default";
  if (e.invalid !== undefined) return `Claude Code default (${where} ${e.invalid} is not 5m or 1h)`;
  if (e.source === "default") return "Claude Code default (no global value set)";
  return `${e.value} (${where})`;
}

// Select sentinels: never collide with a stored string (a stored "" is a value).
export const TTL_INHERIT = "__inherit__";
export const TTL_STORED = "__stored__";

export function ttlSelectValue(row: StoredSettingRow): string {
  if (!row) return TTL_INHERIT;
  return normalizePromptCacheTtl(row.value) ?? TTL_STORED;
}

/** Map a Select choice back to the form row. TTL_STORED keeps the current row. */
export function ttlFromSelect(choice: string, current: StoredSettingRow): StoredSettingRow {
  if (choice === TTL_INHERIT) return null;
  if (choice === TTL_STORED) return current;
  return { value: choice };
}
