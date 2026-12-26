import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient } from "@tanstack/react-query";
import {
  flushToolChipColorSave,
  queueToolChipColorSave,
  TOOL_CHIP_COLORS_QUERY_KEY,
  type ToolLook,
} from "./useToolChipColors";

test("a save left in flight by a previous page visit never overwrites a newer edit (TASK-1999)", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const puts: string[] = [];
  const responders: Array<() => void> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const body = String(init?.body);
    puts.push(body);
    await new Promise<void>((resolve) => responders.push(resolve));
    return new Response(body, { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try {
    // Visit 1: edit A, leave the page (unmount flushes); its PUT stays in flight.
    queueToolChipColorSave(client, { tasks: { text: "#111111" } }, 60_000);
    const first = flushToolChipColorSave(client);
    await new Promise((r) => setImmediate(r));
    assert.equal(puts.length, 1);

    // Visit 2: edit B while A has not answered yet.
    queueToolChipColorSave(client, { tasks: { text: "#222222" } }, 60_000);
    const second = flushToolChipColorSave(client);

    responders.shift()!();
    await first;
    assert.deepEqual(client.getQueryData<ToolLook>(TOOL_CHIP_COLORS_QUERY_KEY)?.colors, { tasks: { text: "#222222" } }, "A's late response must not repaint over B");

    // B's PUT is sent only after A's, so the DB also ends at B.
    await new Promise((r) => setImmediate(r));
    assert.equal(puts.length, 2);
    assert.match(puts[1], /#222222/);
    responders.shift()!();
    await second;
    assert.deepEqual(client.getQueryData<ToolLook>(TOOL_CHIP_COLORS_QUERY_KEY)?.colors, { tasks: { text: "#222222" } });
  } finally {
    globalThis.fetch = originalFetch;
    client.clear();
  }
});

test("a save sends only the changed families, and a failed one rides along with the next (TASK-4161)", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData<ToolLook>(TOOL_CHIP_COLORS_QUERY_KEY, { colors: { ops: { text: "#aaaaaa" }, read: { text: "#bbbbbb" } }, outline: true });
  const sent: unknown[] = [];
  const answers: Array<(status: number) => void> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)).colors);
    const status = await new Promise<number>((resolve) => answers.push(resolve));
    return new Response(JSON.stringify({ colors: { shell: { text: "#cccccc" } } }), { status });
  }) as typeof fetch;
  const tick = () => new Promise((r) => setImmediate(r));
  try {
    queueToolChipColorSave(client, { ops: { text: "#aaaaaa" }, read: { text: "#bbbbbb" }, tasks: { text: "#111111" } }, 60_000);
    const first = flushToolChipColorSave(client);
    await tick();
    assert.deepEqual(sent[0], { tasks: { text: "#111111" } });
    queueToolChipColorSave(client, { ops: { text: "#aaaaaa" }, tasks: { text: "#111111" } }, 60_000);
    answers.shift()!(500);
    await first;
    const second = flushToolChipColorSave(client);
    await tick();
    assert.deepEqual(sent[1], { tasks: { text: "#111111" }, read: null });
    answers.shift()!(200);
    await second;
    assert.deepEqual(client.getQueryData<ToolLook>(TOOL_CHIP_COLORS_QUERY_KEY)?.colors, { shell: { text: "#cccccc" } }, "another window's color arrives with the reply");

    queueToolChipColorSave(client, {}, 60_000);
    const third = flushToolChipColorSave(client);
    await tick();
    const reset = sent[2] as Record<string, unknown>;
    assert.equal(reset.ops, null);
    assert.equal(reset.pane, null);
    answers.shift()!(200);
    await third;
  } finally {
    globalThis.fetch = originalFetch;
    client.clear();
  }
});
