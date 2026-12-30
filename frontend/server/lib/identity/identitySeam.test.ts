/**
 * TASK-1467 slice 1: one request user. Route code learns whose request it is
 * only through lib/identity/requestUser (`requestUser`, `boundUser`,
 * `verifiedUser`, `proxyIdentityFailed`). This guard fails if server code
 * reads or writes identity outside its one owner, so a new reader or writer
 * cannot bypass the seam that sessions (slice 2) will plug into.
 *
 * The context keys are distinctive strings that only requestUser.ts names,
 * so a raw read is caught whatever the context variable is called. Each rule
 * has its own allowlist: being in the identity layer is not a blanket pass.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { PROXY_IDENTITY_KEY, REQUEST_USER_KEY, SIGN_IN_STATUS_KEY } from "./requestUser";
import { SERVICE_CALLER_KEY } from "./serviceCaller";

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const REQUEST_USER = "lib/identity/requestUser.ts";
const USER_GUARD = "lib/identity/userGuard.ts";
const SERVICE_CALLER = "lib/identity/serviceCaller.ts";
const SERVICE_AUTH = "middleware/serviceAuth.ts";

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

interface Rule { name: string; re: RegExp; allowed: readonly string[] }

const RULES: readonly Rule[] = [
  {
    name: "raw identity context key",
    re: new RegExp(
      `${escape(REQUEST_USER_KEY)}|${escape(PROXY_IDENTITY_KEY)}|${escape(SIGN_IN_STATUS_KEY)}|\\bREQUEST_USER_KEY\\b|\\bPROXY_IDENTITY_KEY\\b|\\bSIGN_IN_STATUS_KEY\\b`,
    ),
    allowed: [REQUEST_USER, "lib/env.ts"],
  },
  {
    name: "retired identity context key",
    re: /\.(?:get|set)\(\s*["'`](?:entityId|userId|proxyIdentity)["'`]/,
    allowed: [],
  },
  { name: "Hono c.var access", re: /\.var\b|\[\s*["'`]var["'`]\s*\]/, allowed: [] },
  { name: "request-user write", re: /\bsetRequestUser\b/, allowed: [REQUEST_USER, USER_GUARD] },
  { name: "proxy-identity write", re: /\bsetProxyIdentity\b/, allowed: [REQUEST_USER, "middleware/auth.ts"] },
  { name: "sign-in status write", re: /\bsetSignInStatus\b/, allowed: [REQUEST_USER, USER_GUARD] },
  { name: "raw proxy-identity read", re: /\breadProxyIdentity\b/, allowed: [REQUEST_USER, USER_GUARD] },
  { name: "retired resolveSubject helpers", re: /\bresolveSubject(?:Id)?\b/, allowed: [] },
  {
    name: "picker header",
    re: /\bSUBJECT_HEADER\b|x-bawthub-subject/i,
    allowed: ["lib/identity/subject.ts", USER_GUARD],
  },
  { name: "picker cookie", re: /\bSUBJECT_COOKIE\b|(?<!x-)bawthub-subject\b/i, allowed: [USER_GUARD] },
  // TASK-1467 slice 2: bot/cron attribution is admitted in one place.
  {
    name: "raw service-caller key",
    re: new RegExp(`${escape(SERVICE_CALLER_KEY)}|\\bSERVICE_CALLER_KEY\\b`),
    allowed: [SERVICE_CALLER],
  },
  { name: "service-caller write", re: /\bsetServiceCaller\b/, allowed: [SERVICE_CALLER, SERVICE_AUTH] },
  { name: "bot/cron attribution header", re: /x-agent-(?:bot-id|cron|for-user)["'`]/i, allowed: [SERVICE_AUTH] },
  // The service token never leaves the auth layer: the llm-bawt proxy and
  // route code can't read or forward it.
  {
    name: "service token reader",
    re: /\b(?:readServiceToken|serviceTokenMatches|bearerToken)\b|\/serviceToken["'`]/,
    // llmServiceClient.ts is a client like secrets.ts: the one bearer
    // transport for llm-bawt's freeze (adminGates.ts, TASK-1233) and grant
    // (botGrants.ts, TASK-1609) APIs. It never takes a token from a request.
    // connections.ts (TASK-1476) is the same kind of client for llm-bawt's
    // /v1/internal/connections route.
    allowed: [
      "lib/auth/serviceToken.ts",
      "lib/auth/deployment.ts",
      "lib/auth/secrets.ts",
      "lib/auth/llmServiceClient.ts",
      "lib/connections.ts",
      // monitorCredentials.ts (TASK-2458) is the same kind of client for llm-bawt's
      // /v1/internal/secrets monitor/<name> read; it never takes a token from a request.
      "lib/monitorCredentials.ts",
      // alertHookToken.ts (TASK-2066) reads its own narrow hook token through
      // readServiceToken's file loader; it never reads or compares the service token.
      "lib/auth/alertHookToken.ts",
      // voiceProxyToken.ts (TASK-2235) is the same: the voice proxy's own narrow credential.
      "lib/auth/voiceProxyToken.ts",
      // githubHookSecret.ts (TASK-2927) is the same: GitHub's webhook signing secret.
      "lib/auth/githubHookSecret.ts",
      // operatorBearer.ts (TASK-2370) hands the bearer to the proxies only for
      // llm-bawt's operator writes, after a person check; never a client token.
      "lib/auth/operatorBearer.ts",
      // housePreviewGate.ts (TASK-4024) is the same: the preview gate's own narrow token.
      "lib/auth/housePreviewGate.ts",
      // headerTrust.ts reads the sign-in proxy's own shared secret through the same loader.
      "lib/identity/headerTrust.ts",
      SERVICE_AUTH,
    ],
  },
  {
    name: "sign-in proxy identity header",
    re: /x-forwarded-(?:email|user)["'`]|x-auth-request-(?:email|user)["'`]|remote-(?:email|user)["'`]/i,
    // proxyEnrollVerifier.ts reads the login service's own answer, not a request;
    // homeNetwork.ts treats the presence of any as "came through a proxy".
    allowed: ["lib/identity/headerTrust.ts", "lib/auth/proxyEnrollVerifier.ts", "lib/auth/homeNetwork.ts"],
  },
];

function serverSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) serverSources(full, out);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".d.ts")) out.push(full);
  }
  return out;
}

/** Offending `file:line — rule` entries for a file's source text. */
function seamViolations(rel: string, source: string): string[] {
  const found: string[] = [];
  source.split("\n").forEach((line, index) => {
    for (const rule of RULES) {
      if (!rule.allowed.includes(rel) && rule.re.test(line)) found.push(`${rel}:${index + 1} — ${rule.name}`);
    }
  });
  return found;
}

