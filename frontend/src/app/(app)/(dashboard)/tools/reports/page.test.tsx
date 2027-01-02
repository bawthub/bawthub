import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { Window } from "happy-dom";
import type { SavedReport } from "@/lib/savedReports";
import { useAppStore } from "@/lib/useAppStore";

const report = (id: string, extra: Partial<SavedReport> = {}): SavedReport => ({
  id, bot_id: "ada", bot_name: "Ada", topic: "space", label: "Space", status: "written", at: "2026-12-24T12:00:00Z", day: "2026-12-24",
  timezone: "UTC", turn_id: `turn-${id}`, message_id: `message-${id}`, opened: true, stories: [], sources: [], missing: [],
  reply: `Words of ${id}`, error: null,
  usage: { model: "big", seconds: 9, tokens_in: 1000, tokens_out: 100, cached_in: 0, billing: "billed", cost_usd: 0.25, paid_searches: {} }, ...extra,
});

async function withPage(wide: boolean, at: string, reports: SavedReport[], run: (page: {
  host: HTMLElement; posts: string[]; address: () => string; click: (text: string) => Promise<void>; saved: (row: SavedReport) => Promise<void>;
}) => Promise<void>) {
  const window = new Window({ url: "https://app.example.test/" });
  const posts: string[] = [];
  class Sized {
    constructor(private seen: (entries: unknown[]) => void) {}
    observe() { this.seen([{ contentRect: { width: wide ? 1200 : 380 } }]); }
    unobserve() {}
    disconnect() {}
  }
  window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: wide ? 1200 : 380, height: 10, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0 }) as never;
  window.HTMLElement.prototype.scrollIntoView = () => {};
  const values = {
    window, document: window.document, navigator: window.navigator, localStorage: window.localStorage, CustomEvent: window.CustomEvent,
    HTMLElement: window.HTMLElement, ResizeObserver: Sized, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, init: RequestInit = {}) => {
      if (init.method === "POST") { posts.push(url); return new Response(null, { status: 204 }); }
      return Response.json(String(url).includes("/reports/recent") ? { today: "2026-12-24", reports } : {});
    },
  };
  const previous = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const { default: ReportsPage } = await import("./page");
  useAppStore.setState({ selectedUser: "Sam" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  let address = "";
  function Address() { const { pathname, search } = useLocation(); address = pathname + search; return null; }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[at]}><Address /><ReportsPage /></MemoryRouter></QueryClientProvider>));
    await settle();
    await run({
      host, posts, address: () => address,
      click: async (text) => {
        const button = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text));
        assert.ok(button, `no button "${text}"`);
        await act(async () => button.click());
        await settle();
      },
      saved: async (row) => {
        await act(async () => { globalThis.window.dispatchEvent(new CustomEvent("app:topic-report-saved", { detail: { _type: "topic_report_saved", user_id: "sam", report: row } })); });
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

const open = (host: HTMLElement) => host.querySelector("article")?.textContent ?? null;
const OLDER = report("older", { at: "2026-12-23T12:00:00Z", label: "Tech", opened: false });

test("beside the list, the newest report is open, and only the one shown counts as opened", () => withPage(true, "/ops/reports",
  [report("newest", { opened: false }), OLDER], async ({ host, posts, click, address }) => {
    assert.match(open(host)!, /Words of newest/);
    assert.match(host.textContent!, /Last 7 days: \$0\.50/);
    assert.deepEqual(posts, ["/api/chat/proxy/v1/topic-reports/ada/opened/newest?user_id=Sam"]);
    const links = [...host.querySelectorAll("article a")].map((a) => a.getAttribute("href"));
    assert.deepEqual(links, ["/ops/turn-logs?turn_id=turn-newest&bot=ada", "/chat/ada?message=message-newest"]);
    await click("Tech report");
    assert.match(open(host)!, /Words of older/);
    assert.equal(address(), "/ops/reports?id=older");
    assert.equal(posts.length, 2);
  }));

test("on a phone the list comes first, and nothing is opened until it's tapped", () => withPage(false, "/ops/reports",
  [report("newest", { opened: false }), OLDER], async ({ host, posts, click }) => {
    assert.equal(open(host), null);
    assert.deepEqual(posts, []);
    await click("Tech report");
    assert.match(open(host)!, /Words of older/);
    assert.equal(posts.length, 1);
    await click("Reports");
    assert.equal(open(host), null);
  }));

test("a report that finishes while the page is open is added, and the one being read stays", () => withPage(true, "/ops/reports?id=older",
  [OLDER], async ({ host, saved }) => {
    await saved(report("fresh", { at: "2026-12-25T12:00:00Z", label: "World news", opened: false }));
    assert.match(host.textContent!, /World news report/);
    assert.match(open(host)!, /Words of older/);
  }));

test("a failed day keeps its reason; a report past its week and an empty week say so", async () => {
  await withPage(true, "/ops/reports", [report("bad", { status: "failed", reply: null, message_id: null, error: "Model timed out", usage: null,
    sources: [{ id: "a", label: "NASA", found: 0, error: "timed out" }] })], async ({ host }) => {
    assert.match(open(host)!, /Ada couldn’t finish this report\.Model timed out/);
    assert.match(open(host)!, /Sources that failedNASA: timed out/);
  });
  await withPage(false, "/ops/reports?id=old", [], async ({ host }) => {
    assert.match(host.textContent!, /isn’t here any more/);
    assert.match(host.textContent!, /No reports in the last 7 days/);
  });
});
