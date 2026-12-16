/**
 * TASK-3314: a browser driven by a bot (the fleet's Playwright) acts as a real
 * user so it can see that user's app, but must not change that user's saved
 * preferences: his other devices load them, so a bot opening /chat/<probe> or
 * switching the avatar model changed what his phone and desktop showed.
 *
 * The automation browser is marked by a cookie seeded alongside its identity
 * (llm-bawt playwright-gpu.config.json). Marked requests read the user's
 * preferences normally; their preference writes are answered as if saved but
 * not persisted, so the change stays in that browser. This is a courtesy
 * marker, not a security boundary: a person's browser never carries it.
 */
import type { Context } from "hono";
import { getCookie } from "hono/cookie";

export const AUTOMATION_COOKIE = "bawthub-automation";

// A headless browser is never a person at a screen. Matching it too means the
// fleet browser stays recognised if its seeded cookie is ever lost, and the
// cookie still covers a headed bot browser.
const HEADLESS_AGENT = /HeadlessChrome|\bPlaywright\b/;

/** Why a request counts as bot-driven, or null for a person's browser. */
export function automationMarker(c: Context): "cookie" | "headless" | null {
  if (getCookie(c, AUTOMATION_COOKIE) === "1") return "cookie";
  if (HEADLESS_AGENT.test(c.req.header("user-agent") ?? "")) return "headless";
  return null;
}

/**
 * True when the request comes from a bot-driven browser. Call only on a
 * preference write: each match logs one line, so the suppression is visible.
 */
export function isAutomationSession(c: Context): boolean {
  const marker = automationMarker(c);
  if (marker) console.info(`[automation] preference write not saved (${marker}): ${c.req.method} ${c.req.path}`);
  return marker !== null;
}
