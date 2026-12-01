/**
 * The service-token call that mints a one-use house preview link (TASK-2390).
 *
 * A gated house preview admits a browser only through `/__gate/enter?n=<nonce>`.
 * The nonce comes from the house's gate at `POST /__gate/mint`, which accepts
 * only BawtHub's service token as the bearer. This is the one place that
 * attaches it; the route in routes/house-preview-link.ts checks the operator
 * first and never sees the token. The bearer goes only to the configured gate
 * address on the Compose network, never to a URL taken from a request.
 *
 * `BAWTHUB_HOUSE_GATE_URL` (default `http://house-{id}:5173`) is where a
 * house's gate is reached from this server.
 */
import { readServiceToken } from "./serviceToken";

const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function gateUrl(house: string, env: NodeJS.ProcessEnv = process.env): string {
  const template = env.BAWTHUB_HOUSE_GATE_URL?.trim() || "http://house-{id}:5173";
  return template.replaceAll("{id}", house).replace(/\/+$/, "");
}

export type PreviewNonce =
  | { ok: true; nonce: string }
  | { ok: false; reason: "no_token" | "refused" | "unreachable" | "bad_nonce" };

export interface PreviewGateDeps {
  token: () => string | null;
}

const defaultDeps: PreviewGateDeps = { token: () => readServiceToken() };

/** Ask house `house`'s gate for a one-use nonce. The caller has already checked the operator. */
export async function mintPreviewNonce(house: string, deps: PreviewGateDeps = defaultDeps): Promise<PreviewNonce> {
  let token: string | null;
  try {
    token = deps.token();
  } catch {
    token = null;
  }
  if (!token) return { ok: false, reason: "no_token" };
  let nonce: unknown;
  try {
    const res = await fetch(`${gateUrl(house)}/__gate/mint`, {
      method: "POST", headers: { Authorization: `Bearer ${token}` }, cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ok: false, reason: "refused" };
    nonce = ((await res.json()) as { nonce?: unknown }).nonce;
  } catch {
    return { ok: false, reason: "unreachable" };
  }
  if (typeof nonce !== "string" || !NONCE_RE.test(nonce)) return { ok: false, reason: "bad_nonce" };
  return { ok: true, nonce };
}
