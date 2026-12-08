/**
 * Settings › Updates (TASK-2532): which BawtHub release this install runs,
 * the newest one on its channel, and the skills packaged in its images.
 *
 * Reading is open to any user; changing the channel or checking now needs the
 * operator (requestUserIsAdmin). Nothing here installs anything.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { requestUserIsAdmin } from "../lib/identity/requestUser";
import { createLlmServiceCall, defaultLlmServiceDeps } from "../lib/auth/llmServiceClient";
import { isUpdateChannel } from "../lib/updates/releaseFeed";
import {
  checkForUpdates, lastUpdateCheck, writeUpdateChannel, type UpdateCheck,
} from "../lib/updates/updateDiscovery";
import { parseSkillBundles, type SkillBundles } from "../lib/updates/skillBundles";

export const updatesRoutes = new Hono<AppEnv>();

// The service bearer stays in the auth layer's one llm-bawt transport.
const skillsCall = createLlmServiceCall(
  defaultLlmServiceDeps, "/skills",
  { unreachable: "unavailable", badResponse: "bad_response", upstream503: new Set() },
  (code) => new Error(code),
);

async function readSkillBundles(): Promise<SkillBundles | null> {
  try {
    const reply = await skillsCall("GET", "/bundles");
    return reply.status >= 200 && reply.status < 300 ? parseSkillBundles(reply.body) : null;
  } catch {
    return null;
  }
}

async function view(c: Parameters<typeof requestUserIsAdmin>[0], check: UpdateCheck) {
  return {
    ...check,
    canManage: requestUserIsAdmin(c),
    skills: await readSkillBundles(),
  };
}

updatesRoutes.get("/api/system/updates", async (c) => {
  try {
    // The first visit after a restart may arrive before the startup check ran.
    const check = lastUpdateCheck() ?? await checkForUpdates();
    return c.json(await view(c, check));
  } catch (err) {
    console.error("GET /api/system/updates error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to load update status" }, 500);
  }
});

updatesRoutes.post("/api/system/updates/check", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json({ error: "Only the owner can check for updates" }, 403);
  try {
    return c.json(await view(c, await checkForUpdates(undefined, { fresh: true })));
  } catch (err) {
    console.error("POST /api/system/updates/check error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to check for updates" }, 500);
  }
});

updatesRoutes.put("/api/system/updates/channel", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json({ error: "Only the owner can change the update channel" }, 403);
  const body = await c.req.json().catch(() => null) as { channel?: unknown } | null;
  if (!isUpdateChannel(body?.channel)) return c.json({ error: "channel must be stable or preview" }, 400);
  try {
    await writeUpdateChannel(body.channel);
    return c.json(await view(c, await checkForUpdates(undefined, { fresh: true })));
  } catch (err) {
    console.error("PUT /api/system/updates/channel error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to save the update channel" }, 500);
  }
});
