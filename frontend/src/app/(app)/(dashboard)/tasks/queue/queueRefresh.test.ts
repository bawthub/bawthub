import { strict as assert } from "node:assert";
import { test } from "node:test";
import { installLiveRefresh, STATE_CHANGED_WINDOW_EVENT } from "@/app/notifications/liveRefresh";
import { QUEUE_REFRESH } from "./queueRefresh";

const win = new EventTarget();
(globalThis as { window?: unknown }).window = win;
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/* TASK-1308 C0b review: a turn starting must refresh "Open turn", not only a
   delivery event. Drives the page's real refresh options. */
for (const fire of [
  () => win.dispatchEvent(new Event("app:turn-announced")),
  () => win.dispatchEvent(new Event("app:turn-start")),
  () => win.dispatchEvent(new Event("app:turn-complete")),
  () => win.dispatchEvent(new Event("app:inter-bot-delivery")),
  () => win.dispatchEvent(new CustomEvent(STATE_CHANGED_WINDOW_EVENT, { detail: { topics: ["deliveries"] } })),
]) {
  test(`queue page refreshes on ${fire.toString().match(/"([^"]+)"|topics: \[("\w+")\]/)?.[0]}`, async () => {
    let n = 0;
    const handle = installLiveRefresh(() => { n += 1; }, { ...QUEUE_REFRESH, delayMs: 1 }, { win, isVisible: () => true });
    fire();
    await tick();
    handle.dispose();
    assert.equal(n, 1);
  });
}

test("queue page ignores unrelated state topics", async () => {
  let n = 0;
  const handle = installLiveRefresh(() => { n += 1; }, { ...QUEUE_REFRESH, delayMs: 1 }, { win, isVisible: () => true });
  win.dispatchEvent(new CustomEvent(STATE_CHANGED_WINDOW_EVENT, { detail: { topics: ["media"] } }));
  await tick();
  handle.dispose();
  assert.equal(n, 0);
});
