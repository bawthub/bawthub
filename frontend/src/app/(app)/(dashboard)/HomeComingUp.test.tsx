import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { Window } from "happy-dom";
import type { ComingUpItem } from "@/lib/comingUp";
import { useComingUpChanges } from "@/lib/useComingUpChanges";
import { HomeComingUpPanel, useComingUp, type HomeComingUpPanelProps } from "./HomeComingUp";

const API = "/api/chat/proxy/v1/prompt-schedules";
const NOW = Date.parse("2026-12-24T22:00:00Z");
const once = (id: string, hour: number): ComingUpItem => ({
  id, schedule_id: id, title: `Reminder ${id}`, bot_id: "ada", kind: "once", at: `2026-12-25T${String(hour).padStart(2, "0")}:00:00Z`, cron: null, interval_seconds: null,
});
const report: ComingUpItem = { id: "r", title: "Tech report", bot_id: "ada", kind: "report", at: "2026-12-25T14:00:00Z", cadence: "daily", local_time: "07:00", timezone: "America/Denver" };
const missed: ComingUpItem = { id: "m", schedule_id: "late", run_id: "run 1", title: "Stretch", bot_id: "ada", kind: "missed", at: "2026-12-24T14:00:00Z", reason: "late" };

const props: Omit<HomeComingUpPanelProps, "items"> = {
  removed: new Set(), restored: null, botOf: () => ({ name: "Ada", palette: null }), timeZone: "America/Denver", now: NOW,
  onRemove() {}, onUndo() {}, examples: null, error: null,
};

