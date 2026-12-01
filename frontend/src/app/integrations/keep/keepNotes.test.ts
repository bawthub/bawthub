import assert from "node:assert/strict";
import test from "node:test";
import { rowsToItems } from "./KeepNoteEditor";
import { keepApi } from "../api";

test("editor rows map to Keep's single nesting level and drop blanks", () => {
  const items = rowsToItems([
    { text: " milk ", checked: false, indent: false },
    { text: "", checked: false, indent: false },
    { text: "baking", checked: false, indent: false },
    { text: "flour", checked: true, indent: true },
    { text: "orphan-first", checked: false, indent: true },
  ]);
  assert.deepEqual(items, [
    { text: "milk", checked: false, children: [] },
    { text: "baking", checked: false, children: [{ text: "flour", checked: true, children: [] }, { text: "orphan-first", checked: false, children: [] }] },
  ]);
  assert.deepEqual(rowsToItems([{ text: "x", checked: false, indent: true }]), [{ text: "x", checked: false, children: [] }]);
});

test("Keep notes client targets the dedicated /keep routes", async (t) => {
  const calls: Array<{ url: string; method?: string; body?: string }> = [];
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method, body: init?.body as string | undefined });
    return Response.json({ notes: [], note: {} });
  });
  await keepApi.list("google-keep", true);
  await keepApi.create("google-keep", { title: "T", items: [] });
  await keepApi.unshare("google-keep", "abc", ["notes/abc/permissions/p"]);
  await keepApi.remove("google-keep", "abc");
  assert.equal(calls[0].url, "/api/chat/proxy/v1/integrations/google-keep/keep/notes?trashed=true");
  assert.equal(calls[1].method, "POST");
  assert.equal(calls[2].url, "/api/chat/proxy/v1/integrations/google-keep/keep/notes/abc/permissions/remove");
  assert.equal(calls[3].method, "DELETE");
  assert.match(keepApi.attachmentUrl("google-keep", "abc", "a1", "image/png"), /attachments\/a1\?mime_type=image%2Fpng$/);
});
