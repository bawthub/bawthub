import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { ReportWatch } from "@/lib/topicReports";

const window = new Window({ url: "http://localhost/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const base: ReportWatch = {
  bot_id: "jo", topic: "space", label: "Space", noun: "space", state: "on", cadence: "daily", local_time: "07:00",
  timezone: "America/New_York", next_at: "2030-01-01T12:00:00Z", phone_declined: false, weekly_offered: false, first: true,
  report: null, previous: null,
};

async function setup() {
  const store = await import("./reportStore");
  const { useAppStore } = await import("@/lib/useAppStore");
  useAppStore.setState({ selectedUser: "casey" });
  store.useReportStore.setState({ user: "", watches: {}, failed: {} });
  return { ...store, useAppStore };
}

test("the controls save each change and show what the server kept", async (t) => {
  const { useReportWatch, useReportLoader } = await setup();
  const { default: ReportControls } = await import("./ReportControls");
  const { createRoot } = await import("react-dom/client");
  let saved = base;
  let refuse = false;
  const changes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    assert.equal(url, "/api/chat/proxy/v1/topic-reports/jo?user_id=casey");
    if (init?.method === "PUT") {
      if (refuse) return Response.json({ detail: "That time isn’t on the clock." }, { status: 422 });
      const change = JSON.parse(String(init.body)) as Partial<ReportWatch>;
      changes.push(change);
      saved = { ...saved, ...change };
    }
    return Response.json({ report: saved });
  });
  function Fixture() {
    useReportLoader("jo");
    const watch = useReportWatch("jo");
    return watch ? <ReportControls watch={watch} /> : null;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label)!;
  try {
    await act(async () => root.render(<Fixture />));
    await act(async () => button("Pause").click());
    assert.match(host.textContent ?? "", /No reports until you resume/);
    await act(async () => button("Resume").click());
    await act(async () => button("Change").click());
    await act(async () => button("Save").click());
    await act(async () => button("Stop").click());
    assert.match(host.textContent ?? "", /Past reports and tasks are still here/);
    assert.ok(!button("Pause"), "nothing to pause once stopped");
    await act(async () => button("Start again").click());
    await act(async () => button("Save").click());
    assert.deepEqual(changes, [{ state: "paused" }, { state: "on" }, { topic: "space", local_time: "07:00" }, { state: "stopped" },
      { topic: "space", local_time: "07:00", state: "on" }]);
    refuse = true;
    await act(async () => button("Pause").click());
    assert.equal(host.querySelector('[role="alert"]')?.textContent, "That time isn’t on the clock.");
    assert.ok(button("Pause"), "a refused change shows as not made");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("an event is applied for its own person only, and a slow read never undoes it", async (t) => {
  const { handleTopicReport, loadReport, useReportStore } = await setup();
  let answer!: (value: Response) => void;
  t.mock.method(globalThis, "fetch", () => new Promise<Response>((resolve) => { answer = resolve; }));
  const read = loadReport("jo");
  handleTopicReport({ bot_id: "jo", user_id: "someone-else", report: { ...base, state: "stopped" }, message: null });
  assert.equal(useReportStore.getState().watches.jo, undefined);
  handleTopicReport({ bot_id: "jo", user_id: "Casey", report: { ...base, state: "paused" }, message: null });
  answer(Response.json({ report: base }));
  await read;
  assert.equal(useReportStore.getState().watches.jo?.state, "paused");
});

test("two bots read at once each keep their own answer", async (t) => {
  const { handleTopicReport, loadReport, useReportStore } = await setup();
  handleTopicReport({ bot_id: "jo", user_id: "casey", report: { ...base, topic: "tech" }, message: null });
  handleTopicReport({ bot_id: "kit", user_id: "casey", report: { ...base, bot_id: "kit", topic: "tech" }, message: null });
  t.mock.method(globalThis, "fetch", async (url: string) =>
    Response.json({ report: { ...base, bot_id: url.includes("/kit?") ? "kit" : "jo", topic: "sports" } }));
  await Promise.all([loadReport("jo"), loadReport("kit")]);
  assert.deepEqual(Object.values(useReportStore.getState().watches).map((watch) => watch?.topic), ["sports", "sports"]);
});

test("a failed read is shown as failed until one works", async (t) => {
  const { loadReport, useReportStore } = await setup();
  let ok = false;
  t.mock.method(globalThis, "fetch", async () => (ok ? Response.json({ report: null }) : Response.json({}, { status: 503 })));
  await loadReport("jo");
  assert.equal(useReportStore.getState().failed.jo, true);
  ok = true;
  await loadReport("jo");
  assert.deepEqual(useReportStore.getState().failed, {});
  assert.equal(useReportStore.getState().watches.jo, null, "this bot makes no reports");
});

test("a report's controls are under its chat message, except beside the start page that has them", async () => {
  const { useReportStore } = await setup();
  const { useStartPane } = await import("./startPane");
  const { default: ReportFooter } = await import("./ReportFooter");
  const { createRoot } = await import("react-dom/client");
  const report = { message_id: "m1" } as unknown as ReportWatch["report"];
  useReportStore.setState({ user: "casey", watches: { jo: { ...base, first: false, report } } });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ReportFooter bot="jo" messageId="m1" />));
    assert.match(host.textContent ?? "", /Pause/);
    await act(async () => useStartPane.setState({ bot: "jo" }));
    assert.equal(host.textContent, "");
    await act(async () => useStartPane.setState({ bot: "kit" }));
    assert.match(host.textContent ?? "", /Pause/);
  } finally {
    await act(async () => root.unmount());
    useStartPane.setState({ bot: null });
    host.remove();
  }
});
