/**
 * Who may use each route: one rule per route, for every route this server
 * answers, including the llm-bawt and voice routes it proxies. The rules are
 * enforced in one place (middleware/routeGuard.ts), so a route handler never
 * checks who is asking; it only checks whose record it is acting on.
 *
 * Adding a route means adding a line here. routeRules.test.ts reads the live
 * route table and fails on a route without one, and the guard refuses it.
 *
 * Proxied routes default to: reading needs a user, changing anything needs an
 * admin. Only the exceptions are listed. llm-bawt and the voice backend add
 * routes without touching this repo, so theirs can't be required one by one.
 */

import type { UserVia } from "../identity/requestUser";

export interface RouteRule {
  /**
   * public  nobody needs to be signed in
   * user    any user, including the account bots check the UI with
   * person  a user who is a real person: never that account or a job, nor a bot unless `via` names it
   * admin   a person who is an admin (with sign-in off, everyone is)
   */
  who: "public" | "user" | "person" | "admin";
  /** The user must be established one of these ways (e.g. never just picked). */
  via?: readonly UserVia[];
  /** They signed in themselves, with a password or passkey: never through a link or the home network. */
  ownSignIn?: true;
  /** A bot or job that proved the service token may also use it, or only it may. */
  service?: true | "only";
  /** Open without a user while one is being chosen, or while no user exists yet. */
  open?: "picker" | "first-run";
  /** Without admin: only on the user's own record (see middleware/routeGuard.ts). */
  own?: "profile" | "attribute";
  /**
   * llm-bawt refuses this route without BawtHub's service token. The proxy adds
   * it for a person's own request, never for a bot or a job.
   */
  bearer?: true;
}

type Entry = { method: string; segments: Segment[]; rule: RouteRule };
type Best = { rule: RouteRule; rank: number[] };
type Segment = { text?: string; pattern?: RegExp; rest?: true };

/** `GET /a/:id/*`: a `:name` matches one segment, `:name{regex}` one that fits, a final `*` the rest. */
function parseSegment(text: string): Segment {
  if (text === "*") return { rest: true };
  const param = /^:[A-Za-z0-9_]+(?:\{(.+)\})?$/.exec(text);
  if (!param) return { text };
  return { pattern: new RegExp(`^(?:${param[1] ?? ".+"})$`) };
}

/** The most specific matching line wins, then the one naming its method, whatever order they are written in. */
export class RuleTable {
  readonly lines = new Map<string, RouteRule>();
  private readonly entries: Entry[] = [];

  add(rule: RouteRule, ...routes: string[]): this {
    for (const line of routes) {
      if (this.lines.has(line)) throw new Error(`Route rule declared twice: ${line}`);
      this.lines.set(line, rule);
      const [method, path] = line.split(" ");
      this.entries.push({ method, segments: path.split("/").slice(1).map(parseSegment), rule });
    }
    return this;
  }

  match(method: string, path: string): RouteRule | null {
    const parts = path.split("/").slice(1);
    let best: Best | null = null;
    for (const entry of this.entries) {
      if (entry.method !== "ALL" && entry.method !== method) continue;
      const rank = rankOf(entry.segments, parts);
      if (!rank) continue;
      const order: number = best ? compare(rank, best.rank) : 1;
      if (order > 0 || (order === 0 && entry.method !== "ALL")) best = { rule: entry.rule, rank };
    }
    return best?.rule ?? null;
  }
}

function rankOf(segments: readonly Segment[], parts: readonly string[]): number[] | null {
  const rank: number[] = [];
  for (const [i, segment] of segments.entries()) {
    if (segment.rest) return [...rank, 0];
    const part = parts[i];
    if (part === undefined) return null;
    if (segment.text !== undefined) {
      if (segment.text !== part) return null;
      rank.push(2);
    } else {
      if (!segment.pattern!.test(part)) return null;
      rank.push(1);
    }
  }
  return parts.length === segments.length ? rank : null;
}

function compare(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff) return diff;
  }
  return 0;
}

const PUBLIC: RouteRule = { who: "public" };
const USER: RouteRule = { who: "user" };
const USER_OR_SERVICE: RouteRule = { who: "user", service: true };
const PERSON: RouteRule = { who: "person" };
const PERSON_OR_SERVICE: RouteRule = { who: "person", service: true };
const ADMIN: RouteRule = { who: "admin" };
const ADMIN_OR_SERVICE: RouteRule = { who: "admin", service: true };
/** What they do is recorded under their name, so a picked user isn't enough. */
const PROVEN_ADMIN: RouteRule = { who: "admin", via: ["session", "proxy"] };
/** TASK-5096: what it hands over opens every backup, so nothing less than the admin's own sign-in. */
const SIGNED_IN_ADMIN: RouteRule = { who: "admin", via: ["session"], ownSignIn: true };
/** Any proven person, and a bot llm-bawt let in for its turn's user (TASK-3840). */
const PROVEN_PERSON_OR_BOT: RouteRule = { who: "person", via: ["session", "proxy", "bot"] };
/** TASK-4766: a person deleting their own account. Never a bot, a job or a personal token. */
const THEMSELVES: RouteRule = { who: "person", via: ["session", "proxy", "picker"] };
/** TASK-3040: with sign-in off, renaming stays with the installer on the computer. */
const RENAME: RouteRule = { who: "admin", via: ["session", "bot"] };
/** Avatar models and photos, served beside the page rather than under /api. */
export const AVATAR_FILE_RULE: RouteRule = USER_OR_SERVICE;
const SERVICE_ONLY: RouteRule = { who: "admin", service: "only" };

