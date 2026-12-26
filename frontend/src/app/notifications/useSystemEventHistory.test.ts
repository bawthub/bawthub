import assert from "node:assert/strict";
import test from "node:test";
import { catchUpSystemEvents } from "./useSystemEventHistory";
import { MAX_CATCH_UP_PAGES } from "@/lib/notifications/systemEvents";

const ev = (id: number) => ({
  id: String(id), kind: "k", source: "s", summary: "x", tone: "info" as const, user_id: "u", created_at: "2026-10-29T00:00:00Z",
});

function harness(start: string | null, pages: (after: string | null) => { events: ReturnType<typeof ev>[]; has_more: boolean }) {
  let cursor = start;
  const reads: (string | null)[] = [];
  const run = catchUpSystemEvents(
    async (after) => { reads.push(after); return pages(after); },
    () => cursor,
    (_events, last) => { if (last) cursor = last; },
  );
  return { run, reads, cursor: () => cursor };
}

test("hydration without a cursor reads only the newest page (has_more means older)", async () => {
  const h = harness(null, () => ({ events: [ev(801), ev(1000)], has_more: true }));
  await h.run;
  assert.deepEqual(h.reads, [null]);
  assert.equal(h.cursor(), "1000");
});

test("a gap wider than the page cap jumps to the newest page instead of stopping short (TASK-1745 B2)", async () => {
  const h = harness("1", (after) => after === null
    ? { events: [ev(5001), ev(5200)], has_more: true }
    : { events: [ev(Number(after) + 1), ev(Number(after) + 200)], has_more: true });
  await h.run;
  assert.equal(h.reads.length, MAX_CATCH_UP_PAGES + 1);
  assert.equal(h.reads.at(-1), null);
  assert.equal(h.cursor(), "5200");
});

test("catch-up stops when the cursor reaches the end", async () => {
  const h = harness("10", () => ({ events: [ev(11)], has_more: false }));
  await h.run;
  assert.deepEqual(h.reads, ["10"]);
});
