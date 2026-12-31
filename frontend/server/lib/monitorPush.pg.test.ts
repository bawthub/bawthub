// TASK-4894: phone notifications for outages against the real migrations, with
// a stubbed push. Uses pgTestDatabase.ts: set TENANT_PG_TEST_URL to a THROWAWAY
// cluster; skipped otherwise.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "./pgTestDatabase";
import type { HealthCheckResult } from "@/lib/systemHealth";
import type { PushMessage } from "./webPush";

let db: PgTestDatabase | undefined;
let monitor: typeof import("./monitorPush");

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("t4894mp");
  process.env.DATABASE_URL = db.url;
  monitor = await import("./monitorPush");
});

after(async () => {
  if (skip) return;
  const { prisma } = await import("./prisma");
  await prisma.$disconnect();
  await db?.close();
});

beforeEach(async () => {
  if (!skip) await db!.raw.query(`DELETE FROM "MonitorEpisode"`);
});

const START = Date.parse("2026-01-05T12:00:00Z");
const at = (minutes: number) => () => new Date(START + minutes * 60_000);

const check = (slug: string, status: HealthCheckResult["status"], extra: Partial<HealthCheckResult> = {}): HealthCheckResult => ({
  id: slug, slug, name: slug === "voice.pipeline" ? "Voice pipeline" : "TTS", group: "Voice", kind: "service", critical: true,
  status, reason: status === "ok" ? null : "unhealthy", latencyMs: 1, since: null, ...extra,
});

const open = (slug: string, minutes = 0) => db!.raw.query(
  `INSERT INTO "MonitorEpisode" (id, slug, "openSlug", "openedAt") VALUES ($1, $1, $1, $2)`, [slug, at(minutes)().toISOString().slice(0, -1)]);
const close = (slug: string, minutes: number) => db!.raw.query(
  `UPDATE "MonitorEpisode" SET "openSlug" = NULL, "closedAt" = $2 WHERE slug = $1`, [slug, at(minutes)().toISOString().slice(0, -1)]);

function phone(...outcomes: ("ok" | "failed" | "throws")[]) {
  const sent: PushMessage[] = [];
  return {
    sent,
    deps: {
      recipients: async () => ["user-1"],
      push: async (_users: string[], message: PushMessage) => {
        sent.push(message);
        const outcome = outcomes.shift() ?? "ok";
        if (outcome === "throws") throw new Error("no key");
        return outcome === "ok" ? { sent: 1, failed: 0 } : { sent: 0, failed: 1 };
      },
    },
  };
}

test("one notification for checks that fail together, and one when all are back", { skip }, async () => {
  const p = phone();
  const run = (minutes: number, tts: HealthCheckResult["status"], pipeline: HealthCheckResult["status"]) =>
    monitor.sendMonitorPushes([check("voice.tts", tts), check("voice.pipeline", pipeline)], { ...p.deps, now: at(minutes) });
  await open("voice.tts");
  await open("voice.pipeline", 2);
  await run(2, "down", "down");
  assert.equal(p.sent.length, 0, "a restart-length outage stays quiet");
  await run(3, "down", "down");
  await run(4, "down", "down");
  await run(6, "down", "down");
  assert.deepEqual(p.sent.map((m) => [m.title, m.body, m.url, m.urgency]), [["Voice is down", "The voice service isn't answering.", "/ops/system", "high"]]);
  await close("voice.tts", 20);
  await run(20, "ok", "down");
  assert.equal(p.sent.length, 1, "still down in part");
  await close("voice.pipeline", 30);
  await run(30, "ok", "ok");
  await run(31, "ok", "ok");
  assert.deepEqual(p.sent.slice(1).map((m) => [m.title, m.body, m.tag]), [["Voice is back up", "It was down for 30 minutes.", p.sent[0].tag]]);
});

test("several checks due at once are named by their group", { skip }, async () => {
  const p = phone();
  await open("voice.tts");
  await open("voice.pipeline");
  await monitor.sendMonitorPushes([check("voice.tts", "down"), check("voice.pipeline", "down")], { ...p.deps, now: at(5) });
  assert.deepEqual(p.sent.map((m) => m.title), ["Voice is down"]);
});

const STUCK = "Speaking has stopped: the voice engine answers but makes no sound";
/** The pipeline check as the monitor reads it from the voice backend. */
const pipeline = (...down: string[]) => check("voice.pipeline", "down", {
  kind: "http", reason: down.join(", "),
  children: ["stt", "llm", "tts"].map((name) => ({ name, status: down.includes(name) ? "down" as const : "ok" as const, reason: down.includes(name) ? STUCK : null })),
});
const SPEAKING = "Speaking has stopped: the voice engine isn't making any sound.";
const LISTENING = "Listening has stopped: the speech engine isn't processing audio.";

for (const [what, checks, title, body] of [
  ["a stuck speaking engine", [pipeline("tts")], "Voice pipeline is down", SPEAKING],
  ["both engines", [pipeline("tts", "stt")], "Voice pipeline is down", `${LISTENING} ${SPEAKING}`],
  ["a grouped outage, service first", [check("voice.tts", "down", { reason: "healthcheck unhealthy" }), pipeline("tts")], "Voice is down", SPEAKING],
  ["a service on its own", [check("voice.tts", "down", { reason: "healthcheck unhealthy" })], "TTS is down", "The service that reads replies aloud failed its health check."],
] as const) {
  test(`the notification says what stopped: ${what}`, { skip }, async () => {
    const p = phone();
    for (const c of checks) await open(c.slug);
    await monitor.sendMonitorPushes([...checks], { ...p.deps, now: at(5) });
    assert.deepEqual(p.sent.map((m) => [m.title, m.body]), [[title, body]]);
  });
}

test("nothing for a recovering, muted, minor or provider check, and no recovery for an outage nobody heard of", { skip }, async () => {
  const p = phone();
  await open("voice.tts");
  for (const quiet of [check("voice.tts", "ok"), check("voice.tts", "down", { muted: true }), check("voice.tts", "down", { critical: false }), check("voice.tts", "down", { kind: "provider" })]) {
    await monitor.sendMonitorPushes([quiet], { ...p.deps, now: at(10) });
  }
  await close("voice.tts", 11);
  await monitor.sendMonitorPushes([check("voice.tts", "ok")], { ...p.deps, now: at(11) });
  assert.equal(p.sent.length, 0);
});

test("a notification that got nowhere is tried again on the next run", { skip }, async () => {
  const p = phone("throws", "failed", "ok");
  await open("voice.tts");
  for (const minutes of [5, 6, 7, 8]) await monitor.sendMonitorPushes([check("voice.tts", "down")], { ...p.deps, now: at(minutes) });
  assert.equal(p.sent.length, 3);
});

test("an address in an admin's own check never reaches the phone", { skip }, async () => {
  const p = phone();
  await open("my.site");
  await monitor.sendMonitorPushes([check("my.site", "down", { kind: "http", reason: "HTTP 503 from http://10.0.0.9:1234/secret" })], { ...p.deps, now: at(5) });
  assert.equal(p.sent[0].body, "HTTP 503");
});
