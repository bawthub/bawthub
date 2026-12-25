import { Hono } from "hono";
import { CSP_REPORT_PATH } from "../lib/contentSecurity";
import { ANONYMOUS_REPORTS, limitReports } from "../lib/reportSink";

/** Never log attacker-controlled URLs, original-policy, script samples, user
 * identifiers or arbitrary strings. Browsers send reports without picker headers,
 * so this bounded, write-only sink is mounted before the user identity chain. */
export function createCspReportRoutes(
  log: (message: string) => void = console.warn,
  now: () => number = Date.now,
): Hono {
  const routes = new Hono();
  const surface = process.env.NODE_ENV === "production" ? "built" : "vite";
  routes.use(CSP_REPORT_PATH, limitReports(ANONYMOUS_REPORTS,
    () => log(`[csp-report] ${surface} rate-limited; this window is not zero-violation evidence`), now));
  routes.post(CSP_REPORT_PATH, async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) return c.body(null, 400);
    const report = (body as Record<string, unknown>)["csp-report"];
    if (!report || typeof report !== "object" || Array.isArray(report)) return c.body(null, 400);
    const fields = report as Record<string, unknown>;
    const directive = fields["effective-directive"];
    if (typeof directive !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(directive)) return c.body(null, 400);
    const disposition = fields.disposition === "enforce" ? "enforce" : "report";
    log(`[csp-report] ${JSON.stringify({ surface, directive, disposition })}`);
    c.header("Cache-Control", "no-store");
    return c.body(null, 204);
  });
  return routes;
}
