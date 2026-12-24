// TASK-2842: DATABASE_URL from its mounted file, before anything reads it.
import "./loadSecretFiles";
// Must stay first after it: regenerates a stale dev Prisma client before it loads (TASK-1498).
import "./devPrismaPreflight";
// Replaces Node's bundled undici for every outgoing fetch (TASK-2429).
import "./installHttpDispatcher";
// Dev only: a crashed server asks `tsx watch` to start it again (TASK-2429).
import "./devCrashRestart";
// Before any module that captures `fetch` at load time (llm-bawt TASK-2380).
import "./installLlmApiKey";
import { Hono } from "hono";
import { parseOriginPolicy, shouldRefuse, type OriginRequest } from "./lib/originGuard";
import { createOriginUpgradeHandler, createProxyTrustReader } from "./lib/originRequest";
import { socketPeer } from "./lib/auth/clientIp";
import { createSettingsReader } from "./lib/auth/settings";
import { serve } from "@hono/node-server";
import { seedStarterAvatars, seedStarterGestures, serveAvatarAsset } from "./lib/avatarAssets";
import { privateIdleRoutes } from "./routes/avatar-private-idles";
import { avatarMotionRoutes } from "./routes/avatar-motion";
import { avatarClipVoteRoutes } from "./routes/avatar-clip-votes";
import { feedbackRoutes } from "./routes/feedback";
import { avatarPoseAnimationRoutes } from "./routes/avatar-pose-animations";
import { avatarClipOverrideRoutes } from "./routes/avatar-clip-overrides";
import { serveStatic } from "@hono/node-server/serve-static";
import path from "node:path";
import { requestLogger } from "./middleware/logger";
import { createAuthMiddleware } from "./middleware/auth";
import { identityHeaderTrust } from "./lib/identity/headerTrust";
import { processUserGuard } from "./lib/identity/userGuard";
import { prisma } from "./lib/prisma";
import { Prisma } from "@prisma/client";
import { prismaClientDriftMessage } from "./lib/prismaClientDrift";
import { driftGate, liveRoutes } from "./lib/driftGate";
import { createProcessAuthRuntime } from "./lib/auth/runtime";
import { manageSignInAt, sessionsEnforced } from "./lib/auth/deployment";
import { bootOwnerSetup, publishOwner } from "./lib/auth/bootstrap";
import { readInspectionAttestationKey } from "./lib/auth/inspectionAttestation";
import { createInspectionChatAdmission } from "./lib/auth/inspectionChatAdmission";
import { observeInspectionTasks } from "./lib/auth/inspectionObservation";
import { createInspectionRenderer } from "./lib/auth/inspectionRenderer";
import { createInspectionSessions } from "./lib/auth/inspectionSessions";
import { canonicalOriginRedirect } from "./lib/auth/canonicalRedirect";
import { getBotInfo, listBots } from "./lib/botInfo";
import { createServiceAuth } from "./middleware/serviceAuth";
import { bootstrapDeps, createAuthRoutes } from "./routes/auth";
import { createOidcRoutes } from "./routes/oidc";
import { createShellHandoffRoutes, sessionHandoff } from "./routes/shellHandoff";
import { createAssetLinksRoutes, createShellAppRoutes } from "./routes/shellApp";
import { createHomeNetworkRoutes } from "./routes/home-network";
import { healthRoutes } from "./routes/health";
import { chatRoutes } from "./routes/chat";
import { chatTimelineRoutes } from "./routes/chat-timeline";
import { playgroundRoutes } from "./routes/playground";
import { createOpenApiRoutes } from "./routes/openapi";
import { avatarLiveRoutes } from "./routes/avatar-live";
import { housePreviewLinkRoutes } from "./routes/house-preview-link";
import { sessionReadRoutes } from "./routes/session-search";
import { taskRoutes } from "./routes/tasks";
import { taskCountRoutes } from "./routes/task-counts";
import { releaseRoutes } from "./routes/releases";
import { internalTaskReviewRoutes, taskReviewRoutes } from "./routes/task-reviews";
import { createBrowserCheckRoutes } from "./routes/internal-browser-check";
import { createInspectionConsentRoutes } from "./routes/inspection-consent";
import { createInspectionObservationRoutes } from "./routes/inspection-observation";
import { createMcpIntrospectRoutes } from "./routes/internal-mcp-introspect";
import { profileSummaryRoutes } from "./routes/profile-summary";
import { taskContextRoutes } from "./routes/task-context";
import { taskRetroRoutes } from "./routes/task-retros";
import { initiativeInspectorRoutes } from "./routes/initiative-inspector";
import { taskPrimaryRoutes } from "./routes/task-primary";
import { taskLinkRoutes } from "./routes/task-link";
import {
  internalTaskConversationRoutes,
  taskConversationPublicDenialRoutes,
} from "./routes/task-conversations";
import { internalInitiativeRoutes } from "./routes/task-initiatives";
import { internalPushNotificationRoutes } from "./routes/internal-push-notifications";
import { grafanaAlertHookRoutes, internalNotificationHistoryRoutes } from "./routes/notification-history";
import { monitorHookRoutes } from "./routes/monitor-hooks";
import { speakerAudioRoutes } from "./routes/speaker-audio";
import { githubHookRoutes } from "./routes/github-hooks";
import { internalMediaReferenceRoutes } from "./routes/internal-media-references";
import { remainingRoutes } from "./routes/remaining";
import { homeLookAtRoutes, internalHomeLookAtRoutes } from "./routes/look-at";
import { internalAvatarBotPresetRoutes } from "./routes/avatar-bot-preset";
import { internalWebPushRoutes, webPushRoutes } from "./routes/web-push";
import { slashCommandRoutes } from "./routes/slash-commands";
import { navigationRoutes } from "./routes/navigation";
import { preferenceUserGuard } from "./middleware/preferenceUser";
import { updatesRoutes } from "./routes/updates";
import { nameServiceRoutes } from "./routes/name-service";
import { dockerUnraidRoutes } from "./routes/docker-unraid";
import { repoWork } from "./lib/work/service";
import { repoWorkspaceRoutes } from "./routes/repos-workspace";
import { repoTaskCommitRoutes } from "./routes/repos-task-commits";
import { repoRoutes } from "./routes/repos";
import { internalManagedWorkspaceRoutes } from "./routes/managed-workspaces";
import { proxyRoutes } from "./middleware/proxy";
import { systemHealthRoutes } from "./routes/system-health";
import { opsServiceRoutes } from "./routes/ops-services";
import { createSystemFreezeRoutes } from "./routes/system-freeze";
import { adminGates } from "./lib/auth/adminGates";
import { botGrantsRoutes } from "./routes/bot-grants";
import { createDeletedBotRoutes, llmProfileExists } from "./routes/deleted-bot";
import { appCspHeaders, cspMode } from "./lib/contentSecurity";
import { createCspReportRoutes } from "./routes/csp-reports";
import { createVoiceUpgradeHandler, forwardVoiceUpgrade, honoGateAdmission, liveCallRoutes, VOICE_USER_HEADER, voiceCaller, voiceProxyRoutes, voiceRoutePolicy } from "./routes/voice-proxy";
import type { AppEnv } from "./lib/env";
const app = new Hono<AppEnv>();
const documentCspHeaders = appCspHeaders(cspMode());
app.use("*", async (c, next) => {
  await next();
  // Do not replace a file's sandbox or attach the app policy to srcdoc/file
  // content. Vite applies the same policy to its own development documents.
  if (!c.req.path.startsWith("/api/") && c.res.headers.get("content-type")?.includes("text/html")) {
    for (const [name, value] of Object.entries(documentCspHeaders)) c.header(name, value);
  }
});

