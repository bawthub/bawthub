/**
 * The SPA's one fetch helper for the `/api/system/*` operator routes: the
 * freeze (systemFreezeApi.ts, TASK-1233), the grant tags (botGrantsApi.ts,
 * TASK-1609) and system health (systemHealthApi.ts). They answer `{error,
 * code}` refusals (server/lib/systemRoutes.ts).
 */

/** A refused `/api/system/*` call: the route's `code` and message. */
export class SystemApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, code: string | null, message: string) {
    super(message);
    this.name = "SystemApiError";
    this.status = status;
    this.code = code;
  }
}

export async function systemApiCall(path: string, init?: RequestInit): Promise<unknown> {
  const headers = new Headers(init?.headers);
  headers.set("Content-Type", "application/json");
  const response = await fetch(path, { cache: "no-store", ...init, headers });
  const body = (await response.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  if (!response.ok) {
    const code = typeof body?.code === "string" ? body.code : null;
    const message = typeof body?.error === "string" ? body.error : `HTTP ${response.status}`;
    throw new SystemApiError(response.status, code, message);
  }
  return body;
}
