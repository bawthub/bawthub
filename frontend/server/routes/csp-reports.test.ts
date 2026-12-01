import assert from "node:assert/strict";
import test from "node:test";
import { Hono } from "hono";
import { createCspReportRoutes } from "./csp-reports";
import { CSP_REPORT_PATH } from "../lib/contentSecurity";

const report = (fields: Record<string, unknown> = {}) => ({
  method: "POST", headers: { "content-type": "application/csp-report" },
  body: JSON.stringify({ "csp-report": { "effective-directive": "script-src-elem", disposition: "report", ...fields } }),
});

test("browser report without identity headers reaches sink before user guard; payload stays private", async () => {
  const logs: string[] = [];
  const app = new Hono();
  app.route("/", createCspReportRoutes((line) => logs.push(line)));
  app.use("/api/*", async (c) => c.json({ error: "user_required" }, 401));
  const response = await app.request(CSP_REPORT_PATH, report({
    "blocked-uri": "https://private.invalid/?token=secret",
    "document-uri": "https://app.invalid/chat?private=1", "script-sample": "PRIVATE CONTENT",
  }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(logs.length, 1);
  assert.deepEqual(JSON.parse(logs[0].slice("[csp-report] ".length)), {
    surface: process.env.NODE_ENV === "production" ? "built" : "vite",
    directive: "script-src-elem", disposition: "report",
  });
  assert.equal((await app.request("/api/other")).status, 401);
});

test("malformed, oversized and rate-limited reports cannot grow logs or memory unbounded", async () => {
  const logs: string[] = [];
  let time = 0;
  const app = createCspReportRoutes((line) => logs.push(line), () => time);
  assert.equal((await app.request(CSP_REPORT_PATH, report({ "effective-directive": "<secret>\n" }))).status, 400);
  assert.equal((await app.request(CSP_REPORT_PATH, { method: "POST", body: "{}" })).status, 400);
  assert.equal((await app.request(CSP_REPORT_PATH, report({ padding: "x".repeat(17_000) }))).status, 413);
  for (let i = 3; i < 60; i++) assert.equal((await app.request(CSP_REPORT_PATH, report())).status, 204);
  for (let i = 0; i < 3; i++) assert.equal((await app.request(CSP_REPORT_PATH, report())).status, 429);
  assert.equal(logs.filter((line) => line.includes("rate-limited")).length, 1);
  time = 60_001;
  assert.equal((await app.request(CSP_REPORT_PATH, report())).status, 204);
});