// Raw task-conversation provenance is never mounted on the public app. Register
// the deny router BEFORE CORS so even OPTIONS cannot be consumed as a 204
// preflight; every method receives the same explicit JSON 404.
app.route("/", taskConversationPublicDenialRoutes);

// ── Global middleware ────────────────────────────────────────────────

// Browser reports may come from opaque-origin srcdoc frames and carry neither
// Origin nor picker headers. This bounded, content-free write-only sink runs
// before origin/identity checks; it cannot read or mutate application data.
app.route("/", createCspReportRoutes());

// TASK-2372: the UI is same-origin with its API, so no CORS headers are sent
// (the former wildcard let any website read and drive the API). Browser
// requests whose Origin is not this host are refused; see originGuard.ts.
const originPolicy = parseOriginPolicy();
const originSettings = createSettingsReader(() => prisma);
const trustProxy = createProxyTrustReader(originSettings.get);
app.use("/api/*", async (c, next) => {
  const trusted = c.req.header("x-forwarded-host") || c.req.header("x-forwarded-proto")
    ? await trustProxy(socketPeer(c)) : false;
  c.set("trustedForwardedHeaders", trusted);
  const req: OriginRequest = {
    method: c.req.method,
    origin: c.req.header("origin"),
    forwardedHost: c.req.header("x-forwarded-host"),
    forwardedHeadersTrusted: trusted,
    host: c.req.header("host"),
    secFetchSite: c.req.header("sec-fetch-site"),
  };
  if (shouldRefuse(req, originPolicy)) return c.json({ error: "Cross-origin request refused", code: "origin_refused" }, 403);
  await next();
});
app.use("*", requestLogger);

