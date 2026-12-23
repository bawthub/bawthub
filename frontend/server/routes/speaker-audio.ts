/**
 * TASK-3818: announcement audio for home speakers. On an install only this
 * port is on the network, and a speaker can't sign in, so the signed link
 * llm-bawt gives it (`/v1/uploads/<id>?v=&exp=&sig=`) is forwarded here,
 * before the identity chain. llm-bawt checks the signature and refuses a wrong
 * or expired one in every auth mode; a request without all three is not ours.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { resolveLlmUrl } from "../lib/llmUrl";

const TOKEN = /^[A-Za-z0-9_-]{1,64}$/;
const REPLY_HEADERS = ["content-type", "content-length", "content-range", "accept-ranges", "etag"];

/** The backend path for a signed speaker link, rebuilt from its checked parts. */
export function signedAudioPath(id: string, params: URLSearchParams): string | null {
  const [v, exp, sig] = ["v", "exp", "sig"].map((name) => params.get(name) ?? "");
  if ([...params.keys()].length !== 3 || !TOKEN.test(id) || !TOKEN.test(v)
    || !/^\d{1,12}$/.test(exp) || !/^[0-9a-f]{64}$/.test(sig)) return null;
  return `/v1/uploads/${id}?v=${v}&exp=${exp}&sig=${sig}`;
}

export const speakerAudioRoutes = new Hono<AppEnv>();

speakerAudioRoutes.get("/v1/uploads/:id", async (c) => {
  const path = signedAudioPath(c.req.param("id"), new URL(c.req.url).searchParams);
  if (!path) return c.json({ error: "not found" }, 404);
  const range = c.req.header("range");
  try {
    const upstream = await fetch(`${await resolveLlmUrl()}${path}`, {
      headers: range ? { range } : {}, redirect: "manual", signal: c.req.raw.signal,
    });
    if (!upstream.ok) {
      await upstream.body?.cancel();
      return c.json({ error: "not available" }, upstream.status === 403 || upstream.status === 404 ? upstream.status : 502);
    }
    const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
    for (const name of REPLY_HEADERS) {
      const value = upstream.headers.get(name);
      if (value) headers.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (err) {
    console.error("GET /v1/uploads (speaker audio) error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "not available" }, 502);
  }
});
