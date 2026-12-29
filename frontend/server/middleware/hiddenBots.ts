/**
 * Keeps private bots from a signed-in person who isn't an admin, on every
 * BawtHub route (TASK-4325): a request naming one gets the answer a made-up
 * name gets, and JSON replies leave them out. Routes passed on to llm-bawt are
 * skipped, because llm-bawt does this itself.
 */
import type { Context, Next } from "hono";
import type { AppEnv } from "../lib/env";
import { llmTarget } from "../lib/auth/routeRules";
import { BOT_NAME, forNonAdmin, readRoster, seesEveryBot } from "../lib/hiddenBots";
import { llmUnavailable } from "../lib/llmFetch";

/** The person's own saved words and files, and the voice backend's own routes. */
const NOT_OURS = /^\/api\/(?:v1|preferences|uploads\/serve)(?:\/|$)/;
/** Usage: what every bot cost, private ones by name, so the totals add up for whoever looks (TASK-4629). Never what was said. */
const USAGE = /^\/api\/tasks\/retros\//;
/** Filter values that name no bot. */
const NO_BOT = new Set(["", "all", "none", "unassigned"]);

const isJson = (type: string | null | undefined) => /^application\/json\b/i.test(type ?? "");

/** Every bot the request names, in its query or at the top of its JSON body. */
async function namedBots(c: Context): Promise<string[]> {
  const named: unknown[] = Object.entries(c.req.queries()).filter(([key]) => BOT_NAME.test(key)).flatMap(([, values]) => values);
  if (c.req.method !== "GET" && c.req.method !== "HEAD" && isJson(c.req.header("content-type"))) {
    // Hono keeps the text, so the route reads the same body again. A broken one is the route's to refuse.
    const body: unknown = await c.req.text().then((text) => JSON.parse(text)).catch(() => null);
    if (body && typeof body === "object") named.push(...Object.entries(body).filter(([key]) => BOT_NAME.test(key)).flatMap(([, value]) => value));
  }
  return named.filter((name): name is string => typeof name === "string")
    .flatMap((name) => name.split(",")).map((name) => name.trim()).filter((name) => !NO_BOT.has(name.toLowerCase()));
}

export function hiddenBots() {
  return async (c: Context<AppEnv>, next: Next): Promise<Response | void> => {
    const { path } = c.req;
    if (seesEveryBot(c) || NOT_OURS.test(path) || USAGE.test(path) || llmTarget(path) !== null) return next();
    const named = await namedBots(c);
    if (named.length) {
      try {
        const { sees } = await readRoster();
        const unknown = named.find((name) => !sees(name));
        if (unknown !== undefined) return c.json({ error: `Bot '${unknown}' not found` }, 404);
      } catch (error) {
        return llmUnavailable(c, error);
      }
    }
    await next();
    if (!c.res.ok || !c.res.body || !isJson(c.res.headers.get("content-type")) || c.res.headers.has("content-disposition")) return;
    const { status, headers } = c.res;
    const text = await c.res.text();
    let reply: Response;
    try {
      // The counts reply is a bare map of bots.
      const shown = await forNonAdmin(JSON.parse(text) as unknown, path === "/api/tasks/counts" ? "bots" : "");
      const kept = new Headers(headers);
      kept.delete("content-length");
      reply = shown === undefined ? c.json({ error: "Not found" }, 404) : new Response(JSON.stringify(shown), { status, headers: kept });
    } catch (error) {
      reply = llmUnavailable(c, error);
    }
    c.res = undefined;
    c.res = reply;
  };
}