// Fail at startup on a bad BAWTHUB_IDENTITY_HEADERS rather than per request.
identityHeaderTrust();

// A Prisma client generated from an older schema: stay up and answer every
// /api/* with a loud 503 (TASK-1697), rather than crash-looping behind a 502.
const prismaDrift = prismaClientDriftMessage(
  path.resolve(import.meta.dirname ?? __dirname, "../prisma/schema.prisma"),
  Prisma.dmmf,
);
// DB-free liveness for the container healthcheck; public, before any auth.
app.route("/", liveRoutes(prismaDrift));
// TASK-3076: live-call count for the dev autoload (loopback only).
app.route("/", liveCallRoutes());
app.use("/api/*", driftGate(prismaDrift));
// Grafana alert webhook (TASK-2066): its own bearer, so it is mounted before
// the user identity chain below.
app.route("/", grafanaAlertHookRoutes);
// Heartbeat pings (TASK-1712): per-check token, same placement.
app.route("/", monitorHookRoutes);
// Signed announcement audio for home speakers, which can't sign in (TASK-3818).
app.route("/", speakerAudioRoutes);
// Failed GitHub Actions jobs wake a coordinator (TASK-2927): HMAC-signed.
app.route("/", githubHookRoutes());

// Sign-in sessions (TASK-1467 slice 2). BAWTHUB_AUTH_SESSIONS=off (default)
// keeps today's behavior; a bad BAWTHUB_AUTH_* config fails here at startup.
const authRuntime = createProcessAuthRuntime(prisma);
// enroll (TASK-2426) runs the sign-in service for passkey enrollment but keeps
// request identity as with sessions off; only "on" makes sessions the identity.
const sessionsOn = sessionsEnforced(authRuntime.deployment);
// TASK-2663: sign-in accepts only its configured HTTPS origin, so a page
// opened at localhost would offer a sign-in that always fails. Send it there.
app.use("*", canonicalOriginRedirect(authRuntime.deployment.sessions ? authRuntime.deployment.baseURL : null));
const inspection = sessionsOn && process.env.BAWTHUB_INSPECTION_KEY_FILE?.trim() ? {
  sessions: createInspectionSessions(prisma, authRuntime.deployment),
  renderer: createInspectionRenderer(),
  isInstalledBot: async (botId: string) => Boolean(await getBotInfo(botId, { fresh: true, throwOnError: true })),
} : null;

// /api/auth/* and /api/setup/* establish identity, so they are mounted
// before the identity middleware (404 while sessions are off).
app.route("/", createOidcRoutes(authRuntime, () => prisma));
app.route("/", createHomeNetworkRoutes(authRuntime, () => prisma));
if (inspection) {
  app.route("/", createInspectionConsentRoutes({
    runtime: authRuntime, sessions: inspection.sessions, isInstalledBot: inspection.isInstalledBot,
    listInstalledBots: async () => (await listBots({ fresh: true, throwOnError: true }))
      .map(({ slug, name }) => ({ id: slug, name: name || slug }))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    isAvailable: async () => Boolean(readInspectionAttestationKey()) && inspection.renderer.isReady(),
  }));
}
app.route("/", createAuthRoutes(authRuntime, () => bootstrapDeps(authRuntime, prisma)));
// TASK-2951: the phone and desktop apps sign in through the system browser.
app.route("/", createShellHandoffRoutes(sessionHandoff(authRuntime)));
app.route("/", createAssetLinksRoutes());

