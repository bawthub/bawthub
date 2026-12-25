/**
 * The call that mints a one-use house preview link (TASK-2390).
 *
 * A gated house preview admits a browser only through `/__gate/enter?n=<nonce>`.
 * The nonce comes from the house's gate at `POST /__gate/mint`, which accepts
 * only that house's token as the bearer. The token is derived from the preview
 * token, which only this server holds; a house gets the SHA-256 of its own, so
 * its bot can neither make a link nor use one gate's token at another
 * (TASK-4024, PREVIEW_GATE_* in deploy/bootstrap.sh). This is the one place
 * that attaches it; the route in routes/house-preview-link.ts checks the
 * operator first and never sees the token. The bearer goes only to the
 * configured gate address on the Compose network, never to a URL taken from a
 * request. The body names the operator: the preview can't check a sign-in
 * itself, so the gate tells it who came through.
 *
 * `BAWTHUB_PREVIEW_TOKEN_FILE` holds the token.
 * `BAWTHUB_HOUSE_GATE_URL` (default `http://house-{id}:5173`) is where a
 * house's gate is reached from this server.
 */
import { createHash } from "node:crypto";
import { readServiceToken } from "./serviceToken";

const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;

export function gateUrl(house: string, env: NodeJS.ProcessEnv = process.env): string {
  const template = env.BAWTHUB_HOUSE_GATE_URL?.trim() || "http://house-{id}:5173";
  return template.replaceAll("{id}", house).replace(/\/+$/, "");
}

export function gateToken(token: string, house: string): string {
  return createHash("sha256").update(`${token}:${house}`).digest("hex");
}

export type PreviewNonce =
  | { ok: true; nonce: string }
  | { ok: false; reason: "no_token" | "refused" | "unreachable" | "bad_nonce" };

export interface PreviewGateDeps {
  token: () => string | null;
}

export function readPreviewToken(env: NodeJS.ProcessEnv = process.env): string | null {
  const file = env.BAWTHUB_PREVIEW_TOKEN_FILE?.trim();
  return file ? readServiceToken({ BAWTHUB_SERVICE_TOKEN_FILE: file } as NodeJS.ProcessEnv) : null;
}

const defaultDeps: PreviewGateDeps = { token: () => readPreviewToken() };

/** Ask house `house`'s gate for a one-use nonce for `user`, the operator the caller has already checked. */
export async function mintPreviewNonce(house: string, user: string, deps: PreviewGateDeps = defaultDeps): Promise<PreviewNonce> {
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
      method: "POST", headers: { Authorization: `Bearer ${gateToken(token, house)}`, "Content-Type": "application/json" },
      body: JSON.stringify({ user }), cache: "no-store",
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
