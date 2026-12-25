import type { SearchResult } from "./SearchProvider";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";

export const SOURCE_IDS = ["locations", "sessions", "tasks", "projects", "messages"];
export const SOURCES_PREF = ACCOUNT_PREF_KEYS.spotlightSources;
export const PREVIOUS_SOURCES_PREF = ACCOUNT_PREF_KEYS.spotlightSourcesPrevious;

/** Add Sessions once, retaining v2 choices and respecting explicit v3 opt-outs. */
export function resolveSources(saved: unknown, legacy: unknown, previous?: unknown): string[] {
  const raw = saved === undefined
    ? Array.isArray(previous) ? ["sessions", ...previous]
      : Array.isArray(legacy) ? ["locations", "sessions", ...legacy] : SOURCE_IDS
    : saved;
  const valid = Array.isArray(raw) ? SOURCE_IDS.filter((id) => raw.includes(id)) : [];
  return valid.length ? valid : SOURCE_IDS;
}

export function sortSearchResults(results: SearchResult[], sort: string): SearchResult[] {
  if (sort === "relevance") return results;
  const toMs = (value: SearchResult["timestamp"]) => {
    const parsed = typeof value === "number" ? value * 1000 : Date.parse(value ?? "");
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return [...results].sort((a, b) => sort === "title" ? a.title.localeCompare(b.title)
    : sort === "oldest" ? toMs(a.timestamp) - toMs(b.timestamp) : toMs(b.timestamp) - toMs(a.timestamp));
}

export function resultKey(provider: string, result: SearchResult): string {
  return `${provider}:${result.id}`;
}