// With sessions on, only a service token or validated session admits callers.
app.use("/api/*", createServiceAuth({ sessions: sessionsOn }));
app.use("/api/*", createAuthMiddleware({ sessions: sessionsOn }));
app.use("/api/*", processUserGuard(sessionsOn ? authRuntime : null, Boolean(authRuntime.deployment.sessions && authRuntime.deployment.enroll), authRuntime));

if (inspection) app.use("/api/chat", createInspectionChatAdmission(authRuntime, inspection.sessions));

// ── API routes ───────────────────────────────────────────────────────

// Baked tenants route /api/v1/* (including text-in/voice-out WebSockets) to
// their own voice backend. No browser-side build-time hostname is required.
app.route("/", voiceProxyRoutes);

// Health check (tests DB connection)
app.route("/api", healthRoutes);
// TASK-3418: the live /api route table as minimal OpenAPI for `bh api`.
app.route("/", createOpenApiRoutes(() => app.routes));
// Consolidated system health + configurable check set (TASK-1157)
app.route("/", systemHealthRoutes);
// First-party logical services from ops; never a direct Docker action route.
app.route("/", opsServiceRoutes);
// Operator freeze: status for everyone, freeze/thaw for a verified person (TASK-1233)
app.route("/", createSystemFreezeRoutes({ gates: adminGates, signInAt: manageSignInAt(authRuntime.deployment) }));
// Grant tags: list for everyone, grant/revoke for a verified person (TASK-1609)
app.route("/", botGrantsRoutes);
// TASK-3403: llm-bawt reports a purged bot; BawtHub removes its rows naming it.
app.route("/", createDeletedBotRoutes({ profileExists: llmProfileExists(), db: () => prisma }));

// Dedicated side-effect routes — MUST be registered before the generic
// proxy so specific paths match first. The proxy catch-all (/api/chat/*)
// would swallow these otherwise.
app.route("/", chatRoutes);
app.route("/", chatTimelineRoutes);
app.route("/", sessionReadRoutes);
// One-time-view artifacts (TASK-2190): Range + upstream safety headers kept.
app.route("/", playgroundRoutes);
// TASK-2951: the phone app's download, for Settings.
app.route("/", createShellAppRoutes());
// Optional live photoreal avatar: signaling + portraits only (TASK-2825).
app.route("/", avatarLiveRoutes);
// TASK-3583: privately installed idle motion, owner only.
app.route("/", privateIdleRoutes);
// TASK-3590: avatar motion selector: clip tuning and the decision log.
app.route("/", avatarMotionRoutes);
// TASK-3589: thumbs up/down on avatar animation clips.
app.route("/", avatarClipVoteRoutes);
app.route("/", feedbackRoutes);
// TASK-3511: animations posed by hand in the avatar viewer.
app.route("/", avatarPoseAnimationRoutes);
app.route("/", avatarClipOverrideRoutes);
// One-use links into sign-in-gated house previews (TASK-2390).
app.route("/", housePreviewLinkRoutes);

// Purpose-built, user-scoped task conversation/change read model. This stays
// separate from both the oversized task CRUD router and raw internal provenance.
app.route("/", taskContextRoutes);
app.route("/", taskRetroRoutes);
app.route("/", initiativeInspectorRoutes);
// Public, user-authorized set-primary mutation — sibling of taskContextRoutes,
// deliberately separate from the internal association routes on INTERNAL_PORT.
app.route("/", taskPrimaryRoutes);
// TASK-705: public, user-authorized attach/link/unlink verbs. Uses llm-bawt
// GET /v1/sessions/:id to verify ownership out-of-band before touching the
// task association store. Mount after taskPrimaryRoutes and before taskRoutes
// so the CRUD catch-all can't shadow these more-specific paths.
app.route("/", taskLinkRoutes);

app.route("/", profileSummaryRoutes);

// Task-owned append-only reviews before the generic task CRUD routes.
app.route("/", taskReviewRoutes);

// Jira-style releases (TASK-2694), before the task CRUD catch-all.
app.route("/", releaseRoutes);

// Agent task & project Prisma routes (TASK-327)
app.route("/", taskCountRoutes);
app.route("/", taskRoutes);

