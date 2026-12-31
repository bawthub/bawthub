/**
 * Settings › Phone app › Away from home (TASK-4777).
 *
 * GET    /api/system/away                       → what is set up, and what this person may do
 * PUT    /api/system/away/setup {botId, step}   → the same: start a setup, or move it on
 * DELETE /api/system/away/setup                 → the same: stop following it
 * POST   /api/system/away/check {path}          → the same: this phone reached BawtHub with Wi-Fi off
 * GET    /api/system/away/sign-in               → Tailscale's sign-in page for this computer
 *
 * The sign-in link adds this computer to the network of whoever opens it. It is
 * read when an admin presses the button and goes nowhere else: not in an
 * answer, an event, a log or a bot's chat.
 */
import { Hono, type Context } from "hono";
import { AWAY_API, AWAY_PAGE, AWAY_STEPS, type AwayShared } from "@/lib/awayAccess";
import type { AppEnv } from "../lib/env";
import { awayAccess, type AwayAccess } from "../lib/awayAccess";
import { isRecord, noStore, readJsonBody, refuse } from "../lib/systemRoutes";
import { mayUse } from "../middleware/routeGuard";

export function createAwayRoutes(access: AwayAccess = awayAccess) {
  const routes = new Hono<AppEnv>();
  const answer = async (c: Context<AppEnv>, run: () => Promise<AwayShared>) => {
    try {
      const view = await run();
      noStore(c);
      return c.json({
        ...view, canManage: mayUse(c, "PUT", `${AWAY_API}/setup`), canSignIn: mayUse(c, "GET", `${AWAY_API}/sign-in`),
      });
    } catch (err) {
      console.error(`[away] ${c.req.method} failed:`, err instanceof Error ? err.name : "unknown");
      return refuse(c, 503, "away_unavailable", "Couldn’t check this just now. Try again in a moment.");
    }
  };

  routes.get(AWAY_API, (c) => answer(c, access.open));

  routes.put(`${AWAY_API}/setup`, async (c) => {
    const body = await readJsonBody(c);
    const step = isRecord(body) ? AWAY_STEPS.find((name) => name === body.step) : undefined;
    const botId = isRecord(body) ? body.botId : undefined;
    if (!step || !(botId === null || (typeof botId === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(botId)))) {
      return refuse(c, 400, "invalid_request", "Send {botId, step}");
    }
    return answer(c, () => access.saveSetup({ botId, step }));
  });

  routes.delete(`${AWAY_API}/setup`, (c) => answer(c, access.cancelSetup));

  routes.post(`${AWAY_API}/check`, async (c) => {
    const body = await readJsonBody(c);
    const path = isRecord(body) ? (["bot", "manual", "vpn"] as const).find((name) => name === body.path) : undefined;
    if (!path) return refuse(c, 400, "invalid_request", "Send {path}");
    return answer(c, () => access.passed(path));
  });

  routes.get(`${AWAY_API}/sign-in`, async (c) => {
    const link = await access.signInUrl();
    noStore(c);
    c.header("Referrer-Policy", "no-referrer");
    // Signed in meanwhile, or the link ran out: the page shows which.
    return c.redirect(link ?? AWAY_PAGE, 302);
  });

  return routes;
}

export const awayRoutes = createAwayRoutes();
