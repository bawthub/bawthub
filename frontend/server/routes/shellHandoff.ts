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
 * The iPhone app (`?challenge=<S256>.ios`) signs in in the system's sign-in
 * sheet instead. Returning an https address to the app needs Associated Domains,
 * which a free Apple account can't have, so there the done page opens
 * `bawthub-app://handoff?code=…`, which the sheet gives only to the app that
 * opened it. On Android any app could open that sheet, so Android keeps the
 * Digital Asset Links check, except where Chrome can't do it: it looks for the
 * links file on port 443 only (TASK-4491). An install configured with another
 * port gives the Android app (`?challenge=<S256>.android`) the same link.
 *
 * Only proxy session cookies are copied, and only from a request the proxy
 * signed in (trusted identity headers with an email). With BawtHub's own
 * sign-in (TASK-3966) a phone app works like the desktop app below: sign in
 * first if needed, and claiming creates a new session. With neither, the start
 * step refuses.
 *
 * TASK-3949: the desktop app does the same through the default browser, at
 * `/api/shell/handoff/desktop?app=<S256 challenge>.<port>`. Confirming sends
 * the code to `http://127.0.0.1:<port>/`, where the app listens (RFC 8252
 * 7.3), so a link sent by someone else can't deliver the code to them. It also
 * works with BawtHub's own sign-in: a browser that isn't signed in is sent to
 * DESKTOP_SIGN_IN_PAGE first, and claiming creates a new session for the app.
 * (One parameter, because a sign-in proxy may drop what follows an `&`.)
 *
 *   BAWTHUB_SHELL_HANDOFF_COOKIES  comma-separated cookie names to copy;
 *     each also matches its `_0`, `_1`… split parts. Default: oauth2-proxy and
 *     Authelia sessions.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { serialize as serializeCookie } from "hono/utils/cookie";
import { desktopHandoffPerson, type HandoffPerson } from "../lib/auth/desktopSession";
import type { AuthRuntime } from "../lib/auth/runtime";
import { provenProxyIdentity } from "../lib/identity/headerTrust";
import { publicOrigin } from "../lib/originGuard";

export const SHELL_HANDOFF_DONE_PATH = "/api/shell/handoff/done";
const DESKTOP_PATH = "/api/shell/handoff/desktop";
/** The web app's page that returns here once SignInGate has signed someone in. */
export const DESKTOP_SIGN_IN_PAGE = "/desktop-sign-in";
const CODE_TTL_MS = 60_000;
const MAX_PENDING = 32;
const COOKIE_MAX_AGE_S = 7 * 24 * 3600;
const DEFAULT_COOKIES = ["_oauth2_proxy", "authelia_session"];

interface Pending {
  /** The proxy's session cookies, copied. */
  cookies: Array<[string, string]>;
  /** With BawtHub's own sign-in: creates the app's own session. */
  mint?: HandoffPerson["mint"];
  challenge: string;
  expires: number;
}

export interface ShellHandoffOptions {
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  /** Who BawtHub's own sign-in says this is; absent where it isn't the identity. */
  person?: (c: Context) => Promise<HandoffPerson | null>;
}

