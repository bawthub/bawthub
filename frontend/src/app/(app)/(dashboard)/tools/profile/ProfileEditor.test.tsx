// Unsaved profile edits: opening another user asks first; another tab of the same user doesn't.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, useNavigate, useSearchParams, type NavigateFunction } from "react-router-dom";

const nothing = () => null;
let bots: { slug: string; aliases: string[]; portrait?: string }[] = [];
for (const path of ["@/app/_components/IdentityColorPicker", "./ProfileSummaryCard"]) mock.module(path, { defaultExport: nothing });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots }), setBotPortrait: () => {} } });
mock.module("./PortraitEditor", { namedExports: { PortraitEditor: nothing } });
mock.module("./ProfileAvatarEditor", {
  namedExports: {
    ProfileAvatarEditor: ({ onChange }: { onChange: (avatar: string) => void }) =>
      <button type="button" data-testid="edit" onClick={() => onChange("🦊")}>Edit</button>,
  },
});

let ProfileEditor: typeof import("./ProfileEditor").default;
let NavigationGuards: typeof import("@/lib/navigationGuard").NavigationGuards;
let SaveBarScope: typeof import("@/lib/ui/SaveBar").SaveBarScope;
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
before(async () => {
  Object.assign(globalThis, { CustomEvent: win.CustomEvent, Event: win.Event, sessionStorage: win.sessionStorage });
  ({ default: ProfileEditor } = await import("./ProfileEditor"));
  ({ NavigationGuards } = await import("@/lib/navigationGuard"));
  ({ SaveBarScope } = await import("@/lib/ui/SaveBar"));
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
});

test("unsaved edits to a user ask before the page shows another user or the list", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ entity_type: "user", entity_id: "alice", display_name: "Alice", attributes: [] }));
  const dialogs = () => document.querySelectorAll('[role="dialog"]').length;
  const stay = () => act(async () => {
    [...document.querySelectorAll("button")].find((el) => el.textContent === "Stay")!.click();
  });

  let go!: NavigateFunction;
  function Page() {
    go = useNavigate();
    const id = useSearchParams()[0].get("user");
    return id ? <ProfileEditor target={{ type: "user", id }} /> : <p>All users</p>;
  }
  win.happyDOM.setURL("http://localhost/users?user=alice");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); client.clear(); });
  await act(async () => root.render(
    <QueryClientProvider client={client}><BrowserRouter><NavigationGuards>
      <SaveBarScope><Page /></SaveBarScope>
    </NavigationGuards><ConfirmHost /></BrowserRouter></QueryClientProvider>,
  ));
  for (let i = 0; i < 20 && !host.querySelector("[data-testid=edit]"); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  await act(async () => host.querySelector<HTMLElement>("[data-testid=edit]")!.click());
  const navigate = (to: string) => act(async () => { void go(to); });

  await navigate("/users?user=alice&tab=account");
  assert.equal(dialogs(), 0, "the same user's other tab keeps the edits");
  for (const elsewhere of ["/users?user=bob", "/users"]) {
    await navigate(elsewhere);
    assert.equal(dialogs(), 1, `${elsewhere} asks first`);
    await stay();
    assert.equal(dialogs(), 0);
    assert.ok(host.querySelector("[data-testid=page-save-bar]"), "staying keeps the edits");
  }
});

