import { mountTest } from "@/lib/testing/mountTest";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test, { beforeEach, mock } from "node:test";
import React, { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emitAppEvent } from "@/lib/appEvents";
import { reportBody } from "@/lib/bugReports";
import { call } from "@/app/chat/toolResults/testRender";

const win = window as unknown as Record<string, unknown>;
for (const name of ["Node", "Event", "KeyboardEvent", "HTMLInputElement", "HTMLTextAreaElement", "ResizeObserver", "MutationObserver"]) {
  Object.defineProperty(globalThis, name, { configurable: true, value: win[name] });
}
for (const name of ["requestAnimationFrame", "cancelAnimationFrame", "getComputedStyle"]) {
  Object.defineProperty(globalThis, name, { configurable: true, value: (win[name] as () => unknown).bind(window) });
}
mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: { name: "Jo", avatar: "🦊" } }), useBots: () => ({ bots: [] }) } });
mock.module("@/lib/bots/useBotColors", { namedExports: { useBotColors: () => ({}) } });
mock.module("@/lib/notifications/liveRefresh", { namedExports: { useLiveRefresh: () => {} } });

const HOST = { version: "1.2.3", platform: "linux-x64", install: "docker" };
const DRAFT = {
  receipt: "BR-1", bot_id: "jo", state: "draft", title: "Notes vanish", asked: "Save notes", happened: "Gone", expected: "Kept", error: "",
  sent_body: null as string | null, known_state: null, fixed_in: null, url: "https://bugs.example.com/v1/reports", headers: { Host: "bugs.example.com" },
};
let report = { ...DRAFT };
let sent: string[] = [];
let reply: () => Response = () => Response.json({ state: "sent" });
mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input);
  if (url.endsWith("/bug-reports/host")) return Response.json(HOST);
  if (url.endsWith("/send")) { sent.push((JSON.parse(String(init?.body)) as { body: string }).body); return reply(); }
  if (url.endsWith("/decline")) return Response.json({ state: "declined" });
  return Response.json(report);
});

