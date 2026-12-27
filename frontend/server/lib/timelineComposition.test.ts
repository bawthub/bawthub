import assert from "node:assert/strict";
import { test } from "node:test";
import type { TaskStatus } from "@prisma/client";
import { composeTimeline, timelineDetail, TimelineInputError, type TimelineDependencies } from "./timelineComposition";

const SESSION = "74e8900e-bada-4c4b-944f-06d54d970a49";
const bot = "test-bot";
const user = "test-user";
const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function fixture(n: number, missing = false) {
  const sessions = Array.from({ length: n }, (_, i) => ({
    id: `assoc-${i}`, sessionId: SESSION,
    task: { shortId: `TASK-${i}`, title: `A task ${i}`, status: "REVIEW" as TaskStatus, updatedAt: new Date("2026-10-06T10:00:00Z") },
  }));
  const turns = sessions.map((s, i) => ({ taskSessionId: s.id, triggerMessageId: id(i) }));
  const index = {
    bot_id: bot, user_id: user, session_id: null, tz: "America/New_York",
    from_utc: 10, to_utc: 60, version: "messages-v1",
    coverage: { from_date: "2026-10-01", to_date: "2026-10-01", mode: "recent", segments_complete: true,
      overview: [], overview_has_older: false, older_month: null },
    sessions: [{ id: SESSION, title: "Thread", label_source: "title", first_message_id: id(0),
      first_ts: 20, last_ts: 40, message_count: 9, status: "active" }],
    days: [{ date: "2026-10-01", first_message_id: id(0), first_ts: 20, last_ts: 40,
      message_count: 9, user_prompt_count: 5, session_ids: [SESSION], segments: [{
        session_id: SESSION, first_message_id: id(0), first_ts: 20, last_ts: 40,
        message_count: 9, user_prompt_count: 5,
      }] }],
  };
  let calls = 0;
  let associationReads = 0;
  const dependencies: TimelineDependencies = {
    llmBaseUrl: async () => "http://llm.test",
    fetchImpl: (async (url: string | URL | Request) => {
      calls++;
      const response = String(url).includes("/anchors")
        ? { anchors: turns.slice(0, missing ? -1 : undefined).map((t) => ({ id: t.triggerMessageId, session_id: SESSION, ts: 30 })) }
        : index;
      return new Response(JSON.stringify(response), { status: 200 });
    }) as typeof fetch,
    associations: (async () => { associationReads++; return { sessions, turns }; }) as TimelineDependencies["associations"],
    request: null,
  };
  return { index, sessions, turns, dependencies, counts: () => ({ calls, associationReads }) };
}

test("one index + one anchor batch, constant at 10 and 1000 links", async () => {
  for (const count of [10, 1000]) {
    const f = fixture(count);
    const result = await composeTimeline(user, bot, null, "America/New_York", "recent", null, null, f.dependencies);
    assert.deepEqual(f.counts(), { calls: 2, associationReads: 1 });
    assert.equal(result.days[0].segments[0].task_refs?.length, count);
    assert.equal(result.days[0].segments[0].task_anchors?.length, count);
    assert.equal(Object.keys(result.tasks).length, count);
  }
});

test("composition forwards clock and detail bounds without another data call", async () => {
  const f = fixture(0);
  const urls: URL[] = [];
  const fetchImpl = (async (url) => {
    urls.push(new URL(String(url)));
    return new Response(JSON.stringify(String(url).includes("/prompts")
      ? { user_id: user, bot_id: bot, session_id: SESSION, prompts: [], truncated: false } : f.index));
  }) as typeof fetch;
  await composeTimeline(user, bot, null, "UTC", "custom", "2026-10-01", "2026-10-02",
    { ...f.dependencies, fetchImpl }, null, { fromTime: "09:15", toTime: "17:30" });
  assert.equal(urls.length, 1);
  assert.equal(urls[0].searchParams.get("from_time"), "09:15");
  assert.equal(urls[0].searchParams.get("to_time"), "17:30");
  await timelineDetail(user, bot, SESSION, "UTC", "2026-10-01", { ...f.dependencies, fetchImpl }, { from_utc: 10, to_utc: 60 });
  assert.equal(urls.length, 2);
  assert.equal(urls[1].searchParams.get("from_utc"), "10");
  assert.equal(urls[1].searchParams.get("to_utc"), "60");
  await composeTimeline(user, bot, null, "UTC", "custom", null, null,
    { ...f.dependencies, fetchImpl }, null, {}, { before_date: "2026-10-02", from_utc: 10.125, to_utc: 60.5 });
  assert.equal(urls.length, 3);
  assert.equal(urls[2].searchParams.get("before_date"), "2026-10-02");
  assert.equal(urls[2].searchParams.get("from_utc"), "10.125");
  assert.equal(urls[2].searchParams.get("to_utc"), "60.5");
});

