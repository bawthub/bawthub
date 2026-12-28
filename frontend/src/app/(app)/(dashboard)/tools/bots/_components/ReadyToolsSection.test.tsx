// The always-ready tools of one bot: what it shows, and exactly what each control saves.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { afterEach, before, beforeEach, mock } from "node:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { notifyManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { BotReadyTools } from "@/app/tools/readyTools/api";

const API = "/api/chat/proxy/v1";
let Section: typeof import("./ReadyToolsSection").ReadyToolsSection;
before(async () => {
  Object.assign(globalThis, { CustomEvent: win.CustomEvent, Event: win.Event });
  ({ ReadyToolsSection: Section } = await import("./ReadyToolsSection"));
});

const listed = (name: string, title: string, sources: string[], on = true) => ({ name, title, summary: null, sources, on });
let bot: BotReadyTools;
let lists = {} as { max: number; defaults: object; tags: Record<string, string[]> };
let refuse: string | null;
let writes: { url: string; method: string; body: unknown }[];
const entry = (name: string, title: string, lookups = 0) => ({ name, title, summary: `${title}.`, tokens: 500, lookups });
const catalog = {
  supported: true, reason: null, off: {}, lookup_days: 30, servers: [
    { id: "bawthub", name: "BawtHub", status: "ok", reason: null, warning: null, tools: [
      entry("web_search", "Search the web", 4), entry("tasks_board", "Read the board"), entry("send_note", "Send a note"), entry("role_tool", "Do the role")] },
    { id: "files", name: "Files", status: "unavailable", reason: null, warning: null, tools: [] },
  ],
};
const helper = {
  slug: "helper", name: "Helper", description: "Helps.", kind: "role", prompt_key: null, capabilities: [], system: false,
  used_by: [{ bot: "sample", has_profile: true }],
};

async function server(input: string, init?: RequestInit): Promise<Response> {
  const method = init?.method ?? "GET";
  if (method !== "GET") {
    writes.push({ url: input.replace(API, ""), method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (refuse) return Response.json({ detail: refuse }, { status: 422 });
  }
  if (input.endsWith("/tools")) return Response.json(catalog);
  if (input === `${API}/bots/sample/ready-tools`) return Response.json(bot);
  if (input.startsWith(`${API}/ready-tools`)) return Response.json(lists);
  if (input.includes("capabilities")) return Response.json({ capabilities: [], data: [] });
  if (input.includes("bot-tags") || input.includes("/tags")) return Response.json({ tags: [helper], data: [helper] });
  if (input === "/api/chat/bots") return Response.json({ data: [{ slug: "sample", name: "Sample", agent_backend: "claude-code", tags: ["helper"] }] });
  return Response.json({ colors: [], data: [] });
}

let root: Root;
let host: HTMLElement;
let client: QueryClient;
let fetchMock: { mock: { restore(): void } };
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)];
const control = (label: string) => all("button").find((b) => (b.getAttribute("aria-label") ?? b.textContent) === label) as HTMLButtonElement | undefined;
const press = async (target: HTMLElement | undefined, what: string) => {
  assert.ok(target, `no ${what}`);
  await act(async () => target.click());
  await settle();
};
const click = (label: string) => press(control(label), `"${label}" button`);
const row = (name: string) => host.querySelector<HTMLElement>(`[data-tool="${name}"]`);
const pick = (name: string) => all(`[data-pick="${name}"]`)[0] as HTMLButtonElement | undefined;
const dialog = () => all('[role="dialog"]').at(-1);
async function open() {
  await act(async () => root.render(
    <QueryClientProvider client={client}><MemoryRouter>
      <Section slug="sample" name="Sample" number={8} active user="tester" onTagRenamed={() => {}} />
    </MemoryRouter></QueryClientProvider>));
  await settle();
}

beforeEach(() => {
  bot = {
    bot: "sample", kind: "claude", supported: true, reason: null, local_model: false, max: 30, left_out: [], changed: true, tools: [
      listed("tasks_board", "Read the board", ["default", "tag:helper"]), listed("role_tool", "Do the role", ["tag:helper"]),
      listed("send_note", "Send a note", ["bot"]), listed("files__read", "Read", ["bot"]),
    ],
  };
  lists = {
    max: 30, defaults: { chat: { tools: [], changed: false }, claude: { tools: ["tasks_board"], changed: false } },
    tags: { helper: ["role_tool", "tasks_board"] },
  };
  refuse = null;
  writes = [];
  fetchMock = mock.method(globalThis, "fetch", server);
  notifyManager.setScheduler(queueMicrotask);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  fetchMock.mock.restore();
});