/**
 * Routes that run before BawtHub knows who is asking, because they establish
 * it or carry their own proof. The guard never sees them.
 */
export const BEFORE_SIGN_IN: Readonly<Record<string, string>> = {
  "ALL /internal": "always 404 on the public port",
  "ALL /internal/*": "always 404 on the public port",
  "ALL /api/tasks/tasks/:taskRef/associations": "always 404 on the public port",
  "ALL /api/tasks/tasks/:taskRef/associations/*": "always 404 on the public port",
  "ALL /api/tasks/associations/*": "always 404 on the public port",
  "POST /api/clog/csp-reports": "write-only report sink, bounded",
  "GET /api/health/live": "container liveness, no data",
  "GET /api/health/live-calls": "answers loopback only",
  "POST /api/hooks/grafana/alerts": "its own bearer",
  "POST /api/hooks/monitors/:id/ping": "a token per check",
  "POST /api/hooks/github": "GitHub's signature",
  "GET /v1/uploads/:id": "a signed link for home speakers",
  "GET /api/auth/oidc/providers": "checks the session's admin role itself",
  "PUT /api/auth/oidc/providers": "checks the session's admin role itself",
  "GET /api/auth/oidc/settings": "checks the session's admin role itself",
  "GET /api/auth/home-network/settings": "checks the session's admin role itself",
  "PUT /api/auth/home-network/settings": "checks the session's admin role itself",
  "GET /api/auth/home-network/users": "the home sign-in screen's own list, home network only",
  "POST /api/auth/sign-in/home-network": "signs a person in",
  "GET /api/auth/sign-in-security": "the session's own account",
  "GET /api/auth/connected-apps": "the session's own apps",
  "DELETE /api/auth/connected-apps/:clientId": "the session's own apps",
  "GET /api/auth/personal-tokens": "the session's own tokens",
  "POST /api/auth/personal-tokens": "the session's own tokens",
  "DELETE /api/auth/personal-tokens/:id": "the session's own tokens",
  "GET /api/auth/enroll": "a one-use enrollment link",
  "POST /api/auth/enroll/proxy": "the proxy's own proof",
  "GET /api/auth/browser-check": "a one-use link for a bot's test browser",
  "ALL /api/auth/*": "sign-in itself (Better Auth)",
  "GET /.well-known/oauth-authorization-server": "public OAuth metadata",
  "GET /.well-known/oauth-authorization-server/api/auth": "public OAuth metadata",
  "GET /api/setup/owner": "first-run owner claim, one-time code",
  "POST /api/setup/owner": "first-run owner claim, one-time code",
  "GET /api/shell/handoff/start": "sign-in handoff, one-time code",
  "POST /api/shell/handoff/start": "sign-in handoff, one-time code",
  "GET /api/shell/handoff/desktop": "sign-in handoff, one-time code",
  "POST /api/shell/handoff/desktop": "sign-in handoff, one-time code",
  "GET /api/shell/handoff/done": "sign-in handoff, one-time code",
  "POST /api/shell/handoff/claim": "sign-in handoff, one-time code",
  "GET /.well-known/assetlinks.json": "public app-link file",
};

/** Hono routes answered by a proxy, whose rules are in the two tables below. */
export const PROXIED_ROUTES: ReadonlySet<string> = new Set([
  "ALL /api/v1/*", "ALL /api/chat/proxy/*", "ALL /api/llm/*", "ALL /api/media/*", "ALL /api/chat/*",
]);

