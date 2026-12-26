/** Client console log ring buffer. */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { requestUser } from "../lib/identity/requestUser";
import { keepCallLog, type CallLogLine } from "../lib/callLog";
import { ANONYMOUS_REPORTS, limitReports, logLine } from "../lib/reportSink";

export const clogRoutes = new Hono<AppEnv>();

type ServerLogLevel = "log" | "info" | "warn" | "error" | "debug";

interface ServerLogEntry {
  receivedAt: number; ts: number; level: ServerLogLevel;
  text: string; url?: string; ua?: string; ip?: string;
}

const RING_SIZE = 1000;
const clogBuffer: ServerLogEntry[] = [];
const ALLOWED_LEVELS: ServerLogLevel[] = ["log", "info", "warn", "error", "debug"];

function coerceLevel(value: unknown): ServerLogLevel {
  return typeof value === "string" && (ALLOWED_LEVELS as string[]).includes(value) ? (value as ServerLogLevel) : "log";
}

const clogLimited = (who: string) => () => console.warn(`[clog] ${who} browsers rate-limited; some client logs were dropped`);
const anonymousClog = limitReports(ANONYMOUS_REPORTS, clogLimited("signed-out"));
/** A viewport trace or a full console batch is about 200 KB, sent up to every 400 ms. */
const userClog = limitReports({ maxBytes: 1_048_576, perMinute: 300 }, clogLimited("signed-in"));

clogRoutes.post("/api/clog", (c, next) => (requestUser(c) ? userClog : anonymousClog)(c, next), async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ ok: false, error: "expected object" }, 400);
  const { entries, ua } = body as { entries?: unknown; ua?: unknown };
  if (!Array.isArray(entries)) return c.json({ ok: false, error: "entries must be an array" }, 400);

  const ip = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() || c.req.header("x-real-ip") || undefined;
  const receivedAt = Date.now();
  let accepted = 0;
  const lines: CallLogLine[] = [];

  for (const raw of entries) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    const text = typeof r.text === "string" ? r.text.slice(0, 8_000) : "";
    if (!text) continue;
    const ts = typeof r.ts === "number" && Number.isFinite(r.ts) ? r.ts : receivedAt;
    const level = coerceLevel(r.level);
    clogBuffer.push({ receivedAt, ts, level, text, url: typeof r.url === "string" ? r.url.slice(0, 512) : undefined, ua: typeof ua === "string" ? ua.slice(0, 256) : undefined, ip });
    if (clogBuffer.length > RING_SIZE) clogBuffer.splice(0, clogBuffer.length - RING_SIZE);
    accepted++;
    lines.push({ ts, text, ua: typeof ua === "string" ? ua.slice(0, 256) : undefined });
    const tag = `[clog ${level}]`;
    const where = typeof r.url === "string" ? r.url.slice(0, 512) : "?";
    // "%s": the first argument is a format string, and this text is the caller's.
    (console[level] || console.log)("%s", logLine(`${tag} ${where} — ${text}`));
  }
  const user = requestUser(c);
  if (user) await keepCallLog(user, lines);
  return c.json({ ok: true, accepted });
});

clogRoutes.get("/api/clog", async (c) => {
  const limit = Math.min(parseInt(c.req.query("limit") || "500", 10) || 500, RING_SIZE);
  const since = parseInt(c.req.query("since") || "0", 10);
  const filtered = since > 0 ? clogBuffer.filter((e) => e.receivedAt > since) : clogBuffer;
  const sliced = filtered.slice(-limit);
  return c.json({ ok: true, count: sliced.length, total: clogBuffer.length, entries: sliced });
});

clogRoutes.delete("/api/clog", (c) => {
  clogBuffer.length = 0;
  return c.json({ ok: true });
});