// Runtime-editable features under the frontend-owned /api/preferences prefix.
// Register specific sub-paths before remainingRoutes' exact /api/preferences route.
app.use("/api/preferences/*", preferenceUserGuard);
app.route("/", slashCommandRoutes);
app.route("/", navigationRoutes);
// TASK-3335: the homepage "Look at" list.
app.route("/", homeLookAtRoutes);

// TASK-2532: Settings › Updates (release feed status, channel, skill bundles).
app.route("/", updatesRoutes);
// TASK-3041: Settings › Name service (install names issued under the operator's domain).
app.route("/", nameServiceRoutes);

// Avatar, preferences, notifications, bot-colors, clog, uploads (TASK-328)
// TASK-2812: web push device subscriptions (/api/notifications/web-push/*).
app.route("/", webPushRoutes);
app.route("/", remainingRoutes);

// Docker & Unraid routes — container management, GraphQL proxy, overview
app.route("/", dockerUnraidRoutes);

// Workspace-wide Git status + provenance must precede /api/repos/:id routes.
app.route("/", repoWorkspaceRoutes);
// Before repoRoutes: /api/repos/task-commits/diff would otherwise match /api/repos/:id/diff.
app.route("/", repoTaskCommitRoutes);

// Git working-tree viewer (TASK-634) — read-only repo status/diff over /repos:ro
app.route("/", repoRoutes);

// Generic llm-bawt proxy — catches everything else under /api/chat/*,
// /api/llm/*, /api/media/* and forwards to the backend.
app.route("/", proxyRoutes);

// ── Static file serving (production) ─────────────────────────────────

const isProd = process.env.NODE_ENV === "production";

if (isProd) {
  const clientDir = path.resolve(
    import.meta.dirname ?? __dirname,
    "../dist/client",
  );

  // Cache policy: the SPA shell (index.html / any .html) must NEVER be cached
  // hard — browsers have to revalidate it on every load, or a deploy won't be
  // picked up until the browser's heuristic cache expires (mobile Safari is
  // especially sticky). Content-hashed build assets (/assets/*) get a 1-year
  // immutable cache since their filename changes whenever the content does.
  const setCacheHeaders = (filePath: string, c: import("hono").Context) => {
    if (filePath.endsWith("version.json")) {
      // The deploy-version beacon the client polls to self-reload — must never
      // be cached, or a stale client can't learn a new build shipped.
      c.header("Cache-Control", "no-store");
    } else if (filePath.endsWith(".html")) {
      c.header("Cache-Control", "no-cache, must-revalidate");
    } else if (filePath.includes("/assets/")) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
    } else {
      // Un-hashed public assets (fonts, icons, workers, models). Previously had
      // NO header → unpredictable browser heuristic caching. Give them a short
      // cache with revalidation so they refresh promptly after a deploy.
      c.header("Cache-Control", "public, max-age=3600, must-revalidate");
    }
  };

  // TASK-3094: avatar files come from the install's assets folder, never the
  // built client, and a missing one is a 404 rather than the SPA shell.
  app.get("*", async (c, next) => serveAvatarAsset(c) ?? next());

  // Serve Vite build output (JS, CSS, assets)
  app.use(
    "/*",
    serveStatic({
      root: clientDir,
      rewriteRequestPath: (p) => p,
      onFound: setCacheHeaders,
    }),
  );

  // SPA fallback: any non-/api GET → index.html
  app.get(
    "*",
    serveStatic({ root: clientDir, path: "/index.html", onFound: setCacheHeaders }),
  );
}

// ── Start servers ────────────────────────────────────────────────────