function scanTree(): { files: string[]; violations: string[]; hits: Map<string, Set<string>> } {
  const files = serverSources(SERVER_ROOT);
  const hits = new Map<string, Set<string>>(RULES.map((rule) => [rule.name, new Set<string>()]));
  const violations = files.flatMap((file) => {
    const rel = path.relative(SERVER_ROOT, file).split(path.sep).join("/");
    const source = readFileSync(file, "utf8");
    for (const rule of RULES) if (rule.re.test(source)) hits.get(rule.name)!.add(rel);
    return seamViolations(rel, source);
  });
  return { files, violations, hits };
}

test("server code reads and writes identity only through its one owner", () => {
  const { files, violations } = scanTree();
  assert.ok(files.length > 50, `expected to scan the server tree, found ${files.length} files`);
  assert.deepEqual(violations, [], `identity access outside the seam:\n${violations.join("\n")}`);
});

test("every allowlist entry is still needed (no stale passes)", () => {
  const { hits } = scanTree();
  const stale = RULES.flatMap((rule) =>
    rule.allowed.filter((file) => !hits.get(rule.name)!.has(file)).map((file) => `${rule.name}: ${file}`));
  assert.deepEqual(stale, [], `allowlist entries that no longer match anything:\n${stale.join("\n")}`);
});

test("red: raw reads and writes are caught whatever the receiver is called", () => {
  const route = "routes/example.ts";
  const samples = [
    `const u = c.get("${REQUEST_USER_KEY}");`,
    `const p = ctx.get('${PROXY_IDENTITY_KEY}');`,
    `context.set(\`${REQUEST_USER_KEY}\`, forged);`,
    "const p = c.get(PROXY_IDENTITY_KEY);",
    "import { REQUEST_USER_KEY } from \"../lib/identity/requestUser\";",
    'const id = ctx.get("entityId");',
    'c.set("userId", picked);',
    'const p = anything.get("proxyIdentity");',
    "const u = c.var.user;",
    'const v = c["var"];',
    'setRequestUser(c, { id: picked, email: null, via: "proxy" });',
    "setProxyIdentity(c, { entityId: forged, email: null, presented: true });",
    `c.set("${SIGN_IN_STATUS_KEY}", "user");`,
    'setSignInStatus(c, "user");',
    "const raw = readProxyIdentity(c);",
    "const who = resolveSubject(c);",
    'const s = c.req.header("X-BawtHub-Subject");',
    'const s = getCookie(c, "bawthub-subject");',
    'const bot = c.req.header("x-agent-bot-id");',
    'const email = c.req.header("x-forwarded-email");',
    "const cron = c.req.header('X-Agent-Cron');",
    `const caller = ctx.get("${SERVICE_CALLER_KEY}");`,
    'setServiceCaller(c, { kind: "bot", botId: "forged", verified: true });',
    'import { readServiceToken } from "../lib/auth/serviceToken";',
    'headers.Authorization = `Bearer ${readServiceToken()}`;',
  ];
  for (const sample of samples) assert.ok(seamViolations(route, sample).length >= 1, sample);
  // Allowlists are per rule: the guard may write the user but not the proxy identity.
  assert.ok(seamViolations(USER_GUARD, "setProxyIdentity(c, forged);").length >= 1);
  assert.ok(seamViolations("middleware/auth.ts", 'setRequestUser(c, { id: "x", email: null, via: "proxy" });').length >= 1);
  assert.ok(seamViolations("lib/identity/subject.ts", "const p = readProxyIdentity(c);").length >= 1);
  // Al's note on TASK-1472: the llm-bawt proxy never attaches the token.
  assert.ok(seamViolations("middleware/proxy.ts", 'import { readServiceToken } from "../lib/auth/serviceToken";').length >= 1);
  assert.ok(seamViolations(USER_GUARD, 'const bot = c.req.header("x-agent-bot-id");').length >= 1);
});

test("green: the seam's own accessors and unrelated get/set pass", () => {
  const route = "routes/example.ts";
  for (const sample of [
    "const user = requestUser(c);",
    "const bound = boundUser(c, body.userId);",
    "const verified = verifiedUser(c);",
    "if (proxyIdentityFailed(c)) return deny(c);",
    "const caller = serviceCaller(c);",
    "// internal MCP requests keep the x-agent-bot-id attribution",
    'target.searchParams.set("user", owner);',
    'const email = url.searchParams.get("email");',
  ]) assert.deepEqual(seamViolations(route, sample), [], sample);
  assert.deepEqual(seamViolations(USER_GUARD, 'setRequestUser(c, { id: subject, email: null, via: "picker" });'), []);
  assert.deepEqual(seamViolations("middleware/auth.ts", "setProxyIdentity(c, identity);"), []);
});
