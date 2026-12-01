/**
 * One-use links into a gated house preview (TASK-2390).
 *
 *   GET /api/campus/houses/:id/preview
 *
 * A house whose preview sits behind llm-bawt's sign-in gate reports
 * `preview.gated` in the campus feed. Campus links such a house here instead
 * of straight to its origin: this route checks the operator, asks the house's
 * gate for a nonce over the Compose network (service token as bearer) and
 * redirects to `<preview origin>/__gate/enter?n=<nonce>`, where the gate sets
 * its cookie. The preview origin comes only from the campus feed, never from
 * the request, so this can't redirect anywhere else.
 * The service-token call itself lives in lib/auth/housePreviewGate.ts.
 */
import { Hono } from "hono";
import type { Context } from "hono";
import type { AppEnv } from "../lib/env";
import { resolveLlmUrl } from "../lib/llmUrl";
import { requestUser, requestUserIsAdmin } from "../lib/identity/requestUser";
import { mintPreviewNonce } from "../lib/auth/housePreviewGate";

export const housePreviewLinkRoutes = new Hono<AppEnv>();

const HOUSE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

/** A bare http(s) origin from the feed, or null. */
export function previewOrigin(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function fail(c: Context<AppEnv>, status: 401 | 403 | 404 | 409 | 502 | 503, text: string): Response {
  return c.text(text, status, NO_STORE);
}

housePreviewLinkRoutes.get("/api/campus/houses/:id/preview", async (c) => {
  if (!requestUser(c)) return fail(c, 401, "Sign in to open a house preview.");
  if (!requestUserIsAdmin(c)) return fail(c, 403, "Only an operator can open house previews.");
  const house = c.req.param("id");
  if (!HOUSE_ID_RE.test(house)) return fail(c, 404, "No such house.");

  let row: { preview_host?: unknown; preview?: unknown } | undefined;
  try {
    const res = await fetch(`${await resolveLlmUrl()}/v1/campus`, { cache: "no-store", signal: c.req.raw.signal });
    if (!res.ok) return fail(c, 502, "Campus is unavailable right now.");
    const snap = await res.json() as { houses?: Array<{ id?: unknown; preview_host?: unknown; preview?: unknown }> };
    row = snap.houses?.find((h) => h.id === house);
  } catch {
    return fail(c, 502, "Campus is unavailable right now.");
  }
  if (!row) return fail(c, 404, "No such house.");
  const origin = previewOrigin(row.preview_host);
  if (!origin) return fail(c, 404, "This house has no preview address.");
  const preview = row.preview as { gated?: unknown } | null | undefined;
  // An ungated preview needs no link: open its origin as before.
  if (!preview || typeof preview !== "object" || preview.gated !== true) {
    return c.redirect(origin + "/", 303);
  }

  const minted = await mintPreviewNonce(house);
  if (!minted.ok) {
    if (minted.reason === "no_token") return fail(c, 503, "This server has no service token to open previews with.");
    if (minted.reason === "refused") return fail(c, 502, "The house didn't issue a preview link.");
    if (minted.reason === "unreachable") return fail(c, 502, "The house didn't answer.");
    return fail(c, 502, "The house sent a bad link.");
  }
  return new Response(null, {
    status: 303,
    headers: { ...NO_STORE, Location: `${origin}/__gate/enter?n=${encodeURIComponent(minted.nonce)}` },
  });
});
