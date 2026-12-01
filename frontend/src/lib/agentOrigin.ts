/**
 * Canonical origin for agent-facing URLs (API links, copy-to-clipboard, etc).
 * The server owns it (`GET /api/tasks/agent-origin`: dispatch override, then
 * AGENT_ORIGIN, then request origin) so copied links match dispatched ones
 * regardless of which external domain the browser happens to be on.
 */
let cached: string | null = null;
let inflight: Promise<string | null> | null = null;

export function primeAgentOrigin(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (cached) return Promise.resolve(cached);
  inflight ??= fetchImpl("/api/tasks/agent-origin", { cache: "no-store" })
    .then(async (res) => {
      if (!res.ok) return null;
      const { origin } = (await res.json()) as { origin?: unknown };
      if (typeof origin === "string" && origin) cached = origin.replace(/\/+$/, "");
      return cached;
    })
    .catch(() => null)
    .finally(() => { inflight = null; });
  return inflight;
}

/** Server-provided origin once known; the browser origin until then. */
export function getClientOrigin(): string {
  if (cached) return cached;
  if (typeof window === "undefined") return "";
  void primeAgentOrigin();
  return window.location.origin;
}

/** Test hook. */
export function resetAgentOriginForTest(): void {
  cached = null;
  inflight = null;
}

if (typeof window !== "undefined") void primeAgentOrigin();
