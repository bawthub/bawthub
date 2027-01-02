// TASK-4766: what each llm-bawt answer means for "was anything deleted?".
import assert from "node:assert/strict";
import { test } from "node:test";
import { createPersonErasureClient, ErasureFailed } from "./personErasure";

function client(answer: () => Response | Promise<Response>) {
  const sent: { url: string; method?: string; body?: unknown; auth: string | null }[] = [];
  const erasure = createPersonErasureClient({
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      sent.push({
        url: String(input), method: init?.method, auth: new Headers(init?.headers).get("authorization"),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return answer();
    }) as typeof fetch,
    baseUrl: async () => "http://llm.example.test",
    token: () => "service",
  });
  return { erasure, sent };
}

test("erases with the service token and the files to keep", async () => {
  const { erasure, sent } = client(() => Response.json({ erased: true }));
  await erasure.erase("a.b c", ["ma_1"]);
  assert.deepEqual(sent, [{
    url: "http://llm.example.test/v1/people/a.b%20c/erase", method: "POST", auth: "Bearer service", body: { keep_assets: ["ma_1"] },
  }]);
});

test("only an answer that proves nothing ran says so", async () => {
  const detail = (status: number, code: string, message = "") => () => Response.json({ detail: { code, message } }, { status });
  const cases: [string, () => Response | Promise<Response>, string, boolean, string?][] = [
    ["refused", detail(409, "busy", "A bot is busy."), "erase_refused", false, "A bot is busy."],
    ["not available", detail(503, "unavailable"), "erase_unreachable", false],
    ["an older llm-bawt", () => Response.json({ detail: "Not Found" }, { status: 404 }), "erase_unsupported", false],
    ["refused token", () => Response.json({ detail: "no" }, { status: 401 }), "service_token_rejected", false],
    ["stopped partway", detail(500, "incomplete"), "erase_incomplete", true],
    ["crashed", () => new Response("Internal Server Error", { status: 500 }), "erase_bad_response", true],
    ["no answer", () => Promise.reject(new TypeError("fetch failed")), "erase_unreachable", true],
    ["a proxy gave up", () => new Response("<html>", { status: 502 }), "erase_unreachable", true],
    ["an empty success", () => Response.json({}), "erase_incomplete", true],
  ];
  for (const [name, answer, code, began, reason] of cases) {
    await assert.rejects(client(answer).erasure.erase("sam", []), (err: ErasureFailed) => {
      assert.deepEqual([err.code, err.began, err.reason || undefined], [code, began, reason], name);
      return true;
    });
  }
});

test("disconnecting something that isn't there is fine; a failure stops the deletion", async () => {
  assert.equal(await client(() => Response.json({ disconnected: true })).erasure.disconnect("email"), true);
  assert.equal(await client(() => Response.json({ detail: "Not Found" }, { status: 404 })).erasure.disconnect("email"), false);
  await assert.rejects(client(() => Response.json({ detail: "x" }, { status: 500 })).erasure.disconnect("email"), /email: HTTP 500/);
});