test("editing a bot's name says what its ID becomes; punctuation alone changes nothing (TASK-4564)", async (t) => {
  const bot = { slug: "test-bot", name: "Test Bot", description: "Notes", system_prompt: "" };
  let reads = 0;
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
    if (/\/v1\/(bots|profiles)\//.test(String(url))) reads += 1;
    return String(url).includes("/v1/bots/") ? Response.json(bot) : new Response("{}", { status: 404 });
  });
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "alice" });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, staleTime: 30_000 } } }); // as in main.tsx
  t.after(async () => { await act(async () => root.unmount()); client.clear(); bots = []; });
  const show = (id: string) => act(async () => root.render(
    <QueryClientProvider client={client}><BrowserRouter><SaveBarScope>
      <ProfileEditor target={{ type: "bot", id }} />
    </SaveBarScope></BrowserRouter></QueryClientProvider>,
  ));
  await show("test-bot");
  const wait = async (done: () => boolean) => {
    for (let i = 0; i < 40 && !done(); i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  };
  await wait(() => !!host.querySelector("input"));
  const input = host.querySelector("input")!;
  const type = (value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  assert.doesNotMatch(host.textContent!, /ID changes/);
  await type("Garden Helper");
  assert.match(host.textContent!, /Its ID changes to garden-helper too\. Old links and messages still reach it\./);
  await type("Test-Bot!");
  assert.doesNotMatch(host.textContent!, /ID changes/);

  await act(async () => {
    [...document.querySelectorAll("button")].find((el) => el.textContent === "Discard")!.click();
  });
  // Renamed elsewhere while this editor is open with an unsaved description: the event is enough.
  const { emitAppEvent } = await import("@/lib/appEvents");
  // The query cache tells its readers on the next timer.
  const event = (detail: object) => act(async () => {
    emitAppEvent("app:bot-profile-changed", detail);
    await new Promise((r) => setTimeout(r, 5));
  });
  const description = host.querySelector("textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(description, "My edit");
    description.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  });
  const readBefore = reads;
  await event({ bot_id: "test-bot", identity: { name: "Garden Helper", renaming_to: "garden-helper" } });
  assert.equal(input.value, "Garden Helper");
  assert.match(host.textContent!, /Its ID changes to garden-helper once it finishes what it's doing\./);

  // It couldn't happen after all: the old name is back.
  await event({ bot_id: "test-bot", identity: { name: "Test Bot", renaming_to: null } });
  assert.equal(input.value, "Test Bot");
  assert.doesNotMatch(host.textContent!, /ID changes/);

  // It happened: the same editor, with its edit, under the new ID.
  await event({ bot_id: "garden-helper", renamed_from: "test-bot", identity: { name: "Garden Helper", renaming_to: null } });
  bots = [{ slug: "garden-helper", aliases: ["testbot"] }];
  await show("garden-helper");
  await wait(() => false);
  assert.equal(host.querySelector("input")!.value, "Garden Helper");
  assert.equal(host.querySelector("textarea")!.value, "My edit");
  assert.match(host.textContent!, /garden-helper/);
  assert.doesNotMatch(host.textContent!, /ID changes|test-bot/);
  assert.equal(reads, readBefore, "no profile was read again");
});

test("someone who isn't an admin is told a bot's summary and attributes are kept from them (TASK-4325)", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request) =>
    String(url).includes("admin-access") ? Response.json({ isAdmin: false })
      : String(url).includes("/v1/bots/") ? Response.json({ slug: "fern", name: "Fern", description: "Notes", system_prompt: null })
        : new Response("{}", { status: 404 }));
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  t.after(async () => { await act(async () => root.unmount()); client.clear(); });
  await act(async () => root.render(
    <QueryClientProvider client={client}><BrowserRouter><SaveBarScope>
      <ProfileEditor target={{ type: "bot", id: "fern" }} aside={<p>Prompt</p>} />
    </SaveBarScope></BrowserRouter></QueryClientProvider>,
  ));
  const fold = () => [...host.querySelectorAll("button")].find((el) => el.textContent?.startsWith("Profile summary"));
  for (let i = 0; i < 40 && fold()?.textContent !== "Profile summary & attributes"; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  assert.equal(fold()?.textContent, "Profile summary & attributes", "no count of what was withheld");
  await act(async () => fold()!.click());
  assert.match(host.textContent!, /Only an admin can see this bot's summary and attributes\./);
  assert.doesNotMatch(host.textContent!, /Add attribute|No attributes/);
});
