/**
 * TASK-2951: sign the BawtHub phone app in through the system browser.
 *
 * Google (and most identity providers) refuse to sign in inside an app's
 * WebView. Following RFC 8252, the app signs in in Chrome's Auth Tab and then
 * copies the resulting sign-in-proxy session into its WebView:
 *
 *   1. The app opens `GET /api/shell/handoff/start?challenge=<S256>` in an Auth
 *      Tab. That request sits behind the sign-in proxy, so it arrives signed in.
 *      The page asks the person to confirm; nothing is issued on a GET.
 *   2. Confirming (`POST /api/shell/handoff/start`, same-origin form) keeps the
 *      proxy's session cookie under a one-time code for a minute and redirects
 *      to `https://<this host>/api/shell/handoff/done?code=…`. Chrome hands that
 *      redirect only to the app the host's Digital Asset Links name (served at
 *      `/.well-known/assetlinks.json` from the published app build), so another
 *      app on the phone can't receive the code.
 *   3. The app posts the code and its PKCE verifier to
 *      `POST /api/shell/handoff/claim` from native code and stores the returned
 *      cookies in its WebView. The proxy must let that one path through
 *      unauthenticated; the code, verifier and one-minute lifetime protect it,
 *      and neither travels in a URL.
 *
 * Only proxy session cookies are copied, and only from a request the proxy
 * signed in (trusted identity headers with an email). Without that the start
 * step refuses, so on a LAN install without a proxy this does nothing.
 *
 *   BAWTHUB_SHELL_HANDOFF_COOKIES  comma-separated cookie names to copy;
 *     each also matches its `_0`, `_1`… split parts. Default: oauth2-proxy and
 *     Authelia sessions.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { identityHeadersTrusted } from "../lib/identity/headerTrust";

export const SHELL_HANDOFF_DONE_PATH = "/api/shell/handoff/done";
const CODE_TTL_MS = 60_000;
const MAX_PENDING = 32;
const COOKIE_MAX_AGE_S = 7 * 24 * 3600;
const DEFAULT_COOKIES = ["_oauth2_proxy", "authelia_session"];

interface Pending {
  cookies: Array<[string, string]>;
  challenge: string;
  expires: number;
}

export interface ShellHandoffOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

function cookieNames(env: NodeJS.ProcessEnv): string[] {
  const raw = env.BAWTHUB_SHELL_HANDOFF_COOKIES?.trim();
  return raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : DEFAULT_COOKIES;
}

function matches(name: string, bases: string[]): boolean {
  return bases.some((b) => name === b || new RegExp(`^${b.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}_\\d+$`).test(name));
}

/** Cookie header pairs, values left encoded exactly as the browser sent them. */
export function parseCookieHeader(header: string | undefined): Array<[string, string]> {
  if (!header) return [];
  const out: Array<[string, string]> = [];
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name) && /^[\x21\x23-\x2B\x2D-\x3A\x3C-\x5B\x5D-\x7E]*$/.test(value)) {
      out.push([name, value]);
    }
  }
  return out;
}

function s256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

const VERIFIER = /^[A-Za-z0-9_-]{43,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

function page(title: string, body: string): string {
  return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>`
    + `<body style="font-family:system-ui;background:#0b1020;color:#eee;padding:2rem 1.25rem;text-align:center;line-height:1.5">`
    + `<h2>${title}</h2>${body}</body>`;
}

export function createShellHandoffRoutes(opts: ShellHandoffOptions = {}) {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const pending = new Map<string, Pending>();
  const routes = new Hono();

  const sweep = () => {
    const t = now();
    for (const [code, p] of pending) if (p.expires <= t) pending.delete(code);
  };

  /** The proxy-signed-in person's email and session cookies, or why not. */
  const signedIn = (c: { req: { header: (n: string) => string | undefined } }) => {
    const email = c.req.header("x-forwarded-email") || c.req.header("x-auth-request-email");
    if (!identityHeadersTrusted(env) || !email) return { error: "This server has no sign-in proxy to hand over from." } as const;
    const bases = cookieNames(env);
    const cookies = parseCookieHeader(c.req.header("cookie")).filter(([n]) => matches(n, bases));
    if (cookies.length === 0) return { error: "No sign-in session was found to hand over." } as const;
    return { email, cookies } as const;
  };

  routes.get("/api/shell/handoff/start", (c) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    const challenge = c.req.query("challenge") ?? "";
    if (!CHALLENGE.test(challenge)) {
      return c.html(page("Can't sign in", "<p>This link only works from the BawtHub app.</p>"), 400);
    }
    const who = signedIn(c);
    if ("error" in who) return c.html(page("Can't sign in", `<p>${who.error}</p>`), 404);
    return c.html(page(
      "Sign in the BawtHub app?",
      `<p>The BawtHub app on this phone will be signed in as <b>${escapeHtml(who.email)}</b>.</p>`
        + `<p style="color:#aab">Only continue if you just opened sign-in from the app.</p>`
        + `<form method="post" action="/api/shell/handoff/start">`
        + `<input type="hidden" name="challenge" value="${challenge}">`
        + `<button style="font:inherit;font-weight:600;padding:.8rem 2rem;border:0;border-radius:.75rem;background:#4f7cff;color:#fff">Sign in the app</button>`
        + `</form>`,
    ));
  });

  // The confirm step. A same-origin form post: the app's origin guard refuses
  // cross-site posts, so another page can't press the button for the person.
  routes.post("/api/shell/handoff/start", async (c) => {
    c.header("Cache-Control", "no-store");
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const challenge = typeof form.challenge === "string" ? form.challenge : "";
    if (!CHALLENGE.test(challenge)) return c.html(page("Can't sign in", "<p>Start again from the app.</p>"), 400);
    if (c.req.header("sec-fetch-site") && c.req.header("sec-fetch-site") !== "same-origin") {
      return c.html(page("Can't sign in", "<p>Start again from the app.</p>"), 403);
    }
    const who = signedIn(c);
    if ("error" in who) return c.html(page("Can't sign in", `<p>${who.error}</p>`), 404);
    sweep();
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
    const code = randomBytes(32).toString("base64url");
    pending.set(code, { cookies: [...who.cookies], challenge, expires: now() + CODE_TTL_MS });
    return c.redirect(`${SHELL_HANDOFF_DONE_PATH}?code=${code}`, 303);
  });

  // Chrome's Auth Tab returns this redirect to the app without loading it. A
  // browser that does load it gets a page that says where to go.
  routes.get(SHELL_HANDOFF_DONE_PATH, (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    return c.html(page("Almost done", "<p>Go back to the BawtHub app to finish signing in.</p>"));
  });

  // Native code posts here; the reply's Set-Cookie goes into the WebView.
  routes.post("/api/shell/handoff/claim", async (c) => {
    c.header("Cache-Control", "no-store");
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const code = typeof form.code === "string" ? form.code : "";
    const verifier = typeof form.verifier === "string" ? form.verifier : "";
    sweep();
    const entry = pending.get(code);
    // One attempt per code, right or wrong.
    if (entry) pending.delete(code);
    const ok = entry && VERIFIER.test(verifier)
      && timingSafeEqual(Buffer.from(s256(verifier)), Buffer.from(entry.challenge));
    if (!ok || !entry) return c.json({ ok: false, error: "Sign-in expired. Try again." }, 400);
    for (const [name, value] of entry.cookies) {
      c.header("Set-Cookie", `${name}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}; Secure; HttpOnly; SameSite=Lax`, { append: true });
    }
    return c.json({ ok: true });
  });

  return routes;
}
