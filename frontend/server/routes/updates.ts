/**
 * Settings › Updates (TASK-2532): which BawtHub release this install runs,
 * the newest one on its channel, and the skills packaged in its images.
 *
 * Reading is open to any user; changing the channel or checking now needs the
 * operator (requestUserIsAdmin). Updating only asks the host update runner
 * (TASK-2924) to run the installer; nothing here installs anything itself.
 */
import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { requestUserIsAdmin, verifiedUser } from "../lib/identity/requestUser";
import { createLlmServiceCall, defaultLlmServiceDeps } from "../lib/auth/llmServiceClient";
import { isUpdateChannel } from "../lib/updates/releaseFeed";
import {
  announceToClients, applyUpdateCheck, checkForUpdates, currentUpdateCheck, rescheduleUpdateCheck,
  writeAutoCheck, writeUpdateChannel, type UpdateCheck,
} from "../lib/updates/updateDiscovery";
import {
  checkName, readNameService, readUpdateRunner, requestRename, requestUpgrade, UpgradeRefused,
} from "../lib/updates/updateRunner";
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

export type AddressView = {
  /** The address people open this install at, e.g. https://hub.example.net:8443. */
  origin: string | null;
  /** The address is a managed BawtHub name this install can change. */
  managed: boolean;
  /** The part after the editable first label, e.g. ".example.net:8443". */
  suffix: string | null;
  /** The editable first label of a managed name. */
  label: string | null;
  canRename: boolean;
};

/** TASK-3040: this install's address, and whether the owner can rename it here. */
export function addressView(
  origin: string | undefined, nameService: string | null, canManage: boolean, runnerAvailable: boolean,
): AddressView {
  let url: URL | null = null;
  try { url = origin ? new URL(origin) : null; } catch { url = null; }
  if (!url) return { origin: null, managed: false, suffix: null, label: null, canRename: false };
  const dot = url.hostname.indexOf(".");
  const managed = !!nameService && url.protocol === "https:" && dot > 0;
  return {
    origin: url.origin,
    managed,
    suffix: managed ? `${url.hostname.slice(dot)}${url.port ? `:${url.port}` : ""}` : null,
    label: managed ? url.hostname.slice(0, dot) : null,
    canRename: managed && canManage && runnerAvailable,
  };
}

type Ctx = Parameters<typeof requestUserIsAdmin>[0];

/**
 * TASK-3040: renaming changes the address everyone uses, so it needs the
 * owner signed in. With sign-in off anyone on the network counts as the
 * owner, so there the rename stays with the installer on the computer.
 */
export function signedInOwner(c: Ctx): boolean {
  const user = verifiedUser(c);
  return user?.via === "bot" || (user?.via === "session" && user.role === "admin");
}

async function view(c: Ctx, check: UpdateCheck) {
  const canManage = requestUserIsAdmin(c);
  const upgrade = await readUpdateRunner().catch(() => ({ available: false, pending: false, last: null }));
  return {
    ...check,
    canManage,
    skills: await readSkillBundles(),
    upgrade,
    address: {
      ...addressView(process.env.AGENT_ORIGIN, await readNameService(), signedInOwner(c), upgrade.available),
      // The owner without sign-in learns where renaming happens instead.
      renameNeedsSignIn: canManage && !signedInOwner(c),
    },
  };
}

updatesRoutes.get("/api/system/updates", async (c) => {
  try {
    // Opening the page shows the stored result; it never asks GitHub.
    return c.json(await view(c, await currentUpdateCheck()));
  } catch (err) {
    console.error("GET /api/system/updates error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to load update status" }, 500);
  }
});

updatesRoutes.post("/api/system/updates/check", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json({ error: "Only the owner can check for updates" }, 403);
  try {
    return c.json(await view(c, await checkForUpdates()));
  } catch (err) {
    console.error("POST /api/system/updates/check error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to check for updates" }, 500);
  }
});