/** `person` for this process: only where BawtHub sessions are the identity. */
export function sessionHandoff(runtime: AuthRuntime): Pick<ShellHandoffOptions, "person"> {
  const d = runtime.deployment;
  return d.sessions && !d.enroll ? { person: (c) => desktopHandoffPerson(c, runtime) } : {};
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
const CODE = /^[A-Za-z0-9_-]{43}$/;

/** Whether this install's configured address is https on a port other than 443. */
function onOtherPort(env: NodeJS.ProcessEnv): boolean {
  const origin = publicOrigin(env);
  if (!origin) return false;
  const { protocol, port } = new URL(origin);
  return protocol === "https:" && port !== "";
}

/** `<challenge>` from the Android app (`.android` on an install with a port), `<challenge>.ios` from the iPhone app. */
function phoneApp(raw: unknown, otherPort: boolean): { challenge: string; link?: string } | null {
  const m = typeof raw === "string" ? /^([A-Za-z0-9_-]{43})(?:\.(ios|android))?$/.exec(raw) : null;
  if (!m || (m[2] === "android" && !otherPort)) return null;
  return { challenge: m[1], link: m[2] };
}

/** An Apple device (an iPad's Safari says Macintosh). */
function onApple(userAgent: string | undefined): boolean {
  return /iPhone|iPad|iPod|Macintosh/.test(userAgent ?? "") && !/Android/.test(userAgent ?? "");
}

/** `<challenge>.<port>` from the desktop app. */
function desktopApp(raw: unknown): { challenge: string; port: number } | null {
  const m = typeof raw === "string" ? /^([A-Za-z0-9_-]{43})\.(\d{4,5})$/.exec(raw) : null;
  const port = Number(m?.[2]);
  return m && port >= 1024 && port <= 65535 ? { challenge: m[1], port } : null;
}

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
  const otherPort = onOtherPort(env);
  const now = opts.now ?? Date.now;
  const pending = new Map<string, Pending>();
  const routes = new Hono();

  const sweep = () => {
    const t = now();
    for (const [code, p] of pending) if (p.expires <= t) pending.delete(code);
  };

  /** The proxy-signed-in person and their session cookies, or why not. */
  const signedIn = (c: Context) => {
    const label = provenProxyIdentity(c, env);
    if (!label) return { error: "This server has no sign-in proxy to hand over from." } as const;
    const bases = cookieNames(env);
    const cookies = parseCookieHeader(c.req.header("cookie")).filter(([n]) => matches(n, bases));
    if (cookies.length === 0) return { error: "No sign-in session was found to hand over." } as const;
    return { label, cookies } as const;
  };

  const issue = (entry: Omit<Pending, "expires">): string => {
    sweep();
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value as string);
    const code = randomBytes(32).toString("base64url");
    pending.set(code, { ...entry, expires: now() + CODE_TTL_MS });
    return code;
  };

  /** Who the app would be signed in as; "sign-in" when nobody is yet. */
  const handoffPerson = async (c: Context) => {
    const proxy = signedIn(c);
    const cookies = "error" in proxy ? [] : [...proxy.cookies];
    if (!opts.person) return "error" in proxy ? { error: proxy.error } : { label: proxy.label, cookies };
    const person = await opts.person(c).catch(() => "down" as const);
    if (person === "down") return { error: "Sign-in isn't available right now. Try again in a moment." };
    return person ? { label: person.label, cookies, mint: person.mint } : "sign-in" as const;
  };

  routes.get("/api/shell/handoff/start", async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    const raw = c.req.query("challenge") ?? "";
    if (!phoneApp(raw, otherPort)) {
      return c.html(page("Can't sign in", "<p>This link only works from the BawtHub app.</p>"), 400);
    }
    const who = await handoffPerson(c);
    if (who === "sign-in") return c.redirect(`${DESKTOP_SIGN_IN_PAGE}?app=${raw}`, 303);
    if ("error" in who) return c.html(page("Can't sign in", `<p>${who.error}</p>`), 404);
    return c.html(page(
      "Sign in the BawtHub app?",
      `<p>The BawtHub app on this phone will be signed in as <b>${escapeHtml(who.label)}</b>.</p>`
        + `<p style="color:#aab">Only continue if you just opened sign-in from the app.</p>`
        + `<form method="post" action="/api/shell/handoff/start">`
        + `<input type="hidden" name="challenge" value="${raw}">`
        + `<button style="font:inherit;font-weight:600;padding:.8rem 2rem;border:0;border-radius:.75rem;background:#4f7cff;color:#fff">Sign in the app</button>`
        + `</form>`,
    ));
  });

  // The confirm step. A same-origin form post: the app's origin guard refuses
  // cross-site posts, so another page can't press the button for the person.
  routes.post("/api/shell/handoff/start", async (c) => {
    c.header("Cache-Control", "no-store");
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const app = phoneApp(form.challenge, otherPort);
    if (!app) return c.html(page("Can't sign in", "<p>Start again from the app.</p>"), 400);
    if (c.req.header("sec-fetch-site") && c.req.header("sec-fetch-site") !== "same-origin") {
      return c.html(page("Can't sign in", "<p>Start again from the app.</p>"), 403);
    }
    const who = await handoffPerson(c);
    if (who === "sign-in") return c.html(page("Can't sign in", "<p>Start again from the app.</p>"), 403);
    if ("error" in who) return c.html(page("Can't sign in", `<p>${who.error}</p>`), 404);
    const { mint } = who;
    const code = issue({ cookies: who.cookies, mint: mint && (() => mint("phone")), challenge: app.challenge });
    return c.redirect(`${SHELL_HANDOFF_DONE_PATH}?code=${code}${app.link ? `&app=${app.link}` : ""}`, 303);
  });

  routes.get(DESKTOP_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    const raw = c.req.query("app") ?? "";
    if (!desktopApp(raw)) return c.html(page("Can't sign in", "<p>This link only works from the BawtHub desktop app.</p>"), 400);
    const who = await handoffPerson(c);
    if (who === "sign-in") return c.redirect(`${DESKTOP_SIGN_IN_PAGE}?app=${raw}`, 303);
    if ("error" in who) return c.html(page("Can't sign in", `<p>${who.error}</p>`), 404);
    return c.html(page(
      "Sign in the BawtHub desktop app?",
      `<p>The BawtHub avatar on this computer will be signed in as <b>${escapeHtml(who.label)}</b>.</p>`
        + `<p style="color:#aab">Only continue if you just chose this in the app.</p>`
        + `<form method="post" action="${DESKTOP_PATH}">`
        + `<input type="hidden" name="app" value="${raw}">`
        + `<button style="font:inherit;font-weight:600;padding:.8rem 2rem;border:0;border-radius:.75rem;background:#4f7cff;color:#fff">Sign in the app</button>`
        + `</form>`,
    ));
  });

  routes.post(DESKTOP_PATH, async (c) => {
    c.header("Cache-Control", "no-store");
    const again = (status: 400 | 403) => c.html(page("Can't sign in", "<p>Start again from the app.</p>"), status);
    const form = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const app = desktopApp(form.app);
    if (!app) return again(400);
    if (c.req.header("sec-fetch-site") && c.req.header("sec-fetch-site") !== "same-origin") return again(403);
    const who = await handoffPerson(c);
    if (who === "sign-in") return again(403);
    if ("error" in who) return c.html(page("Can't sign in", `<p>${who.error}</p>`), 404);
    const code = issue({ cookies: who.cookies, mint: who.mint, challenge: app.challenge });
    return c.redirect(`http://127.0.0.1:${app.port}/?code=${code}`, 303);
  });

  // Chrome's Auth Tab returns this redirect to the app without loading it. A
  // browser that does load it gets a page that says where to go.
  routes.get(SHELL_HANDOFF_DONE_PATH, (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const code = c.req.query("code") ?? "";
    const app = c.req.query("app");
    const link = app === "ios" ? onApple(c.req.header("user-agent")) : app === "android" && otherPort;
    if (CODE.test(code) && link) {
      // A page that opens the app, not a redirect: `form-action 'self'` also
      // covers where a submitted form is redirected to.
      const back = `bawthub-app://handoff?code=${code}`;
      return c.html(`<!doctype html><meta http-equiv="refresh" content="0;url=${back}">`
        + page("Almost done", `<p><a href="${back}" style="color:#9db4ff">Go back to the BawtHub app</a> to finish signing in.</p>`)
          .replace("<!doctype html>", ""));
    }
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
    if (entry.mint) {
      const minted = await entry.mint().catch(() => null);
      if (!minted) return c.json({ ok: false, error: "Couldn't sign in. Try again." }, 503);
      for (const k of minted) {
        c.header("Set-Cookie", serializeCookie(k.name, k.value, {
          path: k.path, httpOnly: k.httpOnly, secure: k.secure, sameSite: k.sameSite, expires: new Date(k.expires * 1000),
        }), { append: true });
      }
    }
    for (const [name, value] of entry.cookies) {
      c.header("Set-Cookie", `${name}=${value}; Path=/; Max-Age=${COOKIE_MAX_AGE_S}; Secure; HttpOnly; SameSite=Lax`, { append: true });
    }
    return c.json({ ok: true });
  });

  return routes;
}
