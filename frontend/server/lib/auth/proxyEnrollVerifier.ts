import { AuthUnavailable } from "./secrets";

export interface ProxyEnrollVerifier {
  url: string;
  cookieName: string;
}

/** Optional OAuth2 Proxy session verification for enrollment, never general API identity. */
export function parseProxyEnrollVerifier(env: NodeJS.ProcessEnv = process.env): ProxyEnrollVerifier | null {
  const url = env.BAWTHUB_ENROLL_PROXY_VERIFY_URL?.trim();
  const cookieName = env.BAWTHUB_ENROLL_PROXY_COOKIE?.trim();
  if (!url && !cookieName) return null;
  const parsed = URL.parse(url ?? "");
  if (!parsed || parsed.protocol !== "https:" || parsed.username || parsed.password ||
      parsed.href !== `${parsed.origin}/oauth2/auth` || !cookieName || !/^[a-zA-Z0-9_-]+$/.test(cookieName)) {
    throw new Error("Configure BAWTHUB_ENROLL_PROXY_VERIFY_URL as an HTTPS /oauth2/auth endpoint and BAWTHUB_ENROLL_PROXY_COOKIE as its session cookie name");
  }
  return { url: parsed.href, cookieName };
}

function sessionCookies(header: string | undefined, name: string): string | null {
  const selected = new Map<string, string>();
  for (const pair of header?.split(";") ?? []) {
    const part = pair.trim();
    const sep = part.indexOf("=");
    if (sep < 1) continue;
    const key = part.slice(0, sep);
    if (key !== name && !(key.startsWith(`${name}_`) && /^\d+$/.test(key.slice(name.length + 1)))) continue;
    if (selected.has(key)) return null;
    selected.set(key, part);
  }
  return selected.size ? [...selected.values()].join("; ") : null;
}

/** Ask the configured verifier; neither request identity headers nor redirects can vouch for a user. */
export async function verifiedEnrollEmail(
  config: ProxyEnrollVerifier,
  cookieHeader: string | undefined,
  request: typeof fetch = fetch,
): Promise<string | null> {
  const cookie = sessionCookies(cookieHeader, config.cookieName);
  if (!cookie) return null;
  let res: Response;
  try {
    res = await request(config.url, {
      headers: { cookie, "cache-control": "no-store" },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new AuthUnavailable("Proxy session verification failed");
  }
  if (res.body) void res.body.cancel().catch(() => {});
  if (res.status >= 500) throw new AuthUnavailable("Proxy session verification failed");
  if (res.status !== 202) return null;
  const email = res.headers.get("x-auth-request-email")?.trim();
  return email && /^[^\s,@]+@[^\s,@]+$/.test(email) ? email : null;
}
