import assert from "node:assert/strict";
import test from "node:test";
import { createSessionsProvider, sessionResult, type SessionHit } from "./SessionsProvider";

const hit: SessionHit = { id: "session-one", bot_id: "sample bot", user_id: "alice", title: "Pocket research", status: "archived", started_at: "2026-10-01T12:00:00Z", ended_at: null, models: "test-model", provider: "", has_predecessor: true, rank: 4 };
const options = () => ({ signal: new AbortController().signal, limit: 6 });

test("results use exact session links, useful context and no raw IDs as titles", () => {
  const result = sessionResult(hit);
  assert.equal(result.href, "/chat/sample%20bot/session-one");
  assert.equal(result.title, "Pocket research");
  assert.equal(result.session?.status, "archived");
  assert.match(result.subtitle!, /test-model.*Continues/);
  assert.match(sessionResult({ ...hit, title: "" }).title, /^Conversation from /);
});

test("labels come from a given name or the full first message, never an auto copy", () => {
  const full = `${"Trace the slow upload path ".repeat(10)}tail-past-the-cut`;
  const auto = sessionResult({ ...hit, title: full.slice(0, 59) + "…", title_source: "auto", first_message_text: full,
    initiated_by: { kind: "bot", id: "gavel" } });
  assert.equal(auto.title, full.trim());
  assert.match(auto.subtitle!, /^from gavel · test-model/);
  const named = sessionResult({ ...hit, title: "Pocket research", title_source: "user", first_message_text: full });
  assert.equal(named.title, "Pocket research");
});

test("search sends explicit owner and facets, uses GET and propagates abort", async (t) => {
  let url: URL | undefined; let init: RequestInit | undefined;
  t.mock.method(globalThis, "fetch", async (input: string, opts: RequestInit) => {
    url = new URL(input, "http://test"); init = opts;
    return Response.json({ sessions: [hit], total_count: 10 });
  });
  const opts = { ...options(), sortBy: "oldest", since: 100 };
  const data = await createSessionsProvider("alice", "archived", "sample bot").search("Pocket", opts);
  assert.equal(url?.searchParams.get("user"), "alice");
  assert.equal(url?.searchParams.get("status"), "archived");
  assert.equal(url?.searchParams.get("bot_id"), "sample bot");
  assert.equal(url?.searchParams.get("since"), "100");
  assert.equal(url?.searchParams.get("sort_by"), "oldest");
  assert.equal(init?.method, undefined);
  assert.equal(init?.signal, opts.signal);
  assert.equal(data.totalCount, 10);
});

test("unselected user never triggers a default-user search", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("must not fetch"); });
  assert.deepEqual(await createSessionsProvider(null).search("anything", options()), { results: [], totalCount: 0 });
  assert.equal(fetch.mock.callCount(), 0);
});

test("empty query supports recent sessions", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({ sessions: [hit], total_count: 1 }));
  const provider = createSessionsProvider("alice");
  assert.equal(provider.searchEmpty, true);
  assert.equal((await provider.search("", options())).results.length, 1);
});

test("provider pages beyond API cap without inventing a capped total", async (t) => {
  const pages: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input, "http://test"); pages.push(url.search);
    const offset = Number(url.searchParams.get("offset"));
    const limit = Number(url.searchParams.get("limit"));
    return Response.json({ sessions: Array.from({ length: limit }, (_, i) => ({ ...hit, id: `session-${offset + i}` })), total_count: 500 });
  });
  const data = await createSessionsProvider("alice").search("Pocket", { ...options(), limit: 226 });
  assert.equal(data.results.length, 226);
  assert.equal(data.totalCount, 500);
  assert.equal(pages.length, 2);
  assert.match(pages[1], /offset=200/);
});

test("wrong-owner, deleted, malformed and failed payloads fail closed", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  for (const session of [{ ...hit, user_id: "bob" }, { ...hit, status: "deleted" }, { ...hit, title: null }]) {
    fetch.mock.mockImplementation(async () => Response.json({ sessions: [session], total_count: 1 }));
    await assert.rejects(createSessionsProvider("alice").search("x", options()));
  }
  fetch.mock.mockImplementation(async () => Response.json({ sessions: [] }));
  await assert.rejects(createSessionsProvider("alice").search("x", options()));
  fetch.mock.mockImplementation(async () => new Response("Unavailable", { status: 503 }));
  await assert.rejects(createSessionsProvider("alice").search("x", options()));
});

test("aborted search never issues a request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch");
  const controller = new AbortController(); controller.abort();
  await assert.rejects(createSessionsProvider("alice").search("x", { signal: controller.signal, limit: 6 }));
  assert.equal(fetch.mock.callCount(), 0);
});
