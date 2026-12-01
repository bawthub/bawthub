/** Helpers shared by the Docker/Unraid route modules (TASK-1169 split). */

// ═══════════════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════════════

export function normalizeState(state: string | null | undefined): string {
  const upper = (state || "").toUpperCase();
  if (upper === "RUNNING" || upper === "PAUSED" || upper === "EXITED")
    return upper;
  if (
    upper === "CREATED" ||
    upper === "DEAD" ||
    upper === "REMOVING"
  )
    return "EXITED";
  if (upper === "RESTARTING") return "RUNNING";
  return "EXITED";
}

export function normalizeContainerName(raw: string): string {
  return raw.replace(/^\/+/, "").trim() || raw;
}


// ── Icon fetcher helpers (dynamic import to avoid hard dep on sharp) ──

export async function loadIconFetcher(): Promise<{
  fetchAndStoreContainerIcon: (
    image: string | null | undefined,
  ) => Promise<string | null>;
  fetchAndStoreIconFromUrl: (
    url: string | null | undefined,
  ) => Promise<string | null>;
} | null> {
  try {
    const mod = await import("@/lib/iconFetcher");
    return {
      fetchAndStoreContainerIcon: mod.fetchAndStoreContainerIcon,
      fetchAndStoreIconFromUrl: mod.fetchAndStoreIconFromUrl,
    };
  } catch (err) {
    // Without this module, container icons are never localized. Say why
    // instead of failing silently (e.g. a runner image missing a dependency).
    console.warn("[docker-unraid] icon fetcher unavailable; icons will not be localized:", err);
    return null;
  }
}
