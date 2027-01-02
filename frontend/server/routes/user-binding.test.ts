/**
 * TASK-1337 structural guard: server source has no implicit fixture user and
 * reads a caller-supplied user only through boundUser(), which checks it
 * against the guard-validated request user, or a pinned reviewed exception.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const serverRoot = fileURLToPath(new URL("..", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const files = sources(serverRoot).map((path) => ({
  file: relative(serverRoot, path),
  lines: readFileSync(path, "utf8").split("\n"),
}));

const isComment = (line: string) => /^\s*(\/\/|\*|\/\*)/.test(line);

// The name guard covers real deployment identities; this also catches a
// generic fixture accidentally becoming an implicit runtime default.
test("no implicit fixture-user literal in server source", () => {
  const hits = files.flatMap(({ file, lines }) => lines.flatMap((line, i) =>
    /["'`]operator["'`]/.test(line) && !isComment(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []));
  assert.deepEqual(hits, []);
});

function unboundUserReads(entries: typeof files): string[] {
  const RAW = /\bquer(?:y|ies)\(\s*["'](?:user|userId|user_id)["']\s*\)|\bbody\.(?:user|userId|user_id)\b|searchParams\.get\(\s*["'](?:user|userId|user_id)["']\s*\)/;
  // TASK-1485: pre-session identity selection cannot bind to an existing user.
  // The reviewed POST checks same-origin/network admission, re-reads the chosen
  // eligible non-admin user, then mints a capped session (home-network.test.ts).
  // Pin only its three existing validation/selection lines, never the file.
  const homeSelection = new Set([
    '|| Object.keys(body).length !== 1 || typeof body.userId !== "string"',
    '|| !body.userId.length || body.userId.length > 256) return refused();',
    "userId = body.userId;",
  ]);
  // Reviewed exception: the bearer-only internal listener takes the user from its trusted caller.
  const ALLOWED: Array<[string, RegExp]> = [
    ["routes/task-conversations.ts", /requiredString\(body\.userId\)/],
    // TASK-2002: llm-bawt records a delivered push for the user its signed turn names.
    ["lib/pushNotifications.ts", /const userId = text\(body\.userId, 128\)/],
    // TASK-2190: bearer-only internal route; llm-bawt names the recipient of a Playground bell entry.
    ["lib/playgroundNotifications.ts", /const userId = text\(body\.userId, 128\)/],
    // TASK-1183: bearer-only internal route; llm-bawt names the caller user of an ops job (or null).
    ["lib/opsNotifications.ts", /const rawUserId = body\.userId \?\? null;/],
    // TASK-2812: bearer-only /internal/web-push/send; llm-bawt names the push recipient (or null).
    ["routes/web-push.ts", /const userId = body\.userId \?\? null;/],
    // TASK-4242: bearer-only /internal/web-push/can-ring; llm-bawt names the user whose devices it asks about.
    ["routes/web-push.ts", /const user = c\.req\.query\("user"\) \?\? "";/],
    // TASK-2066: token-only Grafana hook and internal bell reader name the bell owner; no session user exists.
    ["routes/notification-history.ts", /const entityId = c\.req\.query\("user"\)\?\.trim\(\);/],
    // TASK-3335: bearer-only /internal/look-at; llm-bawt names the user whose Look at list the coordinator reads or sets.
    ["routes/look-at.ts", /const user = c\.req\.query\("user"\)\?\.trim\(\);/],
    // TASK-3460: bearer-only /internal/avatar-preset; llm-bawt names the user whose bot's avatar preset it lists or applies.
    ["routes/avatar-bot-preset.ts", /const user = c\.req\.query\("user"\)\?\.trim\(\);/],
    // TASK-5139: bearer-only /internal/auth/admin-user; llm-bawt names the user a bot works for and asks if they are an admin.
    ["routes/internal-admin-user.ts", /const user = c\.req\.query\("user"\)\?\.trim\(\);/],
  ];
  return entries.flatMap(({ file, lines }) => lines.flatMap((line, i) => {
    if (!RAW.test(line) || isComment(line)) return [];
    const window = lines.slice(Math.max(0, i - 2), i + 1).join("\n");
    if (/\bboundUser\(/.test(window)) return [];
    if (file === "routes/home-network.ts" && homeSelection.has(line.trim())) return [];
    if (ALLOWED.some(([f, pattern]) => f === file && pattern.test(line))) return [];
    return [`${file}:${i + 1}: ${line.trim()}`];
  }));
}

test("caller-supplied user ids require boundUser() or a pinned reviewed exception", () => {
  assert.deepEqual(unboundUserReads(files), []);
});

test("home-network selection exception rejects other reads and other routes", () => {
  const approved = [
    '|| Object.keys(body).length !== 1 || typeof body.userId !== "string"',
    '|| !body.userId.length || body.userId.length > 256) return refused();',
    "userId = body.userId;",
  ];
  assert.deepEqual(unboundUserReads([{ file: "routes/home-network.ts", lines: approved }]), []);
  const forbidden = [
    "const userId = body.userId;",
    "userId = body.userId; use(userId);",
    "use(body.userId);",
    "userId = body.user;",
    "userId = body.user_id;",
    'userId = c.req.query("userId");',
    'userId = url.searchParams.get("userId");',
  ];
  assert.equal(unboundUserReads([{ file: "routes/home-network.ts", lines: forbidden }]).length, forbidden.length);
  assert.equal(unboundUserReads([{ file: "routes/other.ts", lines: approved }]).length, approved.length);
});
