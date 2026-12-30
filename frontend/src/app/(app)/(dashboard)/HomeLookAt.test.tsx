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

/** The panel alone with `count` lines, and what its buttons say. */
async function withPages(count: number, run: (page: {
  document: Document; show: (count: number, wide?: boolean) => Promise<void>; subjects: (root?: ParentNode) => string[];
  press: (label: string) => Promise<void>; button: (label: string) => HTMLButtonElement | undefined; dismissed: string[];
}) => Promise<void>) {
  const window = new Window({ url: "https://app.example.test/" });
  const values = { window, document: window.document, navigator: window.navigator, location: window.location,
    HTMLElement: window.HTMLElement, CustomEvent: window.CustomEvent, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(values)) Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const dismissed: string[] = [];
  const noop = () => {};
  const show = (size: number, wide = false) => act(async () => root.render(<QueryClientProvider client={client}><MemoryRouter>
    <HomeLookAtPanel items={Array.from({ length: size }, (_, i) => line(`${i + 1}`, `Item ${i + 1}`, null, "ada"))}
      botOf={() => ({ name: "Ada", palette: null })} onReply={noop} onDismiss={(item) => dismissed.push(item.id)} onOpenTask={noop}
      onUndo={null} error={null} now={0} wide={wide} />
  </MemoryRouter></QueryClientProvider>));
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
  try {
    await show(count);
    await run({
      document, show, dismissed, button,
      subjects: (from = host) => [...from.querySelectorAll("li .home-look-at__subject")].map((s) => s.textContent ?? ""),
      press: async (label) => { const found = button(label); assert.ok(found, `no button "${label}"`); await act(async () => { found.focus(); found.click(); }); },
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await window.happyDOM.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test("TASK-4469: six items a page, and a page that empties falls back to the last one", () => withPages(22, async ({ document, show, subjects, press, button }) => {
  const range = () => document.querySelector("output")?.textContent;
  assert.equal(range(), "1–6 of 22");
  assert.equal(button("Previous six")?.disabled, true);
  for (let i = 0; i < 3; i++) await press("Next six");
  assert.equal(range(), "19–22 of 22");
  assert.deepEqual(subjects(), ["Item 19", "Item 20", "Item 21", "Item 22"]);
  assert.equal(button("Next six")?.disabled, true);
  await show(18);
  assert.equal(range(), "13–18 of 18");
  await show(4);
  assert.equal(range(), "1–4 of 4");
  assert.ok(!button("Next six"), "one page needs no arrows");
}));

test("TASK-4469: Full list shows every item with its controls, and Close returns to the same page and button", () => withPages(22, async ({ document, subjects, press, button, dismissed }) => {
  await press("Next six");
  await press("Full list");
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.equal(subjects(dialog).length, 22);
  assert.equal(dialog.querySelectorAll('button[aria-label^="Reply to Ada"]').length, 22);
  await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label="Looked at: Item 20"]')!.click());
  assert.deepEqual(dismissed, ["20"]);
  await press("Close");
  assert.ok(!document.querySelector('[role="dialog"]'));
  assert.equal(subjects()[0], "Item 7");
  assert.equal(document.activeElement, button("Full list"));
}));

test("TASK-4469: an empty list is one line on a wide Home and nothing on others", () => withPages(0, async ({ document, show }) => {
  assert.equal(document.querySelectorAll("section").length, 0);
  await show(0, true);
  assert.match(document.querySelector("section")?.textContent ?? "", /Look at.*Nothing to look at/);
}));

test("TASK-4469: on a wide Home, Undo and a failed save sit in the title line, clear of the rows", () => {
  const noop = () => {};
  const html = (wide: boolean, error: string | null) => renderToStaticMarkup(<MemoryRouter><HomeLookAtPanel items={LINES} botOf={() => null}
    onReply={noop} onDismiss={noop} onOpenTask={noop} onUndo={error ? null : noop} error={error} now={0} wide={wide} /></MemoryRouter>);
  const header = (markup: string) => markup.slice(0, markup.indexOf("</header>"));
  for (const [error, text] of [[null, "Marked looked at"], ["Couldn\u2019t save", "Couldn\u2019t save"]] as const) {
    assert.ok(header(html(true, error)).includes(text));
    assert.equal(html(true, error).split(text).length, 2);
    assert.ok(!header(html(false, error)).includes(text));
    assert.equal(html(false, error).split(text).length, 2);
  }
});

test("a slow version lookup doesn't hold the tap", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const reference = lookAtReference(LINES[1], () => new Promise(() => {}));
  t.mock.timers.tick(1500);
  assert.equal(await reference, `Re: "Pick a layout: Left or right?" (/bots/playground?open=${ART})\n`);
});
