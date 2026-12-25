/**
 * TASK-3335: the homepage "Look at" list.
 *
 * - GET  /api/preferences/look-at: the request user's active items (page load, resync).
 * - POST /api/preferences/look-at/:id/dismiss {dismissed}: mark looked at, or Undo.
 * - GET  /internal/look-at?user=: active items plus recently dismissed,
 *   plus the automatic review items (TASK-3630), for the coordinator MCP tool (internal port, service-authenticated).
 * - PUT  /internal/look-at?user= {items, by}: replace the active list.
 *   llm-bawt checks the caller holds the coordinate capability; this enforces
 *   the cap.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { boundUser } from "../lib/identity/requestUser";
import { isAutomationSession } from "../lib/automationSession";
import { LookAtError, activeItems, readActiveLookAt, readLookAt, readReviewItems, refreshReviewLookAt, replaceLookAt, setLookAtDismissed } from "../lib/lookAtStore";
import { onAfterTaskWrite } from "../lib/taskWrites/handler";
import { BOT_SLUG_RE } from "../../src/lib/botSlug";

// TASK-3630: a card entering or leaving REVIEW re-sends the lists it changes.
onAfterTaskWrite(() => { void refreshReviewLookAt().catch((err) => console.error("[look-at] review refresh failed:", err instanceof Error ? err.name : "unknown")); });

const USER_ID = /^[A-Za-z0-9_.@:-]{1,128}$/;

function failure(err: unknown) {
  if (err instanceof LookAtError) return { body: { error: err.message }, status: err.status };
  console.error("[look-at] write failed:", err instanceof Error ? err.name : "unknown");
  return { body: { error: "Failed to save the Look at list" }, status: 500 as const };
}

export const homeLookAtRoutes = new Hono<AppEnv>();

homeLookAtRoutes.get("/api/preferences/look-at", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const at = Date.now();
  return c.json({ at, items: await readActiveLookAt(user) });
});

homeLookAtRoutes.post("/api/preferences/look-at/:id/dismiss", async (c) => {
  const user = boundUser(c);
  if (user instanceof Response) return user;
  const body = await c.req.json().catch(() => null) as { dismissed?: unknown } | null;
  if (typeof body?.dismissed !== "boolean") return c.json({ error: "Expected { dismissed: boolean }" }, 400);
  try {
    const items = await setLookAtDismissed(user, c.req.param("id"), body.dismissed, isAutomationSession(c));
    return c.json({ at: Date.now(), items: activeItems(items) });
  } catch (err) {
    const { body: error, status } = failure(err);
    return c.json(error, status);
  }
});

export const internalHomeLookAtRoutes = new Hono<AppEnv>();

internalHomeLookAtRoutes.get("/internal/look-at", async (c) => {
  const user = c.req.query("user")?.trim();
  if (!user || !USER_ID.test(user)) return c.json({ error: "user is required" }, 400);
  const [items, review] = await Promise.all([readLookAt(user), readReviewItems()]);
  // review: REVIEW cards waiting on a Playground item, shown automatically outside the cap.
  return c.json({ items: activeItems(items), dismissed: items.filter((item) => item.dismissedAt), review });
});

internalHomeLookAtRoutes.put("/internal/look-at", async (c) => {
  const user = c.req.query("user")?.trim();
  if (!user || !USER_ID.test(user)) return c.json({ error: "user is required" }, 400);
  const body = await c.req.json().catch(() => null) as { items?: unknown; by?: unknown } | null;
  if (typeof body?.by !== "string" || !BOT_SLUG_RE.test(body.by)) return c.json({ error: "by (bot id) is required" }, 400);
  try {
    const items = await replaceLookAt(user, body.items, body.by);
    return c.json({ items: activeItems(items), dismissed: items.filter((item) => item.dismissedAt) });
  } catch (err) {
    const { body: error, status } = failure(err);
    return c.json(error, status);
  }
});
