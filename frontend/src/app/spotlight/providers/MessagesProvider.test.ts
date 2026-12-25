import assert from "node:assert/strict";
import test from "node:test";
import { createMessagesProvider } from "./MessagesProvider";

const MessagesProvider = createMessagesProvider({ botSlugs: ["byte"], userId: "operator" });

test("structured message queries default to exact all-time relevance search", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let requestedInit: RequestInit | undefined;

  globalThis.fetch = async (input, init) => {
    requestedUrl = String(input);
    requestedInit = init;
    return new Response(JSON.stringify({ query: "TASK-658", messages: [], total_count: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await MessagesProvider.search("TASK-658", {
      signal: new AbortController().signal,
      limit: 8,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const url = new URL(requestedUrl, "https://dev.bawthub.com");
  assert.equal(url.pathname, "/api/chat/history/search_all");
  assert.equal(url.searchParams.get("query"), "TASK-658");
  assert.equal(url.searchParams.get("mode"), "trgm");
  assert.equal(url.searchParams.get("sort_by"), "relevance");
  assert.equal(url.searchParams.has("since"), false);
  assert.equal(requestedInit?.method, "POST");
});

test("Recent remains an explicit opt-in", async () => {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";

  globalThis.fetch = async (input) => {
    requestedUrl = String(input);
    return new Response(JSON.stringify({ query: "watchdog", messages: [], total_count: 0 }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    await MessagesProvider.search("watchdog", {
      signal: new AbortController().signal,
      limit: 8,
      matchMode: "fts",
      sortBy: "recent",
      since: 1_700_000_000,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  const url = new URL(requestedUrl, "https://dev.bawthub.com");
  assert.equal(url.searchParams.get("mode"), "fts");
  assert.equal(url.searchParams.get("sort_by"), "recent");
  assert.equal(url.searchParams.get("since"), "1700000000");
});

async function captureSearch(query: string, messages: unknown[] = []) {
  const originalFetch = globalThis.fetch;
  let requestedUrl = "";
  let calls = 0;
  globalThis.fetch = async (input) => {
    calls += 1;
    requestedUrl = String(input);
    return new Response(JSON.stringify({ query, messages, total_count: messages.length }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  try {
    const result = await MessagesProvider.search(query, { signal: new AbortController().signal, limit: 8 });
    return { result, calls, url: requestedUrl ? new URL(requestedUrl, "https://dev.bawthub.com") : undefined };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test("from:/in: tokens become author and in_bot params, stripped from query text", async () => {
  const { url } = await captureSearch("deploy from:byte in:Nova");
  assert.equal(url?.searchParams.get("query"), "deploy");
  assert.equal(url?.searchParams.get("author"), "bot:byte");
  assert.equal(url?.searchParams.get("in_bot"), "nova");

  const me = await captureSearch("from:me");
  assert.equal(me.url?.searchParams.get("query"), "");
  assert.equal(me.url?.searchParams.get("author"), "user:operator");
  assert.equal(me.url?.searchParams.has("in_bot"), false);
});

test("bare empty text never fetches", async () => {
  const { calls, result } = await captureSearch("   from:  ");
  assert.equal(calls, 0);
  assert.deepEqual(result, { results: [], totalCount: 0 });
});

test("an unresolvable from:me throws instead of searching unfiltered", async () => {
  const unbound = createMessagesProvider({ botSlugs: [], userId: null });
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return new Response("{}"); };
  try {
    await assert.rejects(unbound.search("from:me needle", { signal: new AbortController().signal, limit: 8 }), /Select a user/);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls, 0);
});

test("titles come from attributed authors; role never implies You", async () => {
  const row = { role: "user", content: "needle", timestamp: 1, bot_id: "public-fixture", rank: 0 };
  const { result } = await captureSearch("needle", [
    { ...row, id: "a", author_class: "user", author: { display_name: "Operator" } },
    { ...row, id: "b", author_class: "delivery", author: { display_name: "Byte" } },
    { ...row, id: "c", author_class: null, author: { display_name: "Unknown participant" } },
    { ...row, id: "d" },
  ]);
  assert.deepEqual(result.results.map((r) => r.title), ["Operator", "Byte", "Unknown", "Unknown"]);
  assert.equal(result.results[0].href, "/chat/public-fixture?message=a");
  assert.match(result.results[1].copyRef ?? "", /^Message from Byte: .*bot_id="public-fixture", message_id="b"/);
});

test("a dream links to the message it came after", async () => {
  const { result } = await captureSearch("boat", [{
    id: "d1", role: "dream", content: "Had a dream", timestamp: 300, bot_id: "byte", rank: 1, dream_after: "m2",
  }]);
  assert.equal(result.results[0].href, "/chat/byte?message=m2");
  assert.equal(result.results[0].subtitle, "Had a dream");
});