const load = async () => {
  const [{ default: Popup }, { default: Card, draftedBugReport }, hook] = await Promise.all([
    import("./BugReportPopup"), import("@/app/chat/BugReportCard"), import("./useBugReport"),
  ]);
  return { Popup, Card, draftedBugReport, ...hook };
};
const page = (element: React.ReactNode) => <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } })}>{element}</QueryClientProvider>;
const button = (name: string) => [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === name);
const press = (name: string) => act(async () => { const el = button(name); assert.ok(el, name); el.click(); });
const type = (label: string, value: string) => act(async () => {
  const box = document.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${label}"]`);
  assert.ok(box);
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value")!.set!.call(box, value);
  box.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(async () => {
  report = { ...DRAFT };
  sent = [];
  reply = () => Response.json({ state: "sent" });
  (await load()).useBugReportStore.setState({ receipt: null, edits: {} });
});

test("what is sent is exactly the raw text on screen, edits included", async () => {
  const { Popup } = await load();
  let closed = 0;
  await mountTest(page(<Popup receipt="BR-1" onClose={() => { closed++; }} />));
  await until(() => !!document.querySelector('[data-testid="raw-request"]'));
  await type("What happened", "All of them went");
  const raw = document.querySelector('[data-testid="raw-request"]')!.textContent!;
  assert.match(raw, /^POST https:\/\/bugs\.example\.com\/v1\/reports\n/);
  assert.equal(sent.length, 0);
  await press("Send to BawtHub");
  await until(() => closed > 0);
  assert.deepEqual(sent, [reportBody("BR-1", { ...DRAFT, happened: "All of them went" }, HOST)]);
  assert.ok(raw.endsWith(sent[0]));
});

test("closing keeps the edits, and a report without its needed parts can't go", async () => {
  const { Popup } = await load();
  const first = await mountTest(page(<Popup receipt="BR-1" onClose={() => {}} />));
  await until(() => !!document.querySelector("textarea"));
  await type("What should happen", "");
  assert.equal(button("Send to BawtHub")!.disabled, true);
  await type("What should happen", "Still there");
  await first.unmount();
  await mountTest(page(<Popup receipt="BR-1" onClose={() => {}} />));
  await until(() => !!document.querySelector("textarea"));
  assert.equal(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What should happen"]')!.value, "Still there");
});

test("text cleaned on the way is shown again before anything goes", async () => {
  const { Popup } = await load();
  let closed = 0;
  await mountTest(page(<Popup receipt="BR-1" onClose={() => { closed++; }} />));
  await until(() => !!document.querySelector('[data-testid="raw-request"]'));
  const { title, asked, expected, error } = DRAFT;
  reply = () => Response.json({ detail: { code: "cleaned", fields: { title, asked, expected, error, happened: "[path] is gone" } } }, { status: 409 });
  await press("Send to BawtHub");
  await until(() => document.body.textContent!.includes("Nothing was sent."));
  assert.equal(document.querySelector<HTMLTextAreaElement>('textarea[aria-label="What happened"]')!.value, "[path] is gone");
  assert.equal(closed, 0);
});

test("a report that may have arrived can only go again unchanged", async () => {
  const { Popup } = await load();
  report = { ...DRAFT, title: "Draft now differs", sent_body: reportBody("BR-1", DRAFT, HOST) };
  await mountTest(page(<Popup receipt="BR-1" onClose={() => {}} />));
  await until(() => !!button("Send again"));
  assert.equal(document.querySelectorAll("textarea").length, 0);
  assert.ok(button("Don’t retry") && !button("Don’t send"));
  await press("Send again");
  assert.deepEqual(sent, [report.sent_body]);
});

test("a report sent from another window shows the text that window sent", async () => {
  const { useBugReportStore } = await load();
  const { default: Host } = await import("./BugReportHost");
  useBugReportStore.setState({ receipt: "BR-1" });
  await mountTest(page(<Host />));
  await until(() => !!document.querySelector("textarea"));
  await type("What happened", "Typed here, never sent");
  const body = reportBody("BR-1", { ...DRAFT, happened: "Edited over there" }, HOST);
  const raw = () => document.querySelector('[data-testid="raw-request"]')!.textContent!;
  const event = { receipt: "BR-1", bot_id: "jo", user_id: "sam", title: "T", new: false };
  for (const state of ["unsure", "sent"]) {
    await act(async () => emitAppEvent("app:bug-report-changed", { ...event, state, sent_body: body }));
    await until(() => raw().endsWith(body));
    assert.equal(document.querySelectorAll("textarea").length, 0);
    assert.ok(!document.body.textContent!.includes("Typed here, never sent"));
  }
  assert.match(document.body.textContent!, /Everything that was sent/);
});

test("a new report opens once, in its own chat, and never over a popup or someone's writing", async () => {
  const { useOfferBugReport, useBugReportStore } = await load();
  const Chat = ({ bot }: { bot: string | null }) => { useOfferBugReport(bot, "sam"); return <textarea />; };
  const { host, rerender } = await mountTest(<Chat bot="jo" />);
  const offer = async (receipt: string, over = {}) => {
    await act(async () => emitAppEvent("app:bug-report-changed", { receipt, bot_id: "jo", user_id: "sam", title: "T", state: "draft", new: true, ...over }));
    const opened = useBugReportStore.getState().receipt;
    useBugReportStore.getState().close();
    return opened;
  };
  assert.equal(await offer("BR-a", { bot_id: "al" }), null);
  assert.equal(await offer("BR-a", { user_id: "pat" }), null);
  assert.equal(await offer("BR-a", { new: false }), null);
  const box = host.querySelector("textarea")!;
  box.focus();
  box.value = "half a sentence";
  assert.equal(await offer("BR-a"), null);
  box.value = "";
  const popup = document.body.appendChild(document.createElement("div"));
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-modal", "true");
  assert.equal(await offer("BR-a"), null);
  popup.remove();
  await rerender(<Chat bot={null} />);
  assert.equal(await offer("BR-a"), null);
  await rerender(<Chat bot="jo" />);
  assert.equal(await offer("BR-a"), "BR-a");
  assert.equal(await offer("BR-a"), null);
});

test("only a drafted report gets the row, which opens it and says how it ended", async () => {
  const { Card, draftedBugReport, useBugReportStore, patchBugReport } = await load();
  const drafted = call("mcp__bawthub__bug_report", JSON.stringify({ status: "drafted", receipt: "BR-1" }), { title: "Notes vanish" });
  assert.equal(draftedBugReport(drafted), "BR-1");
  assert.equal(draftedBugReport({ ...drafted, result: JSON.stringify({ status: "known", receipt: "BR-1" }) }), null);
  assert.equal(draftedBugReport({ ...drafted, name: "Bash" }), null);

  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const { host } = await mountTest(<QueryClientProvider client={client}><Card call={drafted} receipt="BR-1" anchor="a" shapeKey="s" /></QueryClientProvider>);
  await until(() => host.textContent!.includes("Review"));
  await act(async () => host.querySelector<HTMLElement>('[role="button"]')!.click());
  assert.equal(useBugReportStore.getState().receipt, "BR-1");
  const status = () => host.querySelector('[role="status"]')?.textContent ?? "";
  await act(async () => patchBugReport(client, "BR-1", { state: "declined" }));
  await until(() => status().startsWith("Not sent. "));
  await act(async () => patchBugReport(client, "BR-1", { sent_body: reportBody("BR-1", DRAFT, HOST) }));
  await until(() => status().startsWith("Not sent again. The first attempt may still arrive."));
  await act(async () => patchBugReport(client, "BR-1", { state: "sent" }));
  await until(() => !!host.querySelector('[role="status"]'));
  assert.match(host.querySelector('[role="status"]')!.textContent!, /Receipt: BR-1 · Jo can check/);
});