test("each tool shows once, and one whose server is silent says so in the header too", async () => {
  await open();
  assert.equal(host.querySelectorAll("[data-tool]").length, 4);
  assert.match(host.querySelector("summary")?.textContent ?? "", /1 not answering · 3 ready · ≈1.5k tokens/);
  assert.match(row("files__read")?.textContent ?? "", /Files isn’t answering, so Sample can’t use this now/);
});

test("a switch saves for this bot at once and its row stays; a refused one goes back and says why", async () => {
  await open();
  bot = { ...bot, tools: bot.tools.map((t) => t.name === "tasks_board" ? { ...t, on: false } : t) };
  await click("Read the board for Sample");
  assert.deepEqual(writes, [{ url: "/bots/sample/ready-tools", method: "PATCH", body: { switch_off: ["tasks_board"] } }]);
  assert.match(row("tasks_board")?.textContent ?? "", /Off for Sample/);

  refuse = "That would give Sample 31 ready tools.";
  await click("Read the board for Sample");
  assert.equal(control("Read the board for Sample")?.getAttribute("aria-checked"), "false");
  assert.match(host.textContent ?? "", /That would give Sample 31 ready tools/);
});

test("the picker stays open while tools are ticked; an inherited one is switched, not added", async () => {
  await open();
  await click("Add tools");
  bot = { ...bot, tools: [...bot.tools, listed("web_search", "Search the web", ["bot"])] };
  await press(pick("web_search"), "web_search row");
  assert.equal(pick("web_search")?.getAttribute("aria-pressed"), "true");
  await press(all("button[aria-expanded]").find((b) => b.textContent?.startsWith("BawtHub")), "BawtHub fold");
  await press(pick("role_tool"), "role_tool row");
  assert.ok(dialog());
  assert.deepEqual(writes.map((w) => w.body), [{ add: ["web_search"] }, { switch_off: ["role_tool"] }]);
});

test("the default list is a draft: Cancel asks before dropping it, Save sends only the change", async () => {
  await open();
  await click("Edit the default list for Claude bots");
  assert.equal(control("Save for all Claude bots")?.disabled, true);
  await press(pick("tasks_board"), "tasks_board row");
  assert.match(dialog()?.textContent ?? "", /1 removed, not saved/);
  await click("Cancel");
  await click("Keep editing");
  assert.match(dialog()?.textContent ?? "", /1 removed, not saved/);
  await click("Cancel");
  await click("Discard");
  assert.ok(!dialog());
  assert.deepEqual(writes, []);

  await click("Edit the default list for Claude bots");
  await press(pick("tasks_board"), "tasks_board row");
  await click("Save for all Claude bots");
  assert.deepEqual(writes, [{ url: "/ready-tools/defaults/claude", method: "PATCH", body: { add: [], remove: ["tasks_board"] } }]);
  assert.ok(!dialog());
});

test("a tag's tools are edited in the tag dialog and saved with it", async () => {
  await open();
  await click("Edit the Helper tag");
  await press([...dialog()!.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "Remove Do the role"), "remove button");
  assert.deepEqual(writes, []);
  await click("Save");
  assert.deepEqual(writes, [{ url: "/ready-tools/tags/helper", method: "PATCH", body: { add: [], remove: ["role_tool"] } }]);
  assert.ok(!dialog());
});

test("a bot that can't have a list says why and offers nothing to press", async () => {
  bot = { ...bot, supported: false, reason: "Codex decides for itself which tools to load.", tools: [] };
  await open();
  assert.match(host.textContent ?? "", /Codex decides for itself/);
  assert.equal(host.querySelectorAll("button").length, 0);
});

test("a bot on a local model shows its own tools and the few local ones, and no lists it doesn't use", async () => {
  bot = { ...bot, local_model: true, tools: [...bot.tools.filter((t) => t.sources.includes("bot")), listed("web_search", "Search the web", ["default"])] };
  await open();
  assert.ok(control("Search the web for Sample"));
  assert.match(host.textContent ?? "", /runs a local model/);
  assert.ok(!control("Edit the default list for Claude bots"));
  assert.ok(control("Add tools"));
});