/** A page with the panel on it, and the requests it makes. */
async function withPage(run: (page: {
  host: HTMLElement; calls: string[]; fail: { next: boolean };
  panel: (panel: Partial<HomeComingUpPanelProps>) => Promise<void>; live: (items: ComingUpItem[]) => Promise<void>;
  click: (label: string) => Promise<void>; event: (at: number, items: ComingUpItem[], user?: string) => Promise<void>;
}) => Promise<void>) {
  const window = new Window({ url: "https://app.example.test/" });
  const calls: string[] = [];
  const fail = { next: false };
  let saved: ComingUpItem[] = [];
  const values = {
    window, document: window.document, navigator: window.navigator, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, init: RequestInit = {}) => {
      if (!url.startsWith(API)) return Response.json({});  // the links' own reads
      const path = url.slice(API.length).replace("?user=Sam", "");
      if (path === "/coming-up") return Response.json({ at: 1, items: saved, reminded: true });
      calls.push(`${init.method} ${path} ${init.body ?? ""}`.trim());
      if (!fail.next) return Response.json({});
      fail.next = false;
      return Response.json({ detail: "Schedule has no future execution" }, { status: 409 });
    },
  };
  const previous = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  const draw = async (node: React.ReactNode) => {
    await act(async () => root.render(<QueryClientProvider client={client}><Stream /><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>));
    await settle();
  };
  /** Stays mounted while the page changes, as AppEventStream does. */
  function Stream() { useComingUpChanges("Sam"); return null; }
  function Live() {
    const { items, removed, restored, error, remove, undo } = useComingUp("Sam");
    return <HomeComingUpPanel {...props} items={items} removed={removed} restored={restored} error={error} onRemove={remove} onUndo={undo} />;
  }
  try {
    await run({
      host, calls, fail,
      panel: (panel) => draw(<HomeComingUpPanel {...props} items={[]} {...panel} />),
      live: (items) => { saved = items; return draw(<Live />); },
      click: async (label) => {
        const button = [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label);
        assert.ok(button, `no button "${label}"`);
        await act(async () => button.click());
        await settle();
      },
      event: async (at, items, user = "sam") => {
        await act(async () => { globalThis.window.dispatchEvent(new CustomEvent("app:coming-up-changed", { detail: { _type: "coming_up_changed", user_id: user, at, items, reminded: true } })); });
        await settle();
      },
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    await window.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

const rows = (host: HTMLElement) => [...host.querySelectorAll("ol li")].map((row) => row.textContent);

test("nothing to show draws nothing; four rows, then the rest on request", () => withPage(async ({ host, panel, click }) => {
  await panel({});
  assert.equal(host.querySelectorAll("section").length, 0);
  await panel({ items: [1, 2, 3, 4, 5, 6].map((n) => once(`n${n}`, n)) });
  assert.equal(rows(host).length, 4);
  await click("Show 2 more");
  assert.equal(rows(host).length, 6);
  await click("Show fewer");
  assert.equal(rows(host).length, 4);
}));

test("a report opens its page and has no X; a missed reminder is dismissed, not cancelled", () => withPage(async ({ host, panel }) => {
  await panel({ items: [missed, report] });
  assert.deepEqual([...host.querySelectorAll("ol a")].map((a) => a.getAttribute("href")), ["/chat/ada", "/start"]);
  assert.deepEqual([...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")), ["Dismiss: Stretch"]);
}));

test("a finished report is listed until it is opened, and says when nothing came of it", () => withPage(async ({ host, live, event }) => {
  const fresh: ComingUpItem = { id: "new-report:a/1", report_id: "a/1", title: "Tech report", bot_id: "ada", kind: "new_report", status: "written", at: "2026-12-24T14:00:00Z" };
  await live([report, fresh]);
  assert.match(rows(host)[0]!, /^Tech reportNew report · Today at 7:00 AM/);
  assert.equal(host.querySelector("ol a")!.getAttribute("href"), "/ops/reports?id=a%2F1");
  assert.equal(host.querySelectorAll("ol button").length, 0);
  await event(2, [report, { ...fresh, status: "nothing_new" }]);
  assert.match(rows(host)[0]!, /Nothing new · Today at 7:00 AM/);
  await event(3, [report]);
  assert.deepEqual([...host.querySelectorAll("ol a")].map((a) => a.getAttribute("href")), ["/start"]);
}));

test("a report opened on another page is gone from Home on the way back", () => withPage(async ({ host, live, panel, event }) => {
  const fresh: ComingUpItem = { id: "new-report:a", report_id: "a", title: "Tech report", bot_id: "ada", kind: "new_report", status: "written", at: "2026-12-24T14:00:00Z" };
  await live([fresh, report]);
  await panel({});
  await event(2, [report]);
  await live([fresh, report]);  // the server isn't asked again this soon
  assert.deepEqual([...host.querySelectorAll("ol a")].map((a) => a.getAttribute("href")), ["/start"]);
}));

test("only a reminder that will ring looks like a call", () => withPage(async ({ host, panel }) => {
  const call = { ...once("a", 1), ring: true } as ComingUpItem;
  await panel({ items: [call, once("b", 2)] });
  assert.deepEqual([...host.querySelectorAll("ol li")].map((row) => !!row.querySelector(".lucide-phone")), [true, false]);
  assert.match(rows(host)[0]!, /Phone call today at 6:00 PM/);
}));

test("examples can be tried and hidden",() => withPage(async ({ panel, click }) => {
  const done: string[] = [];
  await panel({ examples: { onTry: (text) => done.push(text), onHide: () => done.push("hidden") } });
  await click("“Every Sunday at 6 PM, help me plan the week”");
  await click("Hide these examples");
  assert.deepEqual(done, ["Every Sunday at 6 PM, help me plan the week", "hidden"]);
}));

test("a cancelled reminder keeps its place with Undo, even after the server's list drops it", () => withPage(async ({ host, calls, live, click, event }) => {
  await live([once("a", 1), once("b", 2), once("c", 3)]);
  await click("Cancel: Reminder b");
  await event(2, [once("a", 1), once("c", 3)]);
  assert.match(rows(host)[1]!, /^Cancelled: Reminder b.*Undo$/);
  await click("Undo");
  assert.deepEqual(rows(host).map((row) => row!.includes("Cancelled")), [false, false, false]);
  assert.deepEqual(calls, ["DELETE /b", "POST /b/restore {}"]);
}));

test("dismissing a missed reminder saves it and Undo takes it back", () => withPage(async ({ calls, live, click }) => {
  await live([missed]);
  await click("Dismiss: Stretch");
  await click("Undo");
  assert.deepEqual(calls, ['POST /late/runs/run%201/dismiss {"dismissed":true}', 'POST /late/runs/run%201/dismiss {"dismissed":false}']);
}));

test("a refused change puts the row back as it was and says why", () => withPage(async ({ host, fail, live, click }) => {
  await live([once("a", 1)]);
  fail.next = true;
  await click("Cancel: Reminder a");
  assert.equal(rows(host).length, 1);
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Couldn’t cancel “Reminder a”: Schedule has no future/);
  assert.equal(document.activeElement?.getAttribute("aria-label"), "Cancel: Reminder a");
  await click("Cancel: Reminder a");
  fail.next = true;
  await click("Undo");
  assert.equal(rows(host).length, 0);
  assert.match(host.querySelector('[role="alert"]')?.textContent ?? "", /Couldn’t bring back/);
}));

test("only a newer list for this person replaces what's shown", () => withPage(async ({ host, live, event }) => {
  await live([once("a", 1)]);
  await event(5, [once("b", 2)]);
  await event(4, [once("c", 3)]);
  await event(6, [once("d", 4)], "alex");
  assert.match(rows(host).join(), /^Reminder b/);
}));
