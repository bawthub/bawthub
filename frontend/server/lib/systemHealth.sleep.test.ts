import assert from "node:assert/strict";
import test from "node:test";

import type { HealthCheckDefinition, HealthCheckResult } from "@/lib/systemHealth";
import { validateHealthCheckInput } from "@/lib/systemHealth";
import { applySleepReports, DEFAULT_HEALTH_CHECKS, evaluateHttp, sleepReporter, trackSince } from "./systemHealth";

/** TASK-2327: Moshi TTS asleep on purpose (TASK-1678 idle sleep) is not an outage. */

const pipelineBody = (tts: Record<string, unknown>) => ({
  tts_up: tts.status === "ok" && !tts.asleep, stt_up: true, llm_up: true, tts_power: tts.asleep ? "asleep" : "awake",
  ok: tts.status !== "down", realtime_ready: true,
  checks: [{ name: "stt", status: "ok", reason: null, asleep: false }, { name: "llm", status: "ok", reason: null, asleep: false }, { name: "tts", ...tts }],
});
const ASLEEP = { status: "ok", reason: "Asleep; wakes on next use", asleep: true };
const AWAKE = { status: "ok", reason: null, asleep: false };
const DOWN_AWAKE = { status: "down", reason: "TTS not responding while awake", asleep: false };

const result = (slug: string, overrides: Partial<HealthCheckResult>): HealthCheckResult => ({
  id: null, slug, name: slug, group: "Voice", kind: "service", critical: true,
  status: "ok", reason: null, latencyMs: 1, since: null, ...overrides,
});
const pipeline = (body: unknown) => result("voice.pipeline", { kind: "http", ...evaluateHttp(200, body, {}) });
const ttsExited = () => result("voice.tts", { status: "down", reason: "container exited" });
const ttsRunning = () => result("voice.tts", { status: "ok", reason: null });

const definition = (slug: string, overrides: Partial<HealthCheckDefinition> = {}): HealthCheckDefinition => {
  const seed = DEFAULT_HEALTH_CHECKS.find((s) => s.slug === slug)!;
  return { id: slug, slug, name: seed.name, group: seed.group, kind: seed.kind, target: seed.target,
    config: seed.config ?? {}, enabled: true, critical: seed.critical, position: 0, ...overrides };
};

test("the voice pipeline body's own verdict: asleep TTS is a healthy component, not a false flag", () => {
  const verdict = evaluateHttp(200, pipelineBody(ASLEEP), {});
  assert.equal(verdict.status, "ok");
  const tts = verdict.children?.find((c) => c.name === "tts");
  assert.equal(tts?.status, "ok");
  assert.equal(tts?.asleep, true);
});

test("asleep: the exited TTS container reads asleep, not Down, and nothing needs attention", () => {
  const defs = [definition("voice.pipeline"), definition("voice.tts")];
  const [p, tts] = applySleepReports([pipeline(pipelineBody(ASLEEP)), ttsExited()], defs);
  assert.equal(p.status, "ok");
  assert.equal(tts.status, "ok");
  assert.equal(tts.asleep, true);
  assert.equal(tts.reason, "Asleep; wakes on next use");
});

test("awake: a running TTS stays a plain OK row", () => {
  const defs = [definition("voice.pipeline"), definition("voice.tts")];
  const [, tts] = applySleepReports([pipeline(pipelineBody(AWAKE)), ttsRunning()], defs);
  assert.equal(tts.status, "ok");
  assert.equal(tts.asleep, undefined);
});

test("stopped by hand while awake: TTS and the pipeline still alert", () => {
  const defs = [definition("voice.pipeline"), definition("voice.tts")];
  const [p, tts] = applySleepReports([pipeline(pipelineBody(DOWN_AWAKE)), ttsExited()], defs);
  assert.equal(p.status, "down");
  assert.equal(tts.status, "down");
  assert.equal(tts.reason, "container exited");
});

test("a failed wake still alerts", () => {
  const defs = [definition("voice.pipeline"), definition("voice.tts")];
  const failed = { status: "down", reason: "TTS could not wake: wake failed (http_502)", asleep: false };
  const [p, tts] = applySleepReports([pipeline(pipelineBody(failed)), ttsExited()], defs);
  assert.equal(p.status, "down");
  assert.equal(tts.status, "down");
});

test("no sleep report (pipeline unreachable or old backend): the TTS row keeps its own verdict", () => {
  const defs = [definition("voice.pipeline"), definition("voice.tts")];
  const unreachable = result("voice.pipeline", { kind: "http", status: "down", reason: "unreachable (ECONNREFUSED)" });
  assert.equal(applySleepReports([unreachable, ttsExited()], defs)[1].status, "down");
  const oldBody = { tts_up: false, stt_up: true, llm_up: true, tts_power: "asleep", ok: false };
  assert.equal(applySleepReports([pipeline(oldBody), ttsExited()], defs)[1].status, "down");
});

test("the sleep link comes from the row's config, inherited by an untouched default row only", () => {
  assert.deepEqual(sleepReporter(definition("voice.tts")), { check: "voice.pipeline", child: "tts" });
  // A row seeded before the link existed (no config) still inherits it while it is the default.
  assert.deepEqual(sleepReporter(definition("voice.tts", { config: {} })), { check: "voice.pipeline", child: "tts" });
  // An operator-retargeted row is left alone.
  assert.equal(sleepReporter(definition("voice.tts", { config: {}, target: "other.tts" })), undefined);
  assert.equal(sleepReporter(definition("voice.stt")), undefined);
});

test("config.sleepReportedBy validates", () => {
  const base = { slug: "x.tts", name: "TTS", group: "Voice", kind: "service", target: "bawthub.tts" };
  const ok = validateHealthCheckInput({ ...base, config: { sleepReportedBy: { check: "voice.pipeline", child: "tts" } } }, false);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual(ok.value.config, { sleepReportedBy: { check: "voice.pipeline", child: "tts" } });
  const bad = validateHealthCheckInput({ ...base, config: { sleepReportedBy: { check: "", child: 3 } } }, false);
  assert.equal(bad.ok, false);
});

test("since: a state first seen at process start is only known to be at least that old", () => {
  const first = trackSince("t2327.a", "down", "2026-11-15T00:02:00.000Z");
  assert.deepEqual(first, { since: "2026-11-15T00:02:00.000Z", sinceAtLeast: true });
  const same = trackSince("t2327.a", "down", "2026-11-15T00:03:00.000Z");
  assert.deepEqual(same, { since: "2026-11-15T00:02:00.000Z", sinceAtLeast: true });
  // A transition this process saw is exact.
  const changed = trackSince("t2327.a", "ok", "2026-11-15T00:04:00.000Z");
  assert.deepEqual(changed, { since: "2026-11-15T00:04:00.000Z", sinceAtLeast: false });
});