/** BawtHub's own routes. */
export const HUB_RULES = new RuleTable()
  .add(PUBLIC,
    "GET /api/health",
    "GET /api/chat/auth",
    "POST /api/clog")

  // ── Tasks: bots work here through llm-bawt's task tools ──
  .add(USER_OR_SERVICE,
    "GET /api/tasks/tasks/:taskRef/conversation-context",
    "GET /api/tasks/retros/weekly",
    "GET /api/tasks/retros/task/:taskRef",
    "GET /api/tasks/initiatives",
    "GET /api/tasks/docs",
    "GET /api/tasks/reviews/docs",
    "GET /api/tasks/reviews/availability",
    "GET /api/tasks/tasks/:id/reviews",
    "GET /api/tasks/releases",
    "GET /api/tasks/releases/settings",
    "GET /api/tasks/tasks/:task/releases",
    "GET /api/tasks/counts",
    "GET /api/tasks/blocked-count",
    "GET /api/tasks/tasks",
    "GET /api/tasks/tasks/:id",
    "GET /api/tasks/tasks/:id/revisions",
    "GET /api/tasks/home",
    "GET /api/tasks/fleet/assigned",
    "GET /api/tasks/fleet/coordinator",
    "GET /api/tasks/refs",
    "GET /api/tasks/fleet",
    "GET /api/tasks/projects",
    "GET /api/tasks/projects/:id",
    "GET /api/tasks/projects/:id/context",
    "GET /api/tasks/grid",
    "GET /api/tasks/grid/search",
    "GET /api/tasks/labels",
    "GET /api/tasks/board",
    "GET /api/tasks/activity",
    "GET /api/tasks/agent-origin",
    "POST /api/tasks/tasks",
    "PATCH /api/tasks/tasks/:id",
    "DELETE /api/tasks/tasks/:id",
    "POST /api/tasks/tasks/:id/steps",
    "PUT /api/tasks/tasks/:id/steps",
    "PATCH /api/tasks/tasks/:id/steps",
    "DELETE /api/tasks/tasks/:id/steps",
    "PATCH /api/tasks/tasks/:id/steps/:stepId",
    "DELETE /api/tasks/tasks/:id/steps/:stepId",
    "POST /api/tasks/tasks/:id/steps/reorder",
    "POST /api/tasks/tasks/:id/dispatch",
    "POST /api/tasks/tasks/:id/dispatch/prompt",
    "POST /api/tasks/tasks/:id/dependencies",
    "DELETE /api/tasks/tasks/:id/dependencies",
    "POST /api/tasks/tasks/:id/promote",
    "POST /api/tasks/tasks/:id/regenerate",
    "POST /api/tasks/tasks/reorder",
    "POST /api/tasks/tasks/focus/reorder",
    "POST /api/tasks/tasks/archive-all",
    "POST /api/tasks/tasks/unarchive",
    "POST /api/tasks/tasks/search/semantic",
    "POST /api/tasks/tasks/embeddings/reconcile")
  .add(USER,
    "PUT /api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId/primary",
    "PUT /api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId",
    "DELETE /api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId",
    "PUT /api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId/turns/:triggerMessageId",
    "DELETE /api/tasks/tasks/:taskRef/conversation-context/sessions/:sessionId/turns/:triggerMessageId")
  .add(PERSON_OR_SERVICE,
    "POST /api/tasks/tasks/:id/reviews",
    "POST /api/tasks/projects",
    "PATCH /api/tasks/projects/:id",
    "DELETE /api/tasks/projects/:id",
    "POST /api/tasks/releases",
    "PUT /api/tasks/releases/settings",
    "PATCH /api/tasks/releases/:ref",
    "DELETE /api/tasks/releases/:ref",
    "POST /api/tasks/releases/:ref/tasks",
    "DELETE /api/tasks/releases/:ref/tasks/:task",
    "POST /api/tasks/releases/:ref/pick",
    "POST /api/tasks/releases/:ref/ship")
  .add(SERVICE_ONLY,
    "POST /api/tasks/tasks/:id/activity",
    "POST /api/system/bots/:slug/deleted",
    "POST /api/system/bots/:slug/renamed")

  // ── Chat ──
  .add(USER,
    "POST /api/chat",
    "POST /api/chat/steer",
    "POST /api/chat/steer/cancel",
    "POST /api/chat/steer/escalate",
    "POST /api/chat/delivery/send-now",
    "POST /api/chat/uploads",
    "DELETE /api/chat/uploads",
    "GET /api/chat/pending-questions",
    "POST /api/chat/questions/:id/answer",
    "POST /api/chat/questions/answer-spoken",
    "GET /api/chat/approvals",
    "GET /api/chat/timeline",
    "GET /api/chat/timeline/detail",
    "GET /api/chat/sessions/search",
    "GET /api/chat/sessions/:sessionId/details",
    "GET /api/chat/sessions/by-message/:messageId/details",
    "POST /api/chat/profile-summary/regenerate")
  .add(PERSON, "POST /api/chat/approvals/:id/resolve")
  .add(PROVEN_ADMIN, "POST /api/chat/ops/run")

  // ── Playground ──
  .add(USER,
    "GET /api/playground",
    "POST /api/playground/batch",
    "GET /api/playground/:id",
    "POST /api/playground/:id/open",
    "GET /api/playground/:id/content",
    "GET /api/playground/:id/versions",
    "GET /api/playground/:id/saved",
    "POST /api/playground/:id/saved",
    "GET /api/playground/:id/preview",
    "POST /api/playground/:id/close",
    "POST /api/playground/:id/state",
    "POST /api/playground/:id/delete")
  .add(PERSON, "POST /api/playground/:id/approve")

  // ── Avatars ──
  .add(USER,
    "GET /api/avatar/private-idles/:model",
    "GET /api/avatar/clip-tuning",
    "GET /api/avatar/clip-votes",
    "GET /api/avatar/pose-animations",
    "GET /api/avatar/clip-overrides",
    "GET /api/avatar/settings",
    "GET /api/avatar/bone-mapping",
    "GET /api/avatar/presets",
    "GET /api/avatar/animation-triggers",
    "GET /api/avatar/animations",
    "GET /api/avatar/models",
    "POST /api/avatar/models",
    "POST /api/avatar/motion-decisions",
    "POST /api/avatar/clip-votes",
    "PUT /api/avatar/clip-tuning",
    "PUT /api/avatar/pose-animations",
    "DELETE /api/avatar/pose-animations/:id",
    "PUT /api/avatar/clip-overrides",
    "DELETE /api/avatar/clip-overrides",
    "PUT /api/avatar/settings",
    "PUT /api/avatar/bone-mapping",
    "POST /api/avatar/presets",
    "PUT /api/avatar/presets/:id",
    "DELETE /api/avatar/presets/:id",
    "POST /api/avatar/animation-triggers",
    "PUT /api/avatar/animation-triggers/:id",
    "DELETE /api/avatar/animation-triggers/:id",
    "POST /api/avatar/model-photos")
  .add(ADMIN,
    "PATCH /api/avatar/models",
    "DELETE /api/avatar/models")

  // ── Feedback and uploads: bots read both through llm-bawt ──
  .add(USER_OR_SERVICE,
    "GET /api/feedback",
    "GET /api/feedback/:id/motion-recording",
    "PATCH /api/feedback/:id",
    "GET /api/uploads/serve/*",
    "GET /api/openapi.json")
  .add(USER,
    "POST /api/feedback",
    "POST /api/feedback/motion-recordings",
    "DELETE /api/feedback/:id",
    "POST /api/uploads")

  .add(USER_OR_SERVICE, "GET /api/preferences/navigation/pages")

  // ── The person's own settings ──
  // Shared menus also need a NavigationAdmin row or an admin account (lib/navigation/store.ts).
  .add(USER,
    "GET /api/preferences",
    "PUT /api/preferences",
    "DELETE /api/preferences",
    "GET /api/preferences/slash-commands",
    "POST /api/preferences/slash-commands",
    "PUT /api/preferences/slash-commands/:id",
    "DELETE /api/preferences/slash-commands/:id",
    "GET /api/preferences/navigation",
    "PUT /api/preferences/navigation/menus/:menuKey",
    "PUT /api/preferences/navigation/favorites",
    "PUT /api/preferences/navigation/shortcuts",
    "GET /api/preferences/navigation/revisions",
    "POST /api/preferences/navigation/revisions/:id/restore",
    "POST /api/preferences/navigation/reset",
    "GET /api/preferences/look-at",
    "POST /api/preferences/look-at/:id/dismiss",
    "POST /api/preferences/initialize",
    "PATCH /api/preferences/entry",
    "GET /api/preferences/tool-chip-colors",
    "PUT /api/preferences/tool-chip-colors",
    "PUT /api/preferences/tool-header-outline",
    "GET /api/notifications",
    "POST /api/notifications",
    "POST /api/notifications/mark-read",
    "GET /api/notifications/bot-picture",
    "GET /api/notifications/web-push/public-key",
    "POST /api/notifications/web-push/subscriptions",
    "POST /api/notifications/web-push/subscriptions/status",
    "DELETE /api/notifications/web-push/subscriptions",
    "POST /api/notifications/web-push/test",
    "GET /api/notifications/apple-push",
    "GET /api/bot-colors",
    "POST /api/bot-colors",
    "PUT /api/bot-colors/:richName",
    "DELETE /api/bot-colors/:richName",
    "GET /api/shell/app",
    "GET /api/shell/app/download")

  // ── Running the installation ──
  .add(USER_OR_SERVICE,
    "GET /api/system/health",
    "GET /api/system/health/checks",
    "GET /api/system/health/services",
    "GET /api/system/ops/services")
  .add(ADMIN_OR_SERVICE,
    "POST /api/system/health/checks",
    "POST /api/system/health/checks/restore-defaults",
    "PATCH /api/system/health/checks/:id",
    "DELETE /api/system/health/checks/:id",
    "POST /api/system/health/checks/:id/heartbeat-token")
  .add(USER,
    "GET /api/system/freeze",
    "GET /api/system/bot-grants",
    "GET /api/computer-access",
    "GET /api/bug-reports/host",
    "GET /api/admin-access",
    "GET /api/system/capabilities",
    "GET /api/system/updates",
    "GET /api/system/away",
    "GET /api/outside-ai")
  // Overriding someone else's freeze also needs an admin (routes/system-freeze.ts).
  .add(PROVEN_PERSON_OR_BOT,
    "POST /api/system/freeze",
    "POST /api/system/freeze/:gateId/thaw")
  .add(PROVEN_ADMIN, "PUT /api/system/bot-grants/:tag/bots/:bot")
  // TASK-4073: bots ask for the computer in chat; only a person can allow it.
  .add(PROVEN_ADMIN, "PUT /api/computer-access")
  .add(THEMSELVES, "GET /api/account/deletion", "POST /api/account/deletion")
  .add(ADMIN, "GET /api/backup-key", "GET /api/backup-key/nightly")
  .add(SIGNED_IN_ADMIN,
    "POST /api/backup-key/download",
    "POST /api/backup-key/confirm")
  // TASK-4777: the link adds this computer to the network of whoever opens it.
  .add(PROVEN_ADMIN, "GET /api/system/away/sign-in")
  .add(PERSON,
    "POST /api/computer-access/dismiss",
    "POST /api/system/away/check",
    // TASK-4620: only the person sees and answers a page their bot handed over; llm-bawt checks it is theirs.
    "GET /api/page-handoffs/:id/live",
    "POST /api/page-handoffs/:id/input",
    "POST /api/page-handoffs/:id/end")
  .add(RENAME,
    "GET /api/system/address/name",
    "POST /api/system/address/rename")
  .add(ADMIN,
    "PUT /api/system/away/setup",
    "DELETE /api/system/away/setup",
    "POST /api/system/updates/check",
    "POST /api/system/updates/upgrade",
    "PUT /api/system/updates/channel",
    "PUT /api/system/updates/auto-check",
    "GET /api/system/name-service",
    "PUT /api/system/name-service/connection",
    "PUT /api/system/name-service/policy",
    "POST /api/system/name-service/names/:id/suspend",
    "POST /api/system/name-service/names/:id/restore",
    "POST /api/system/name-service/names/:id/release",
    "DELETE /api/system/name-service/names/:id",
    "PUT /api/notifications/apple-push",
    "GET /api/clog",
    "DELETE /api/clog",
    "GET /api/campus/houses/:id/preview",
    "POST /api/repos",
    "POST /api/repos/clone",
    "DELETE /api/repos/:id")
  .add(USER,
    "GET /api/repos/work",
    "GET /api/repos/workspace/events",
    "GET /api/repos/task-commits",
    "GET /api/repos/task-commits/diff",
    "GET /api/repos/commits",
    "GET /api/repos/commits/diff",
    "GET /api/repos/files/tree",
    "GET /api/repos/files/content",
    "GET /api/repos/:id/file",
    "GET /api/repos/:id/files/tree",
    "GET /api/repos/:id/files/search",
    "GET /api/repos/tracked",
    "GET /api/repos/browse",
    "GET /api/repos/:id/status",
    "GET /api/repos/:id/diff",
    "POST /api/repos/work/refresh")
  .add({ who: "admin", own: "profile" }, "PATCH /api/llm/profiles/:entityId");

