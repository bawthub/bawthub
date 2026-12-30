// TASK-4335: each Home panel says its own failure, so none raises "Server error" too.
import { mountTest } from "@/lib/testing/mountTest";
import assert from "node:assert/strict";
import test from "node:test";
import { act, type ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { isFailureShownByCaller } from "@/lib/backgroundRequest";
import HomeLookAt from "./HomeLookAt";
import HomeTaskActivity from "./HomeTaskActivity";
import QuotaSummary from "./tools/_components/QuotaSummary";

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
const LINE = { id: "1", text: "Try the new menu", link: null, setBy: "ada", setAt: "2026-01-01T00:00:00Z", dismissedAt: null };

const panels: [name: string, panel: ReactElement, path: RegExp, says: RegExp, press?: RegExp][] = [
  ["Look at", <HomeLookAt key="look" />, /look-at\/1\/dismiss/, /Couldn't save\. Try again\./, /looked at/i],
  ["Task activity", <HomeTaskActivity key="tasks" />, /api\/tasks\/home/, /Task activity is unavailable/],
  ["Quotas", <QuotaSummary key="quota" />, /v1\/usage/, /Usage request failed \(500\)/],
];
for (const [name, panel, path, says, press] of panels) test(`${name} shows its own failure and marks the request`, async (t) => {
  const marks: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    if (path.test(String(input))) {
      marks.push(isFailureShownByCaller(input, init));
      return Response.json({ detail: "It broke" }, { status: 500 });
    }
    return Response.json(String(input).includes("look-at") ? { at: 1, items: [LINE] } : { data: [] });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.after(() => client.clear());
  const { host } = await mountTest(<QueryClientProvider client={client}><MemoryRouter>{panel}</MemoryRouter></QueryClientProvider>);
  await settle();
  if (press) {
    const button = [...host.querySelectorAll("button")].find((b) => press.test(b.getAttribute("aria-label") ?? ""));
    assert.ok(button, "no button to press");
    await act(async () => button.click());
    await settle();
  }
  assert.deepEqual(marks, [true]);
  assert.match(host.textContent ?? "", says);
});
