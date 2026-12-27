/** TASK-4332: Back closes the schedule editor, asks before losing a draft, and leaves no extra step. */
import { win } from "@/lib/testing/dom";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test, { before, type TestContext } from "node:test";
import React, { act, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes, useNavigate, type NavigateFunction } from "react-router-dom";
import type { PromptSchedule } from "./api";

Object.defineProperty(win, "matchMedia", { configurable: true, value: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }) });
for (const [name, value] of Object.entries({
  Element: win.Element, Node: win.Node, ResizeObserver: win.ResizeObserver, MutationObserver: win.MutationObserver,
  requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
})) Object.defineProperty(globalThis, name, { configurable: true, value });
createRequire(import.meta.url).extensions[".css"] = () => {};

let createRoot: typeof import("react-dom/client").createRoot;
let Guards: typeof import("@/lib/navigationGuard").NavigationGuards;
let ConfirmHost: typeof import("@/lib/ui/confirmAction").ConfirmHost;
let SchedulesPage: typeof import("./page").default;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ NavigationGuards: Guards } = await import("@/lib/navigationGuard"));
  ({ ConfirmHost } = await import("@/lib/ui/confirmAction"));
  ({ default: SchedulesPage } = await import("./page"));
  (await import("@/lib/useAppStore")).useAppStore.setState({ selectedUser: "u1" });
});

const schedule = {
  id: "s1", name: "Morning note", description: "", prompt: "Write it.", bot_id: "examplebot", requested_model: null, target_mode: "specific",
  candidate_bot_ids: null, clear_context: true, augment_memory: true, enabled: true, missed_policy: "run_latest", misfire_grace_seconds: 3600,
  timing: { kind: "interval", timezone: "UTC", interval_seconds: 3600, once_at: null, cron_expression: null, anchor_at: null, starts_at: null, ends_at: null },
  revision: 1, lifecycle: "active", next_run_at: "2030-01-01T00:00:00Z", running: false,
} as unknown as PromptSchedule;

let go: NavigateFunction;
function Nav() {
  const navigate = useNavigate();
  useEffect(() => { go = navigate; }, [navigate]);
  return null;
}
const settle = async () => { for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); };
const step = async (run: () => void) => { await act(async () => run()); await settle(); };
const back = () => step(() => win.history.back());
const at = () => win.location.pathname + win.location.search;
const windows = () => [...document.querySelectorAll("[role='dialog'],[role='alertdialog']")].map((el) => el.getAttribute("aria-label") ?? el.textContent ?? "");
const editor = () => document.querySelector<HTMLElement>("[data-popup-panel][aria-label$=' schedule']");
const press = (label: RegExp) => step(() => {
  const button = [...document.querySelectorAll("button")].reverse().find((b) => label.test((b.getAttribute("aria-label") ?? b.textContent ?? "").trim()));
  assert.ok(button, String(label));
  button.click();
});
const rename = (name: string) => step(() => {
  const input = editor()!.querySelector("input")!;
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(input, name);
  input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
});

async function mount(t: TestContext) {
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/preview")) return Response.json({ occurrences: [{ utc: "2030-01-01T00:00:00Z", local: "2030-01-01T00:00:00" }], timezone: "UTC", dst_policy: null });
    if (url.includes("/s1/")) return Response.json({ runs: [], total_count: 0 });
    if (url.includes("/s1")) return Response.json(schedule);
    if (url.includes("lifecycle=paused")) return Response.json({ schedules: [], total_count: 0 });
    return Response.json({ schedules: [schedule], total_count: 1, runs: [], data: [], bots: [], models: [], occurrences: [] });
  });
  win.history.replaceState({ idx: 0, key: "one", usr: null }, "", "/before");
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={client}><BrowserRouter><Guards><Nav /><Routes>
    <Route path="/before" element={null} /><Route path="*" element={<SchedulesPage />} />
  </Routes><ConfirmHost /></Guards></BrowserRouter></QueryClientProvider>));
  t.after(async () => { await act(async () => root.unmount()); await settle(); host.remove(); client.clear(); });
  await step(() => { void go("/ops/schedules?id=s1"); });
}

test("Back closes the editor and the next Back leaves the page", async (t) => {
  await mount(t);
  for (let round = 0; round < 2; round++) {
    await press(/^Edit/);
    assert.ok(editor());
    await back();
    assert.ok(!editor());
    assert.equal(at(), "/ops/schedules?id=s1");
  }
  await back();
  assert.equal(at(), "/before");
});

test("Back asks before losing a changed draft; keeping it keeps the text", async (t) => {
  await mount(t);
  await press(/^Edit/);
  await rename("Evening note");
  await back();
  assert.match(windows().join("\n") + document.body.textContent, /Discard this schedule draft\?.*Your changes won’t be saved\./s);
  await press(/^Keep editing/);
  assert.equal(editor()!.querySelector("input")!.value, "Evening note");
  await back();
  await press(/^Discard/);
  assert.ok(!editor());
  assert.equal(at(), "/ops/schedules?id=s1");
  await back();
  assert.equal(at(), "/before");
});

test("one notice at a time: a save replaces what the buttons said, and an action replaces the save", async (t) => {
  await mount(t);
  const pause = async () => { await press(/^Pause$/); await press(/^Pause schedule/); };
  const notices = () => [...document.querySelectorAll(".schedules [role='status'],.schedules [role='alert']")].map((el) => el.textContent ?? "").filter((text) => /Saved|Paused/.test(text));
  await pause();
  assert.match(notices().join("|"), /^Paused\.[^|]*$/);
  await press(/^Edit/);
  await rename("Evening note");
  const save = () => editor()!.querySelector<HTMLButtonElement>("button[type='submit']")!;
  for (let i = 0; i < 30 && save().disabled; i++) await settle();
  await press(/^Save schedule/);
  assert.match(notices().join("|"), /^Saved “[^|]*$/);
  await pause();
  assert.match(notices().join("|"), /^Paused\.[^|]*$/);
});