// TASK-2924: start the host update runner on the newer release this install's
// channel offers. The version comes from the server's own check, never the body.
updatesRoutes.post("/api/system/updates/upgrade", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json({ error: "Only the owner can update BawtHub" }, 403);
  try {
    const check = await checkForUpdates();
    if (check.status !== "update_available" || !check.latest) {
      return c.json({ error: "There is no newer release to install." }, 409);
    }
    const body = await c.req.json().catch(() => null) as { version?: unknown } | null;
    // The owner confirmed one version; refuse if the offer moved since.
    if (body?.version !== check.latest.version) {
      return c.json({ error: `The newest release is now ${check.latest.version}; review it before updating.` }, 409);
    }
    await requestUpgrade(check.latest.version);
    void announceToClients();
    return c.json(await view(c, check));
  } catch (err) {
    if (err instanceof UpgradeRefused) return c.json({ error: err.message }, err.status);
    console.error("POST /api/system/updates/upgrade error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to start the update" }, 500);
  }
});

// TASK-3040: is LABEL free as this install's new address? Owner only; the
// name service is asked server-side so the browser needs no other origin.
updatesRoutes.get("/api/system/address/name", async (c) => {
  if (!signedInOwner(c)) return c.json({ error: "Only the owner, signed in, can rename this install" }, 403);
  const api = await readNameService();
  if (!api) return c.json({ error: "This install's address isn't a managed BawtHub name." }, 409);
  return c.json(await checkName((c.req.query("label") ?? "").trim().toLowerCase(), api));
});

// TASK-3040: ask the host runner to rename this install; the old address
// keeps redirecting. Progress arrives as an update-runner status.
updatesRoutes.post("/api/system/address/rename", async (c) => {
  if (!signedInOwner(c)) return c.json({ error: "Only the owner, signed in, can rename this install" }, 403);
  const body = await c.req.json().catch(() => null) as { label?: unknown } | null;
  const label = typeof body?.label === "string" ? body.label.trim().toLowerCase() : "";
  const current = addressView(process.env.AGENT_ORIGIN, "managed", true, true).label;
  if (label && label === current) return c.json({ error: "That is already this install's name." }, 409);
  try {
    await requestRename(label);
    void announceToClients();
    return c.json(await view(c, await currentUpdateCheck()));
  } catch (err) {
    if (err instanceof UpgradeRefused) return c.json({ error: err.message }, err.status);
    console.error("POST /api/system/address/rename error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to start the rename" }, 500);
  }
});

updatesRoutes.put("/api/system/updates/channel", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json({ error: "Only the owner can change the update channel" }, 403);
  const body = await c.req.json().catch(() => null) as { channel?: unknown } | null;
  if (!isUpdateChannel(body?.channel)) return c.json({ error: "channel must be stable or preview" }, 400);
  try {
    await writeUpdateChannel(body.channel);
    // The stored check covers both channels, so switching doesn't ask GitHub.
    return c.json(await view(c, await applyUpdateCheck()));
  } catch (err) {
    console.error("PUT /api/system/updates/channel error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to save the update channel" }, 500);
  }
});

// TASK-3945: whether the server asks GitHub once a day by itself.
updatesRoutes.put("/api/system/updates/auto-check", async (c) => {
  if (!requestUserIsAdmin(c)) return c.json({ error: "Only the owner can change the automatic check" }, 403);
  const body = await c.req.json().catch(() => null) as { enabled?: unknown } | null;
  if (typeof body?.enabled !== "boolean") return c.json({ error: "enabled must be true or false" }, 400);
  try {
    await writeAutoCheck(body.enabled);
    // Turned on: check now if the last one is over a day old.
    if (body.enabled) rescheduleUpdateCheck();
    return c.json(await view(c, await applyUpdateCheck()));
  } catch (err) {
    console.error("PUT /api/system/updates/auto-check error:", err instanceof Error ? err.name : "unknown");
    return c.json({ error: "Failed to save the automatic check" }, 500);
  }
});
