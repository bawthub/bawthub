// TASK-2842: DATABASE_URL from its mounted file, before anything reads it.
import "./lib/loadSecretFiles";
// Must stay first after it: regenerates a stale dev Prisma client before it loads (TASK-1498).
import "./devPrismaPreflight";
// Replaces Node's bundled undici for every outgoing fetch (TASK-2429).
import "./installHttpDispatcher";
// Dev only: a crashed server asks `tsx watch` to start it again (TASK-2429).
import "./devCrashRestart";
// Before any module that captures `fetch` at load time (llm-bawt TASK-2380).
import "./installLlmApiKey";
import type { Server } from "node:http";
import { serve } from "@hono/node-server";
import { app, authRuntime, internalApp, isProd, originPolicy, sessionsOn, trustProxy, voiceUpgrade } from "./app";
import { applyDataChanges } from "./lib/dataChanges";
import { seedStarterAvatars, seedStarterGestures } from "./lib/avatarAssets";
import { prepareOwnerSetup, publishOwner } from "./lib/auth/bootstrap";
import { gracefulShutdown } from "./lib/gracefulShutdown";
import { isHousePreview } from "./lib/isHousePreview";
import { createOriginUpgradeHandler } from "./lib/originRequest";
import { createStreamUpgradeHandler } from "./lib/streamSocket";
import { prisma } from "./lib/prisma";
import { NewRepos } from "./lib/work/newRepos";
import { repoWork } from "./lib/work/service";
import { bootstrapDeps } from "./routes/auth";
import { createHelperLinkUpgrade, isHelperLink } from "./routes/helper-link";
import { startSystemHealthTimer } from "./lib/systemHealth";
import { awayAccess } from "./lib/awayAccess";
import { startTaskDispatchSweep } from "./lib/taskDispatchDelivery";
import { recordBootRelease } from "./lib/releaseBoot";
import { releaseInfo } from "./lib/releaseInfo";
import { announceToClients, startUpdateDiscovery } from "./lib/updates/updateDiscovery";
import { watchUpdateRunner } from "./lib/updates/updateRunner";

const port = parseInt(process.env.PORT || "3001", 10);
const internalPort = parseInt(process.env.INTERNAL_PORT || String(port + 1), 10);

try {
  const { copied } = seedStarterAvatars();
  if (copied.length) console.log(`[avatars] seeded starter avatar files: ${copied.join(", ")}`);
} catch (err) {
  console.error("[avatars] starter avatar seeding failed:", err);
}
void seedStarterGestures({
  count: () => prisma.avatarAnimation.count(),
  createMany: (args) => prisma.avatarAnimation.createMany(args),
})
  .then((added) => { if (added) console.log(`[avatars] added ${added} starter gestures`); })
  .catch((err) => console.error("[avatars] starter gesture seeding failed:", err));
applyDataChanges();

const publicServer = serve(
  {
    fetch: app.fetch,
    port,
  },
  (info) => {
    console.log(`[hono] Server running on http://localhost:${info.port}`);
    console.log(`[hono] Mode: ${isProd ? "production" : "development"}`);
  },
);
// TASK-2372: browsers always send Origin on a WebSocket; refuse foreign ones
// before the proxy token is attached.
// Voice has its own sockets; any other one reads an event stream (TASK-4022).
const streamUpgrade = createStreamUpgradeHandler(app);
const helperLink = createHelperLinkUpgrade();
publicServer.on("upgrade", createOriginUpgradeHandler(originPolicy, trustProxy, (request, socket, head) => {
  if (request.url?.startsWith("/api/v1/")) voiceUpgrade(request, socket, head);
  else if (isHelperLink(request.url)) helperLink(request, socket, head);
  else void streamUpgrade(request, socket, head);
}));
// TASK-2104: health checks run on this process's own timer; requests read the cached verdict.
startSystemHealthTimer();
// TASK-3976: settle handoffs whose send was uncertain, without anyone opening the card.
startTaskDispatchSweep();
// TASK-3722: read every repository now, so the Repos page has its answer before anyone opens it.
// A house preview reads them only while its page is open (F126).
if (!isHousePreview()) {
  repoWork().start();
  // TASK-4927: a project a bot downloads or starts is listed without anyone adding it.
  new NewRepos({ onAdded: () => void repoWork().refresh().catch((err) => console.error("[repos] refresh failed:", err)) }).start();
}

const internalServer = serve(
  { fetch: internalApp.fetch, port: internalPort },
  (info) => console.log(`[hono] Internal task API on http://0.0.0.0:${info.port}`),
);
process.once("SIGTERM", gracefulShutdown([publicServer, internalServer] as Server[], () => process.exit(0)));

if (sessionsOn) {
  const deps = bootstrapDeps(authRuntime, prisma);
  prepareOwnerSetup(deps).then(() => publishOwner(deps)).catch((err) => {
    console.error("[auth] owner setup check failed:", err);
  });
}

// TASK-2717: a prod boot on a new baked release records it on the Releases page,
// when this install has that turned on.
recordBootRelease(releaseInfo()).then((r) => {
  if (r) console.log(`[releases] recorded ${r.shipped.name}; next planned ${r.next?.name ?? "none"}`);
}).catch((err) => console.error("[releases] could not record this release:", err));

// TASK-2532: server-side release feed check at startup and every few hours.
// A house preview may not write what it finds; the main server does.
if (!isHousePreview()) startUpdateDiscovery();
// TASK-4777: a remote access setup that was going on carries on.
if (!isHousePreview()) void awayAccess.watch();
// TASK-2924: announce host update runner progress on the app stream.
watchUpdateRunner(announceToClients);
