import assert from "node:assert/strict";
import test from "node:test";
import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, useLocation } from "react-router-dom";
import { Window } from "happy-dom";
import { useChatUiStore } from "@/app/chat/useChatUiStore";
import type { LookAtItem } from "@/lib/lookAt";
import { useTaskModalStore } from "@/lib/useTaskModalStore";
import HomeLookAt, { HomeLookAtPanel } from "./HomeLookAt";
import { lookAtReference } from "./lookAtReply";

// Drafts are saved on a timer that can outlast a test's window.
const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => { saved.set(key, value); },
  removeItem: (key: string) => { saved.delete(key); },
} });

const ART = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
const line = (id: string, text: string, link: string | null, setBy: string): LookAtItem =>
  ({ id, text, link, setBy, setAt: "2026-01-01T00:00:00Z", dismissedAt: null });
const LINES: LookAtItem[] = [
  line("1", "Try the new menu", null, "ada"),
  { ...line("2", "Pick a layout", `/bots/playground?open=${ART}`, "bea"), ask: "Left or right?", task: "TASK-9" },
  line("3", "Check the card", "/tasks/tasks/TASK-12", "ada"),
  line("4", "Settings moved", "/settings/navigation", "ada"),
  line("5", "From a retired bot", null, "gone"),
  line("review:TASK-9:x", "Nobody owns this card", null, ""),
];

/** The Home panel (TASK-4278): what it asks the server, where it goes, what is in the message boxes. */
async function withPanel(run: (page: {
  host: HTMLElement; calls: string[]; found: { artifact: boolean };
  reply: (label: string) => Promise<void>; path: () => string; draft: (bot: string) => string;
}) => Promise<void>) {
  const window = new Window({ url: "https://app.example.test/" });
  const calls: string[] = [];
  const found = { artifact: true };
  const values = {
    window, document: window.document, navigator: window.navigator, location: window.location, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true,
    fetch: async (url: string, init: RequestInit = {}) => {
      calls.push(`${init.method ?? "GET"} ${url}`);
      if (url === "/api/preferences/look-at") return Response.json({ at: 1, items: LINES });
      if (url === "/api/chat/bots") return Response.json({ data: [{ slug: "ada", name: "Ada" }, { slug: "bea", name: "Bea" }] });
      if (url === `/api/playground/${ART}`) return found.artifact
        ? Response.json({ id: ART, title: "Two layouts", revision: 3, task_id: "TASK-9" }) : new Response(null, { status: 404 });
      return Response.json({});
    },
  };
  const previous = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  let path = "";
  function Path() { path = useLocation().pathname; return null; }
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
  for (const bot of ["ada", "bea"]) useChatUiStore.getState().setDraft(bot, "");
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter><HomeLookAt /><Path /></MemoryRouter></QueryClientProvider>));
    await settle();
    await run({
      host, calls, found, path: () => path,
      draft: (bot) => useChatUiStore.getState().byBot[bot]?.draft ?? "",
      reply: async (label) => {
        const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
        assert.ok(button, `no button "${label}"`);
        await act(async () => button.click());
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

test("Reply goes to the bot that added the line; a line no listed bot added has none", () => withPanel(async ({ host }) => {
  const labels = [...host.querySelectorAll("button")].map((b) => b.getAttribute("aria-label") ?? "").filter((l) => l.startsWith("Reply"));
  assert.deepEqual(labels, [
    "Reply to Ada about: Try the new menu", "Reply to Bea about: Pick a layout",
    "Reply to Ada about: Check the card", "Reply to Ada about: Settings moved",
  ]);
  assert.equal(host.querySelectorAll("ol li").length, LINES.length);
}));

test("a tap fills that bot's message box, keeps what was typed, opens the chat and sends nothing", () => withPanel(async ({ host, calls, reply, path, draft }) => {
  useChatUiStore.getState().setDraft("ada", "half a thought");
  await reply("Reply to Ada about: Try the new menu");
  assert.equal(draft("ada"), 'Re: "Try the new menu"\nhalf a thought');
  assert.equal(path(), "/chat/ada");
  assert.equal(draft("bea"), "");
  assert.deepEqual(calls.filter((call) => !call.startsWith("GET ")), []);
  assert.equal(host.querySelectorAll("ol li").length, LINES.length, "the line stays on the list");
}));

test("the message names the card, the link, or the Playground version", () => withPanel(async ({ reply, draft, found }) => {
  await reply("Reply to Ada about: Check the card");
  assert.equal(draft("ada"), 'Re: "Check the card" (TASK-12)\n');
  useChatUiStore.getState().setDraft("ada", "");
  await reply("Reply to Ada about: Settings moved");
  assert.equal(draft("ada"), 'Re: "Settings moved" (/settings/navigation)\n');
  await reply("Reply to Bea about: Pick a layout");
  assert.equal(draft("bea"), `Re: "Two layouts" (TASK-9 · Playground ${ART} v3)\n`);
  found.artifact = false;
  useChatUiStore.getState().setDraft("bea", "");
  await reply("Reply to Bea about: Pick a layout");
  assert.equal(draft("bea"), `Re: "Pick a layout: Left or right?" (/bots/playground?open=${ART})\n`, "a deleted item still gets a reply");
}));

test("TASK-4469: a row shows its question and opens its card in place; one without either still reads", () => withPanel(async ({ host, path }) => {
  const [plain, asks] = [...host.querySelectorAll("ol li")];
  assert.match(asks.textContent ?? "", /Pick a layout.*Left or right\?.*Bea/);
  assert.equal(plain.querySelectorAll(".home-look-at__ask, .home-look-at__task").length, 0);
  const badge = asks.querySelector<HTMLAnchorElement>('a[aria-label="Open TASK-9"]');
  assert.ok(badge);
  await act(async () => badge.click());
  assert.equal(useTaskModalStore.getState().taskId, "TASK-9");
  assert.equal(path(), "/");
  useTaskModalStore.getState().closeTask();
}));

test("TASK-4469: a narrow line shows a real question, and the subject instead of a review step that asks nothing", () => {
  const items = [
    { ...line("1", "Plain", null, "ada") },
    { ...line("2", "Coordinator", null, "ada"), ask: "Say yes to one button" },
    { ...line("review:TASK-9:a", "Question", null, "ada"), ask: "Should it stay?" },
    { ...line("review:TASK-9:b", "Instruction", null, "ada"), ask: "Tap a sentence, then tap Pause" },
  ];
  const noop = () => {};
  const html = renderToStaticMarkup(<HomeLookAtPanel items={items} botOf={() => null} onReply={noop} onDismiss={noop}
    onOpenTask={noop} onUndo={null} error={null} now={0} />);
  const questionFirst = html.split("<li").slice(1).map((row) => row.includes("home-look-at__main--asks"));
  assert.deepEqual(questionFirst, [false, true, true, false]);
});

test("a slow version lookup doesn't hold the tap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reference = lookAtReference(LINES[1], () => new Promise(() => {}));
  t.mock.timers.tick(1500);
  assert.equal(await reference, `Re: "Pick a layout: Left or right?" (/bots/playground?open=${ART})\n`);
});
