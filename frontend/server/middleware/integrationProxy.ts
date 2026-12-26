/** OAuth requires browser cookies and un-followed redirects, unlike JSON proxying. */
import type { Context } from "hono";
import { llmFetch, logLlmFailure } from "../lib/llmFetch";
import { contextRequestHost } from "../lib/originRequest";

/** llm-bawt may itself be waiting on the account's provider. */
const REPLY_TIMEOUT_MS = 60_000;

/** Mutations whose response sets a `__Secure-` browser-binding cookie. */
const BINDING_FLOW = /^\/v1\/integrations\/(?:[^/]+\/connect|mcp-servers\/[^/]+\/connect|nextcloud-talk\/login(?:\/poll)?)$/;

/** The configured edge proxy's scheme, otherwise our own listener's. */
function requestScheme(c: Context): string {
  const forwarded = c.get("trustedForwardedHeaders") === true
    ? c.req.header("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase() : undefined;
  return forwarded || new URL(c.req.url).protocol.replace(/:$/, "");
}

/**
 * CSRF guard for tenant-level configuration (TASK-1563). The Origin must be
 * exactly this site. HTTPS sites accept only HTTPS origins; a tenant served
 * over plain HTTP (the bootstrap default on a trusted network) accepts its own
 * http origin. Flows that bind the browser with a `__Secure-` cookie still
 * need HTTPS, because browsers drop that cookie over plain HTTP.
 */
function mutationOriginError(c: Context, targetPath: string): OriginErrorCode | null {
  const origin = c.req.header("origin");
  const publicHost = contextRequestHost(c);
  let parsed: URL;
  try {
    parsed = new URL(origin || "");
  } catch {
    return "same_origin_required"; // malformed origins fail closed
  }
  if (parsed.origin !== origin || parsed.host !== publicHost) return "same_origin_required";
  if (parsed.protocol === "https:") return null;
  if (parsed.protocol !== "http:" || requestScheme(c) !== "http") return "same_origin_required";
  return BINDING_FLOW.test(targetPath) ? "https_required" : null;
}

/**
 * Stable codes the integration clients map to copy. Integration routes report
 * `{detail: code}`; Nextcloud Talk setup reports `{detail: {code, message}}`,
 * so each refusal answers in its backend's own shape.
 */
export const ORIGIN_ERRORS = {
  same_origin_required: "Integration changes must come from this BawtHub page. Reload it and try again.",
  https_required: "Connecting an account needs HTTPS: browsers refuse its sign-in cookie over plain HTTP. Open BawtHub over HTTPS and try again.",
} as const;
type OriginErrorCode = keyof typeof ORIGIN_ERRORS;

function originRefusal(c: Context, targetPath: string, code: OriginErrorCode): Response {
  const detail = targetPath.startsWith("/v1/integrations/nextcloud-talk/")
    ? { code, message: ORIGIN_ERRORS[code] } : code;
  return c.json({ detail }, 403);
}

/**
 * `boundBody` is the body after proxy user binding (TASK-1337); when given it
 * is forwarded instead of re-reading the client's original body.
 */
export async function proxyIntegration(
  c: Context, targetUrl: URL, boundBody?: string, authorization?: string,
): Promise<Response> {
  const headers = new Headers();
  // The service bearer for credential writes (TASK-2370), granted by the caller after its person check.
  if (authorization) headers.set("authorization", authorization);
  const method = c.req.method;
  if (!["GET", "HEAD"].includes(method)) {
    // These are tenant-level configuration controls, like provider accounts.
    // Require same-origin browser mutations; never accept a foreign Origin.
    const originError = mutationOriginError(c, targetUrl.pathname);
    if (originError) return originRefusal(c, targetUrl.pathname, originError);
    headers.set("origin", c.req.header("origin")!);
    headers.set("content-type", "application/json");
  }
  // Each flow reads only its own binding cookie; remote MCP sign-ins scope theirs per server.
  const cookieName = targetUrl.pathname.startsWith("/v1/integrations/nextcloud-talk/")
    ? "__Secure-bawthub-nextcloud-login="
    : targetUrl.pathname.startsWith("/v1/integrations/mcp-servers/")
      ? "__Secure-bawthub-mcp-login=" : "__Secure-bawthub-integration=";
  const cookie = c.req.header("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(cookieName));
  if (cookie) headers.set("cookie", cookie);
  try {
    const response = await llmFetch(c, targetUrl.toString(), {
      method, headers: Object.fromEntries(headers), redirect: "manual", startTimeoutMs: REPLY_TIMEOUT_MS,
      signal: null, // A sign-in callback is a GET that changes things: finish it.
      ...(!["GET", "HEAD"].includes(method) ? { body: boundBody ?? await c.req.text() } : {}),
    });
    const out = new Headers({ "cache-control": "no-store", "referrer-policy": "no-referrer" });
    for (const name of ["content-type", "set-cookie", "content-disposition", "x-content-type-options"]) {
      const value = response.headers.get(name);
      if (value) out.set(name, value);
    }
    const location = response.headers.get("location");
    if (location) {
      // Backend callback returns only these local destinations, never an upstream URL.
      const destination = new URL(location, "https://local.invalid");
      if (destination.origin !== "https://local.invalid" || !["/settings/integrations", "/tools/settings/integrations", "/settings/mcp-servers", "/setup"].includes(destination.pathname)) {
        return c.json({ detail: "Invalid integration redirect" }, 502);
      }
      out.set("location", destination.pathname + destination.search);
    }
    return new Response(response.body, { status: response.status, headers: out });
  } catch (err) {
    logLlmFailure(c, err);
    return c.json({ detail: "Integration backend unavailable" }, 503);
  }
}