test("invalid DST clocks surface an input error instead of a server failure", async () => {
  const f = fixture(0);
  const fetchImpl = (async () => new Response(JSON.stringify({ detail: "Timeline clock does not exist in viewer timezone" }), { status: 400 })) as typeof fetch;
  await assert.rejects(composeTimeline(user, bot, null, "UTC", "custom", "2026-10-01", "2026-10-02",
    { ...f.dependencies, fetchImpl }), (error: unknown) => error instanceof TimelineInputError && /does not exist/.test(error.message));
});

test("task-only title/status edits change revision, not message counts", async () => {
  const f = fixture(2);
  const first = await composeTimeline(user, bot, null, "America/New_York", "recent", null, null, f.dependencies);
  f.sessions[0].task.title = "Renamed";
  f.sessions[0].task.status = "COMPLETED";
  const second = await composeTimeline(user, bot, null, "America/New_York", "recent", null, null, f.dependencies);
  assert.notEqual(first.version, second.version);
  assert.equal(second.tasks["TASK-0"].title, "Renamed");
});

test("missing anchor remains unavailable; task never jumps to an unrelated turn", async () => {
  const f = fixture(2, true);
  const result = await composeTimeline(user, bot, null, "America/New_York", "recent", null, null, f.dependencies);
  assert.deepEqual(result.session_links[SESSION].unavailable, ["TASK-1"]);
  assert.deepEqual(result.days[0].segments[0].task_refs, ["TASK-0"]);
});

test("foreign index scope fails closed before association lookup", async () => {
  const f = fixture(1);
  f.index.user_id = "somebody-else";
  await assert.rejects(() => composeTimeline(user, bot, null, "America/New_York", "recent", null, null, f.dependencies), /owner scope/);
  assert.deepEqual(f.counts(), { calls: 1, associationReads: 0 });
});

test("day briefs reuse one scoped detail call and preserve source coverage without task reads", async () => {
  const f = fixture(0);
  const calls: URL[] = [];
  const summaries = [{ id: "stored", session_id: SESSION, excerpt: "Existing prose",
    source_start_utc: null, source_end_utc: null, source_message_count: 3,
    coverage: "conversation", truncated: false }];
  const fetchImpl = (async (input) => {
    const url = new URL(String(input)); calls.push(url);
    return new Response(JSON.stringify({ user_id: user, bot_id: bot, session_id: null,
      prompts: [], truncated: false, summaries, summaries_truncated: true }));
  }) as typeof fetch;
  const result = await timelineDetail(user, bot, null, "America/New_York", "2026-11-01",
    { ...f.dependencies, fetchImpl }, { from_utc: 10, to_utc: 20 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].searchParams.has("session_id"), false);
  assert.equal(calls[0].searchParams.get("include_summaries"), "true");
  assert.equal(calls[0].searchParams.get("date"), "2026-11-01");
  assert.equal(calls[0].searchParams.get("user_id"), user);
  assert.deepEqual(result.summaries, summaries);
  assert.equal(result.summaries_truncated, true);
  assert.deepEqual(f.counts(), { calls: 0, associationReads: 0 });
});

test("detail rejects a foreign owner or unrequested conversation, including day-wide reads", async () => {
  for (const scope of [{ user_id: "foreign", session_id: null }, { user_id: user, session_id: SESSION }]) {
    await assert.rejects(timelineDetail(user, bot, null, "UTC", "2026-11-01", {
      llmBaseUrl: async () => "http://llm.test",
      fetchImpl: (async () => new Response(JSON.stringify({ ...scope, bot_id: bot, prompts: [], truncated: false }))) as typeof fetch,
    }), /owner scope mismatch/);
  }
});
