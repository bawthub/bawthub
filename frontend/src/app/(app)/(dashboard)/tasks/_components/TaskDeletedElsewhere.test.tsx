// TASK-4451: a card deleted while it is open turns read-only and shows what was being typed.
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AgentTask } from "@/app/tasks/api";
import { useNotificationStore } from "@/lib/notifications/useNotificationStore";
import { ConfirmHost } from "@/lib/ui/confirmAction";

mock.module(new URL("./taskModalTypography.css", import.meta.url).href, { namedExports: {} });
mock.module(new URL("./TaskChangedFilesSection.tsx", import.meta.url).href, { defaultExport: () => null });

let TaskDetailView:typeof import("./TaskDetailView").default;
before(async () => {
  Object.assign(globalThis, { Event: win.Event, requestAnimationFrame: (run: () => void) => setTimeout(run, 0), cancelAnimationFrame: clearTimeout });
  ({ default: TaskDetailView } = await import("./TaskDetailView"));
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const card = (status: string) => ({
  id: "task-1", shortId: "TASK-1", title: "Sample", description: "Details", status, priority: "LOW",
  createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", steps: [], imageUrls: [],
}) as unknown as AgentTask;

const session = { botId: "nova", sessionId: "s1", isPrimary: true, linkedAt: "2026-01-01T00:00:00Z", lastUsedAt: "2026-01-01T00:00:00Z", turns: [] };

async function mount(t: test.TestContext, linked: unknown[] = []) {
  const writes: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (init?.method && init.method !== "GET") writes.push(`${init.method} ${url}`);
    if (String(url).includes("availability")) return Response.json({ canWrite: true });
    if (String(url).includes("/reviews")) return Response.json({ reviews: [], nextCursor: null, total: 0 });
    if (String(url).includes("conversation")) return Response.json({ sessions: linked, failures: [], partial: false });
    return Response.json([]);
  });
  useNotificationStore.getState().clear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { gcTime: Infinity } } });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let mounted = true;
  const unmount = async () => { if (mounted) { mounted = false; await act(async () => root.unmount()); } };
  t.after(async () => { await unmount(); client.clear(); host.remove(); });
  const show = async (status: string) => {
    await act(async () => root.render(
      <QueryClientProvider client={client}><MemoryRouter><TaskDetailView task={card(status)} editable variant="modal" /></MemoryRouter><ConfirmHost /></QueryClientProvider>));
    await settle();
  };
  return { host, show, unmount, writes };
}

const type = (field: HTMLInputElement | HTMLTextAreaElement, text: string) => act(async () => {
  const proto = field.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, text);
  field.dispatchEvent(new window.Event("input", { bubbles: true }));
});
const buttons = () => [...document.querySelectorAll("button")].map((b) => b.textContent?.trim() || b.getAttribute("aria-label"));

test("deleting an open card elsewhere stops edits and shows the title and review comment being typed", async (t) => {
  const { host, show, unmount, writes } = await mount(t);
  await show("REVIEW");
  assert.doesNotMatch(host.textContent!, /This card was deleted/);
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Edit"]')!.click());
  await type(host.querySelector<HTMLInputElement>('input[placeholder="Task title"]')!, "half a title");
  await type(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Review comments"]')!, "half a review");

  await show("DELETED");
  assert.match(host.textContent!, /This card was deleted/);
  const texts = [...host.querySelectorAll('[aria-label="Your unsaved text"]')].map((el) => el.textContent).sort().join(" | ");
  assert.equal(texts, "half a review | half a title");
  assert.equal(host.querySelectorAll("input, textarea, select").length, 0);
  for (const label of ["Edit", "Delete", "Attach conversation", "Plan", "Execute", "Run again", "Add"]) assert.ok(!buttons().includes(label), label);
  assert.equal(writes.length, 0);
  assert.equal(useNotificationStore.getState().notifications.length, 0);

  // Closing without copying still doesn't lose it.
  await unmount();
  assert.equal(useNotificationStore.getState().notifications[0]?.action?.label, "Copy my text");
});

const button = (label: string) => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label);

for (const status of ["QUEUED", "DELETED"]) {
  test(`an Unlink question left open ${status === "DELETED" ? "is withdrawn when the card is deleted" : "still unlinks"}`, async (t) => {
    const { show, writes } = await mount(t, [session]);
    await show("QUEUED");
    await act(async () => button("Unlink conversation")!.click());
    const confirm = button("Unlink");
    assert.ok(confirm);
    await show(status);
    await act(async () => confirm.click());
    await settle();
    assert.ok(!button("Unlink"));
    assert.equal(writes.filter((write) => write.startsWith("DELETE")).length, status === "DELETED" ? 0 : 1);
  });
}

test("recovered text is brought into view once; a deletion with nothing typed doesn't scroll", async (t) => {
  let scrolls = 0;
  t.mock.method(win.HTMLElement.prototype as unknown as HTMLElement, "scrollIntoView", () => { scrolls++; });
  const typed = await mount(t);
  await typed.show("REVIEW");
  await type(typed.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Review comments"]')!, "half a review");
  await typed.show("DELETED");
  await typed.show("DELETED");
  assert.equal(scrolls, 1);
  await typed.unmount();

  const reading = await mount(t);
  await reading.show("REVIEW");
  await reading.show("DELETED");
  assert.equal(scrolls, 1);
});

for (const answer of ["left open", "Cancel"]) {
  test(`a deletion shows its notice for an Unlink question ${answer === "Cancel" ? "never, once cancelled" : "left open, once"}`, async (t) => {
    let scrolls = 0;
    t.mock.method(win.HTMLElement.prototype as unknown as HTMLElement, "scrollIntoView", () => { scrolls++; });
    const { show } = await mount(t, [session]);
    await show("QUEUED");
    await act(async () => button("Unlink conversation")!.click());
    if (answer === "Cancel") await act(async () => button("Cancel")!.click());
    await show("DELETED");
    await show("DELETED");
    assert.equal(scrolls, answer === "Cancel" ? 0 : 1);
  });
}

test("opening a card that is already deleted is read-only, with nothing handed back", async (t) => {
  const { host, show, unmount } = await mount(t);
  await show("DELETED");
  assert.match(host.textContent!, /This card was deleted/);
  assert.equal(host.querySelectorAll('[aria-label="Your unsaved text"]').length, 0);
  assert.ok(!buttons().includes("Edit"));
  await unmount();
  assert.equal(useNotificationStore.getState().notifications.length, 0);
});