const OWN_BEARER: RouteRule = { who: "user", bearer: true };
const PERSON_BEARER: RouteRule = { who: "person", bearer: true };
const ADMIN_BEARER: RouteRule = { who: "admin", bearer: true };

/** A real user id (USER_ID_RE and RESERVED_USER_IDS in lib/identity/userDirectory.ts). */
const USER_ID = ":id{(?!(?:default|system)$)[A-Za-z0-9][A-Za-z0-9._-]{0,127}}";
/** llm-bawt's bot secret short name (secret_store.valid_bot_secret_name). */
const BOT_SECRET = ":name{[a-z0-9][a-z0-9_.-]{0,62}}";

/**
 * llm-bawt's routes, by the backend path the proxy resolves. `bearer` is
 * exactly the routes llm-bawt refuses without the service token (llm-bawt
 * tests/test_service_bearer_writes.py and the conditional mutation routes in
 * service/routes/{history_pages,history_summaries,memory}.py), minus
 * `POST /v1/ops/jobs` and `/v1/ops/operator-jobs`: the operator Run button
 * goes through /api/chat/ops/run. Never add it to every route: operator-jobs
 * and bot grants trust an asserted operator whenever the token is present.
 */
export const LLM_RULES = new RuleTable()
  .add(USER, "GET /*")
  .add(ADMIN, "ALL /*", "GET /admin/*", "GET /v1/admin/*", "GET /v1/internal/*",
    // The connected account is an admin's, so its notes are too; and what a purge would delete.
    "GET /v1/integrations/:id/keep/*",
    "GET /v1/bots/:slug/purge-preview")

  // ── Choosing a user, and first-run setup ──
  .add({ who: "user", open: "picker" }, "GET /v1/profiles")
  .add({ who: "user", open: "first-run" },
    "GET /v1/bots",
    "GET /v1/setup/first-bot",
    "GET /v1/setup/agent-runtime",
    "GET /v1/setup/connection")
  .add({ who: "admin", open: "first-run" },
    "POST /v1/setup/connection",
    "DELETE /v1/setup/connection/check",
    "POST /v1/setup/first-bot",
    "POST /v1/setup/seed")
  .add({ who: "admin", open: "first-run", own: "profile" }, `PATCH /v1/profiles/user/${USER_ID}`)
  .add({ who: "admin", own: "attribute" },
    "POST /v1/profiles/attribute",
    "PATCH /v1/profiles/attribute/:id",
    "DELETE /v1/profiles/attribute/:id")

  // ── Talking to bots ──
  .add(USER,
    "POST /v1/chat/completions",
    "POST /v1/botchat/:bot/:user/chat/completions",
    "POST /v1/chat/abort",
    "POST /v1/chat/questions/:id/answer",
    "POST /v1/chat/questions/:id/timeout",
    "POST /v1/chat/questions/answer-spoken",
    "POST /v1/chat/session/reset",
    "POST /v1/chat/steer",
    "POST /v1/chat/steer/cancel",
    "POST /v1/chat/steer/escalate",
    "POST /v1/chat/tool-result",
    "POST /v1/bots/:bot/queue-hold/cancel-all",
    "POST /v1/bots/:bot/queue-hold/resume",
    "POST /v1/bots/:bot/side",
    "POST /v1/bots/:bot/side/end",
    "POST /v1/inter-bot-deliveries",
    "POST /v1/inter-bot-deliveries/batch",
    "POST /v1/inter-bot-deliveries/:id/cancel",
    "POST /v1/inter-bot-deliveries/:id/retry",
    "POST /v1/inter-bot-deliveries/:id/send-now",
    "POST /v1/sessions",
    "PATCH /v1/sessions/:id",
    "DELETE /v1/sessions/:id",
    "POST /v1/sessions/:id/activate",
    "POST /v1/sessions/:id/presence",
    "POST /v1/history/search_all",
    "POST /v1/history/timeline/anchors",
    "POST /v1/history/:id/heard",
    "POST /v1/message-routing/preview",
    "POST /v1/message-routing/route",
    "POST /v1/llm/complete",
    "POST /v1/bots/prompt/write",
    "POST /v1/tasks",
    "POST /v1/task-retros/read",
    "POST /v1/turn-changed-files/commit-requested",
    "POST /v1/turn-changed-files/decision",
    "POST /v1/topic-reports/:bot/opened/:id",
    "PUT /v1/topic-reports/:bot",
    "PUT /v1/topic-reports/:bot/phone-offer",
    "POST /v1/topic-reports/:bot/retry",
    "POST /v1/turn-logs/identities",
    "POST /v1/ui/call-setting/:id/answer",
    "POST /v1/ui/computer/:id/reply",
    "POST /v1/ui/navigate/:id/ack",
    "POST /v1/uploads",
    "DELETE /v1/uploads/:id",
    "PATCH /v1/working-memory/:bot/:user/:id",
    "DELETE /v1/working-memory/:bot/:user/:id",
    "POST /v1/prompt-schedules",
    "POST /v1/prompt-schedules/*",
    "PATCH /v1/prompt-schedules/:id",
    "DELETE /v1/prompt-schedules/:id",
    "POST /v1/media/generations",
    "DELETE /v1/media/generations/:id",
    "POST /v1/media/prompts/expand",
    "POST /v1/media/local-video/handoff/offer",
    "POST /v1/media/local-video/handoff/confirm",
    "POST /v1/media/local-video/handoff/restore/offer",
    "POST /v1/media/local-video/handoff/restore/confirm",
    "POST /v1/media/local-video/handoff/resume-video")

  // ── The user's own records (llm-bawt checks the owner) ──
  .add(OWN_BEARER,
    "GET /v1/tool-approval-requests",
    "GET /v1/guidance",
    // TASK-4919: no user_id to bind; llm-bawt limits it by X-BawtHub-User.
    "GET /v1/bug-reports/:receipt",
    "DELETE /v1/history",
    "DELETE /v1/history/:id",
    // TASK-3893: undo the cut on a spoken reply; llm-bawt limits it to that user's reply.
    "POST /v1/history/:id/keep-full",
    // TASK-4313: no user_id to bind; llm-bawt limits it by X-BawtHub-User.
    "DELETE /v1/history/summary/:id",
    "POST /v1/memory/forget",
    "POST /v1/memory/restore",
    "PATCH /v1/memory/companion/moments/:id",
    "DELETE /v1/memory/companion/moments/:id",
    "POST /v1/memory/companion/moments/:id/restore",
    "POST /v1/memory/companion/moments/:id/revert",
    "DELETE /v1/memory/companion/moments/:id/forever",
    "POST /v1/memory/companion/update",
    "POST /v1/memory/companion/update/:id/apply",
    "POST /v1/memory/companion/update/:id/discard")
  .add(PERSON_BEARER,
    "POST /v1/chat/approvals/:id/resolve",
    "POST /v1/guidance/proposals/:id/decide",
    // TASK-4919: a bot only drafts a bug report; nothing is sent without the person's own Send.
    "POST /v1/bug-reports/:receipt/send",
    "POST /v1/bug-reports/:receipt/decline")

  // ── Installation-wide changes ──
  .add(ADMIN_BEARER,
    // Summarizing covers everyone's chats with the bot.
    "POST /v1/history/summarize",
    "POST /v1/history/summarize/rebuild",
    // Whether a bot keeps memories at all, for everyone who talks to it.
    "PUT /v1/memory/companion/switch",
    // TASK-3469: permanent turn wipe has no user selector.
    "POST /v1/turn-logs/:id/wipe",
    "POST /v1/tool-approval-policies",
    "POST /v1/tool-approval-policies/seed-defaults",
    "PATCH /v1/tool-approval-policies/:id",
    "DELETE /v1/tool-approval-policies/:id",
    "POST /v1/admin/reload-tool-approval-policies",
    // TASK-3840: whether bots may use admin routes, and what they did there.
    "GET /v1/admin/bot-admin-access",
    "PUT /v1/admin/bot-admin-access",
    "POST /v1/ops/operations",
    "PATCH /v1/ops/operations/:slug",
    "POST /v1/ops/operations/:slug/soft-delete",
    "POST /v1/ops/operations/:slug/enable",
    "POST /v1/ops/seed-defaults",
    // TASK-2630: applying a bot-proposed catalog edit is a catalog write.
    "GET /v1/ops/catalog-proposals",
    "POST /v1/ops/catalog-proposals/:id/decide",
    "POST /v1/ops/jobs/:id/cancel",
    "POST /v1/ops/jobs/:id/release-holds",
    "POST /v1/ops/host-access",
    "PATCH /v1/ops/host-access/:id",
    "DELETE /v1/ops/host-access/:id",
    "POST /v1/ops/host-access/:id/confirm-host-key",
    "POST /v1/ops/helper-pcs/pairing",
    "PATCH /v1/ops/helper-pcs/:id",
    "DELETE /v1/ops/helper-pcs/:id",
    "PUT /v1/models/catalog/models/:key",
    "DELETE /v1/models/catalog/models/:key",
    "PUT /v1/models/catalog/access-paths/:key",
    "DELETE /v1/models/catalog/access-paths/:key",
    "DELETE /v1/models/catalog/endpoints/:id",
    "PUT /v1/models/catalog/endpoints/:model/:access",
    "PATCH /v1/models/catalog/endpoints/:model/:access",
    // TASK-3715: starting and cancelling downloads on the tenant's Ollama server.
    "POST /v1/models/ollama/pulls",
    "DELETE /v1/models/ollama/pulls/:id",
    // TASK-3744: trying and setting a model's context size there.
    "POST /v1/models/ollama/context",
    "POST /v1/models/ollama/context/try",
    // TASK-4127: the picture and video model library. Reading it stays open to
    // every user (Studio needs it); listing a provider's models, trying one and
    // changing the library use the installation's provider keys.
    "GET /v1/media/models/available",
    "POST /v1/media/models",
    "POST /v1/media/models/test",
    "PATCH /v1/media/models/:id",
    "DELETE /v1/media/models/:id",
    "PUT /v1/integrations/:id/workspace",
    "PUT /v1/integrations/:id/credentials",
    "PUT /v1/integrations/:id/client",
    // Verify swaps the tenant's live connection, so it is guarded like the save.
    "POST /v1/integrations/:id/workspace/verify",
    // TASK-3038: the email Test button logs in with the saved mailbox credentials.
    "POST /v1/integrations/email/test",
    // TASK-4980: the calendar Test button reads the saved private link.
    "POST /v1/integrations/calendar/test",
    // TASK-3818: which speakers bots may announce on.
    "PUT /v1/integrations/home-assistant/speakers",
    "DELETE /v1/integrations/:id",
    "POST /v1/integrations/:id/connect",
    "POST /v1/integrations/:id/keep/notes",
    "DELETE /v1/integrations/:id/keep/notes/:note",
    "POST /v1/integrations/:id/keep/notes/:note/replace",
    "POST /v1/integrations/:id/keep/notes/:note/permissions",
    "POST /v1/integrations/:id/keep/notes/:note/permissions/remove",
    "POST /v1/integrations/nextcloud-talk/login",
    "POST /v1/integrations/nextcloud-talk/login/poll",
    "POST /v1/integrations/nextcloud-talk/bindings/:bot/reconnect",
    "POST /v1/integrations/nextcloud-talk/bindings/:bot/bootstrap",
    "POST /v1/integrations/nextcloud-talk/bindings/:bot/bootstrap/complete",
    "DELETE /v1/integrations/nextcloud-talk/account",
    "DELETE /v1/integrations/nextcloud-talk/bindings/:bot",
    // Remote MCP servers (TASK-2610): add, edit, sign in, grant and test.
    "POST /v1/integrations/mcp-servers",
    "PATCH /v1/integrations/mcp-servers/:slug",
    "DELETE /v1/integrations/mcp-servers/:slug",
    "PUT /v1/integrations/mcp-servers/:slug/bearer",
    "PUT /v1/integrations/mcp-servers/:slug/grants",
    "POST /v1/integrations/mcp-servers/:slug/tools",
    "POST /v1/integrations/mcp-servers/:slug/connect",
    "DELETE /v1/integrations/mcp-servers/:slug/connection",
    // Completing a sign-in stores the tenant's credential, so it needs the same admin as starting it.
    "GET /v1/integrations/mcp-servers/:slug/callback",
    // Every step of an account sign-in: finishing one replaces the install's account.
    "POST /v1/providers/:id/connect/api-key",
    "POST /v1/providers/:id/connect/endpoint",
    "POST /v1/providers/:id/connect/start",
    "POST /v1/providers/:id/connect/poll",
    "POST /v1/providers/:id/login/start",
    "POST /v1/providers/:id/login/complete",
    "POST /v1/providers/:id/browser/start",
    "POST /v1/providers/:id/browser/complete",
    "POST /v1/providers/:id/browser/cancel",
    "DELETE /v1/providers/:id",
    // TASK-3033: adding a Claude subscription creates catalog rows.
    "POST /v1/providers/claude/accounts",
    // TASK-4548: named API keys.
    "POST /v1/providers/:id/keys",
    "PATCH /v1/providers/:id/key",
    "PUT /v1/providers/github/app-config",
    // Deleting a bot, or data that has lost its bot.
    "DELETE /v1/bots/:slug/profile",
    "POST /v1/bots/:slug/purge-data",
    "POST /v1/bots/cleanup-orphans",
    // Web search settings (TASK-4679); a test is one real search.
    "PUT /v1/search/settings",
    "POST /v1/search/providers/:id/test",
    "POST /v1/skills/sources",
    "POST /v1/skills/sources/:id/check",
    "POST /v1/skills/sources/:id/update",
    "POST /v1/skills/sources/:id/rollback",
    "DELETE /v1/skills/sources/:id",
    // TASK-2942: secrets the user gives bots (names and dates; write-only values).
    // Bot secrets only; the shared bawthub-auth secrets route stays server-only.
    "GET /v1/internal/bot-secrets",
    `PUT /v1/internal/bot-secrets/${BOT_SECRET}`,
    `PATCH /v1/internal/bot-secrets/${BOT_SECRET}`,
    `DELETE /v1/internal/bot-secrets/${BOT_SECRET}`)
  // TASK-3871: a stored secret's value, for the person's own browser: an admin
  // whose identity was proven, never a picked user or a bot.
  .add({ ...ADMIN_BEARER, via: ["session", "proxy"] }, `POST /v1/internal/bot-secrets/${BOT_SECRET}/reveal`,
    // TASK-4919: bug reports are strangers' text, so no bot reads them, whatever it may do for its user.
    "GET /v1/admin/bug-reports",
    "GET /v1/admin/bug-reports/bugs/:id",
    "PATCH /v1/admin/bug-reports/bugs/:id",
    "PUT /v1/admin/bug-reports/open",
    "POST /v1/admin/bug-reports/block",
    "POST /v1/admin/bug-reports/unblock");

