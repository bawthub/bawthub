import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "@/lib/apiClient";
import { copiedPrompt, newerRevision, scheduleRequest, schedulesKey, schedulesUrl, type PromptSchedule } from "./api";
import { zonedLocal } from "@/lib/viewerTimeZone";
import { initialTiming, LocalTimeError, resolveTiming, timingSummary, type TimingDraft } from "./timing";

const draft = (overrides: Partial<TimingDraft> = {}): TimingDraft => ({ kind: "once", timezone: "America/New_York", local: "2027-01-15T09:00", interval: "2", unit: "hours", cron: "0 9 * * *", starts: "", ends: "", offsets: {}, ...overrides });
test("every nested request and cache key is explicitly user scoped", () => {
  assert.equal(schedulesUrl("alice +bob", "/id/runs/run/cancel"), "/api/chat/proxy/v1/prompt-schedules/id/runs/run/cancel?user=alice+%2Bbob");
  assert.notDeepEqual(schedulesKey("alice"), schedulesKey("bob"));
});
test("a copied phone call tells the bot it sends an alert, not that it is calling", () => {
  const prompt = "[Call the user asked helper, TASK-12 for: their phone rings as a call from you when your reply ends, and shows it]\n\nPasta [water]";
  assert.equal(copiedPrompt({ prompt, ring: true }), "[Reminder the user asked helper, TASK-12 for: your reply is sent to them as an alert]\n\nPasta [water]");
  assert.equal(copiedPrompt({ prompt: "Write it.", ring: true }), "Write it.");
  assert.equal(copiedPrompt({ prompt, ring: false }), prompt);
});
test("only a save refused because the schedule moved on picks up the newer revision", async () => {
  const original = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => { reads++; return Response.json({ id: "s1", revision: 3 }); };
  try {
    assert.equal(await newerRevision("alice", "s1", 1, new ApiError("Schedule changed", 409, null)), 3);
    assert.equal(await newerRevision("alice", "s1", 3, new ApiError("A run is active", 409, null)), null);
    assert.equal(reads, 2);
    assert.equal(await newerRevision("alice", "s1", 1, new ApiError("Bad time", 422, null)), null);
    assert.equal(await newerRevision("alice", "s1", 1, new Error("offline")), null);
    assert.equal(reads, 2, "other failures read nothing");
  } finally { globalThis.fetch = original; }
});
test("one-time local input is resolved by server, never browser timezone", async () => {
  const original = globalThis.fetch;
  const requests: { url: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = async (url, init) => { requests.push({ url: String(url), body: JSON.parse(String(init?.body)) }); return Response.json({ utc: "2027-01-15T14:00:00Z" }); };
  try {
    const timing = await resolveTiming(draft(), "alice", new AbortController().signal);
    assert.equal(timing.once_at, "2027-01-15T14:00:00Z");
    assert.deepEqual(requests[0].body, { local: "2027-01-15T09:00", timezone: "America/New_York" });
    assert.match(requests[0].url, /resolve-local\?user=alice$/);
  } finally { globalThis.fetch = original; }
});
test("interval duration and anchor remain independent of browser local time", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ utc: "2027-01-15T14:00:00Z" });
  try {
    const timing = await resolveTiming(draft({ kind: "interval", interval: "2", unit: "days" }), "alice", new AbortController().signal);
    assert.equal(timing.interval_seconds, 172800);
    assert.equal(timing.anchor_at, "2027-01-15T14:00:00Z");
    assert.equal(timing.once_at, undefined);
    await assert.rejects(() => resolveTiming(draft({ kind: "interval", interval: "0" }), "alice", new AbortController().signal), /positive whole/);
  } finally { globalThis.fetch = original; }
});
test("ambiguous local errors stay actionable and offsets are submitted explicitly", async () => {
  const original = globalThis.fetch;
  let submitted: Record<string, unknown> = {};
  globalThis.fetch = async (_url, init) => {
    submitted = JSON.parse(String(init?.body));
    return submitted.offset_minutes === -300 ? Response.json({ utc: "2026-11-01T06:30:00Z" }) : Response.json({ detail: { message: "Ambiguous time", offset_choices: [-240, -300] } }, { status: 422 });
  };
  try {
    await assert.rejects(() => resolveTiming(draft({ local: "2026-11-01T01:30" }), "alice", new AbortController().signal), (error: unknown) => error instanceof LocalTimeError && error.field === "local" && error.message === "Ambiguous time");
    const timing = await resolveTiming(draft({ local: "2026-11-01T01:30", offsets: { local: "-300" } }), "alice", new AbortController().signal);
    assert.equal(timing.once_at, "2026-11-01T06:30:00Z");
    assert.equal(submitted.offset_minutes, -300);
  } finally { globalThis.fetch = original; }
});
test("editing retains the stored timezone and fold offset", () => {
  assert.equal(zonedLocal("2026-11-01T06:30:00Z", "America/New_York"), "2026-11-01T01:30");
  const state = initialTiming({ timing: { kind: "once", timezone: "America/New_York", once_at: "2026-11-01T06:30:00Z" } } as PromptSchedule);
  assert.equal(state.offsets.local, "-300");
});
test("cron passes five Unix fields and bounds to authoritative server without client parsing", async () => {
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ utc: "2027-01-15T14:00:00Z" }); };
  try {
    const timing = await resolveTiming(draft({ kind: "cron", cron: "0 9 1 * 0,7", ends: "2027-01-15T09:00" }), "alice", new AbortController().signal);
    assert.equal(timing.cron_expression, "0 9 1 * 0,7");
    assert.equal(timing.ends_at, "2027-01-15T14:00:00Z");
    assert.equal(calls, 1);
  } finally { globalThis.fetch = original; }
});
test("how often a schedule runs reads as words", () => {
  const cron = (cron_expression: string) => timingSummary({ kind: "cron", timezone: "America/New_York", cron_expression });
  const every = (interval_seconds: number) => timingSummary({ kind: "interval", timezone: "America/New_York", interval_seconds });
  assert.deepEqual(["58 23 * * *", "0 7 * * 1-5", "5 0 * * 0", "30 12 * * 7", "0 9 * * FRI"].map(cron),
    ["Every day at 11:58 PM", "Every weekday at 7:00 AM", "Every Sunday at 12:05 AM", "Every Sunday at 12:30 PM", "Every Friday at 9:00 AM"]);
  assert.deepEqual(["0 9 * * 1,3", "0 9 * * FRI,MON,WED", "0 9 * * 0,6", "0 9 * * 1-5", "0 9 * * 1,2,3,4,5", "0 9 * * 0-6", "0 9 * * 1-7", "0 9 * * 0-2", "0 9 * * SAT-SUN", "0 9 * * 5-7"].map(cron),
    ["Mondays and Wednesdays", "Mondays, Wednesdays and Fridays", "Saturdays and Sundays", "Every weekday", "Every weekday", "Every day", "Every day", "Mondays, Tuesdays and Sundays", "Saturdays and Sundays", "Fridays, Saturdays and Sundays"].map((days) => `${days} at 9:00 AM`));
  const raw = ["0 9 1 * *", "*/15 * * * *", "0 9 * * 1-5/2", "0 9 * * 5-1", "0 9 * * 1,8", "0 9 * * 1,", "0 9 * * *,1"];
  assert.deepEqual(raw.map(cron), raw);
  assert.deepEqual([86400, 172800, 3600, 7200, 1800, 90].map(every),
    ["Every day", "Every 2 days", "Every hour", "Every 2 hours", "Every 30 minutes", "Every 90 seconds"]);
});
test("API failures never become accepted results and empty owners fail closed", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ detail: "Stale revision" }, { status: 409 });
  try {
    await assert.rejects(() => scheduleRequest("alice", "/id"), /Stale revision/);
    await assert.rejects(() => scheduleRequest("", "/id"), /Select a user/);
  } finally { globalThis.fetch = original; }
});