import { changedFileEvidenceRoutes } from "./routes/changed-file-evidence";
import { startSystemHealthTimer } from "./lib/systemHealth";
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
// TASK-2206: a raw WebSocket upgrade bypasses Hono, so with sessions on it is
// run through the same /api/* identity chain first. Sessions off: unchanged.
const voiceUpgradeGate = new Hono<AppEnv>();
voiceUpgradeGate.use("*", createServiceAuth({ sessions: true }));
voiceUpgradeGate.use("*", createAuthMiddleware({ sessions: true }));
voiceUpgradeGate.use("*", processUserGuard(authRuntime));
// TASK-2264: the same role policy as HTTP; an upgrade cannot be rewritten, so
// a route that would need its query pinned is refused unless unchanged.
voiceUpgradeGate.all("*", (c) => {
  const url = new URL(c.req.url);
  const path = new URL(url.pathname.replace(/^\/api/, ""), "http://voice").pathname;
  const caller = voiceCaller(c);
  const allowed = voiceRoutePolicy(c.req.method, path, url.searchParams, caller);
  if (!allowed || allowed.toString() !== url.searchParams.toString()) {
    return c.json({ error: "Admin role required", code: "admin_required" }, 403);
  }
  // TASK-2373: realtime names its user inside the socket; pin it here.
  if (!caller.admin && caller.user) c.header(VOICE_USER_HEADER, caller.user);
  return c.body(null, 204);
});
const voiceUpgrade = sessionsOn ? createVoiceUpgradeHandler(honoGateAdmission(voiceUpgradeGate)) : forwardVoiceUpgrade;
// TASK-2372: browsers always send Origin on a WebSocket; refuse foreign ones
// before the proxy token is attached.
publicServer.on("upgrade", createOriginUpgradeHandler(originPolicy, trustProxy, voiceUpgrade));
// TASK-2104: health checks run on this process's own timer; requests read the cached verdict.
startSystemHealthTimer();
// TASK-3722: read every repository now, so the Repos page has its answer before anyone opens it.
repoWork().start();

// Exact provenance mutation/resolution is a service-to-service contract, not a
// browser API. It lives on a separate internal port that is never published
// beyond the docker network — the network boundary IS the auth layer here,
// consistent with every other internal API in this stack (TASK-793 removed
// the TASK-701 per-endpoint bearer; if auth ever lands it will be global).
// With sign-in sessions on, the internal port also requires the service
// token (TASK-1467 §7): the network boundary is no longer the only check.
const internalApp = new Hono();
if (sessionsOn) internalApp.use("*", createServiceAuth({ sessions: true, requireToken: true }));
// Opt-in, internal only. The observation route still requires both the
// verified service principal and the dedicated MAC on every request.
if (inspection) {
  internalApp.route("/", createInspectionObservationRoutes({
    deployment: authRuntime.deployment,
    isInstalledBot: inspection.isInstalledBot,
    observe: (caller, viewport) => observeInspectionTasks({ db: prisma, ...inspection }, caller, viewport),
  }));
}
internalApp.route("/", changedFileEvidenceRoutes);
internalApp.route("/", internalManagedWorkspaceRoutes);
internalApp.route("/", internalTaskConversationRoutes);
internalApp.route("/", internalInitiativeRoutes);
internalApp.route("/", internalPushNotificationRoutes);
internalApp.route("/", internalWebPushRoutes);
internalApp.route("/", internalNotificationHistoryRoutes);
internalApp.route("/", internalHomeLookAtRoutes);
internalApp.route("/", internalAvatarBotPresetRoutes);
// TASK-2224: referenced media asset ids for llm-bawt's media GC.
internalApp.route("/", internalMediaReferenceRoutes);
// TASK-1615 slice 2: signed reviews and rechecks; each route checks the bearer.
internalApp.route("/", internalTaskReviewRoutes);
// TASK-1659: short-lived browser-check sessions for bot UI checks (404 with sessions off).
internalApp.route("/", createBrowserCheckRoutes(authRuntime, () => prisma));
// TASK-2426: MCP server validates OAuth bearers here (404 without MCP resources).
internalApp.route("/", createMcpIntrospectRoutes(authRuntime, () => prisma));
serve(
  { fetch: internalApp.fetch, port: internalPort },
  (info) => console.log(`[hono] Internal task API on http://0.0.0.0:${info.port}`),
);

if (sessionsOn) {
  const deps = bootstrapDeps(authRuntime, prisma);
  bootOwnerSetup(deps).then(() => publishOwner(deps)).catch((err) => {
    console.error("[auth] owner setup check failed:", err);
  });
}

// TASK-2717: a prod boot on a new baked release records it on the Releases page.
recordBootRelease(releaseInfo()).then((r) => {
  if (r) console.log(`[releases] recorded ${r.shipped.name}; next planned ${r.next?.name ?? "none"}`);
}).catch((err) => console.error("[releases] could not record this release:", err));

// TASK-2532: server-side release feed check at startup and every few hours.
startUpdateDiscovery();
// TASK-2924: announce host update runner progress on the app stream.
watchUpdateRunner(announceToClients);

export { internalApp };
export default app;