/**
 * The voice backend's routes. BawtHub's own services use them too. Per-user
 * routes are also pinned to the user (voiceRoutePolicy).
 */
export const VOICE_RULES = new RuleTable()
  .add(USER_OR_SERVICE,
    "GET /*",
    "POST /v1/tts/preview",
    "POST /v1/tts/render",
    "POST /v1/tts/audition",
    "POST /v1/tts/audition/pocket",
    "POST /v1/tts/voice-sample",
    "POST /v1/audio/speech")
  .add(PUBLIC, "GET /v1/tts/providers")
  .add(ADMIN_OR_SERVICE, "ALL /*", "GET /v1/internal/*", "GET /v1/tts/admin/*");

/**
 * The backend path a proxied request reaches: decoded and normalized the way
 * the backend's router reads it, so another spelling of a path can't pick
 * another rule. Null when it can't be read that way.
 */
export function backendPath(path: string): string | null {
  if (!path.startsWith("/")) return null;
  try {
    // Joined, not resolved against a base: "//x/y" is a path here, not a host.
    const decoded = decodeURIComponent(new URL(`http://backend${path}`).pathname);
    if (/[?#\\%]/.test(decoded)) return null;
    return new URL(`http://backend${decoded}`).pathname.replace(/\/{2,}/g, "/").replace(/(.)\/+$/, "$1");
  } catch {
    return null;
  }
}

/**
 * Map a BawtHub path to the llm-bawt path it proxies to; null when it isn't one.
 *   /api/chat/proxy/* → /*          /api/llm/*  → /v1/*
 *   /api/media/*      → /v1/media/* /api/chat/* → /v1/*
 */
export function llmTarget(path: string): string | null {
  if (path.startsWith("/api/chat/proxy/")) return path.slice("/api/chat/proxy".length);
  if (path.startsWith("/api/llm/")) return "/v1/" + path.slice("/api/llm/".length);
  if (path.startsWith("/api/media/")) return "/v1/media/" + path.slice("/api/media/".length);
  // The Playground moved to /api/playground (TASK-2190), which binds the user
  // and keeps the content safety headers; the old path is gone, not proxied.
  if (path === "/api/chat/playground" || path.startsWith("/api/chat/playground/")) return null;
  if (path.startsWith("/api/chat/")) return "/v1/" + path.slice("/api/chat/".length);
  return null;
}

function proxiedRule(table: RuleTable, method: string, target: string): RouteRule {
  const path = backendPath(target);
  // A path that can't be read one way is nobody's normal request.
  return (path && table.match(method, path)) || ADMIN;
}

/** The rule for a request, or null for a path no route is declared for. */
export function ruleFor(method: string, path: string): RouteRule | null {
  const verb = method.toUpperCase() === "HEAD" ? "GET" : method.toUpperCase();
  const own = HUB_RULES.match(verb, path);
  if (own) return own;
  if (path.startsWith("/api/v1/")) return proxiedRule(VOICE_RULES, verb, path.slice("/api".length));
  const target = llmTarget(path);
  return target === null ? null : proxiedRule(LLM_RULES, verb, target);
}
