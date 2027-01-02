import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { MemoryRouter } from "react-router-dom";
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
    if (url.endsWith("/topics/sources")) {
      return Response.json({ sources: [{ id: "feeds", label: "Publisher feeds", state: "used", paid: false }] });
    }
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
    await act(async () => root.render(<MemoryRouter><Fixture /></MemoryRouter>));
    await act(async () => button("Pause").click());
    assert.match(host.textContent ?? "", /No reports until you resume/);
    await act(async () => button("Resume").click());
    await act(async () => button("Change").click());
    assert.match(host.textContent ?? "", /Sources for this report: Publisher feeds\./);
    await act(async () => button("Save").click());
    await act(async () => button("Stop").click());
    assert.match(host.textContent ?? "", /Past reports and tasks are still here/);
    assert.ok(!button("Pause"), "nothing to pause once stopped");
    await act(async () => button("Change").click());
    await act(async () => button("Save").click());
    assert.match(host.textContent ?? "", /Stopped\./, "saving a stopped report's time doesn't start it");
    await act(async () => button("Start again").click());
    assert.match(host.textContent ?? "", /Next report: /);
    assert.deepEqual(changes, [{ state: "paused" }, { state: "on" }, { local_time: "07:00" }, { state: "stopped" },
      { local_time: "07:00" }, { state: "on" }], "a topic nobody changed isn't sent");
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
  handleTopicReport({ bot_id: "jo", user_id: "someone-else", report: { ...base, state: "stopped" } });
  assert.equal(useReportStore.getState().watches.jo, undefined);
  handleTopicReport({ bot_id: "jo", user_id: "Casey", report: { ...base, state: "paused" } });
  answer(Response.json({ report: base }));
  await read;
  assert.equal(useReportStore.getState().watches.jo?.state, "paused");
});

test("two bots read at once each keep their own answer", async (t) => {
  const { handleTopicReport, loadReport, useReportStore } = await setup();
  handleTopicReport({ bot_id: "jo", user_id: "casey", report: { ...base, topic: "tech" } });
  handleTopicReport({ bot_id: "kit", user_id: "casey", report: { ...base, bot_id: "kit", topic: "tech" } });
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

test("the chat's form keeps a typed topic when only the time changes", async (t) => {
  const { useReportStore } = await setup();
  const { default: ReportFooter } = await import("./ReportFooter");
  const { createRoot } = await import("react-dom/client");
  const report = { message_id: "m1" } as unknown as ReportWatch["report"];
  const typed = { ...base, topic: "ferret health", label: "ferret health", first: false, report };
  useReportStore.setState({ user: "casey", watches: { jo: typed } });
  const changes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    assert.equal(init?.method, "PUT", "the chat's form looks nothing up");
    changes.push(JSON.parse(String(init!.body)));
    return Response.json({ report: typed });
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const button = (label: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === label)!;
  const choose = (index: number, value: string) => act(async () => {
    const select = host.querySelectorAll("select")[index];
    select.value = value;
    select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
  });
  try {
    await act(async () => root.render(<ReportFooter bot="jo" messageId="m1" />));
    await act(async () => button("Change").click());
    assert.equal(host.querySelectorAll("input").length, 0);
    assert.equal(host.querySelector("select")!.value, "ferret health");
    await choose(1, "08:00");
    await act(async () => button("Save").click());
    await act(async () => button("Change").click());
    await choose(0, "Tech");
    await act(async () => button("Save").click());
    assert.deepEqual(changes, [{ local_time: "08:00" }, { topic: "tech", local_time: "07:00" }]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

for (const [state, label] of [["stopped", "Start again"], ["paused", "Resume"]] as const) {
  test(`${label} with the form open keeps its edits, and a refusal says so`, async (t) => {
    const { useReportStore, useReportWatch } = await setup();
    const { default: ReportControls } = await import("./ReportControls");
    const { createRoot } = await import("react-dom/client");
    useReportStore.setState({ user: "casey", watches: { jo: { ...base, state } } });
    const changes: unknown[] = [];
    let refuse = true;
    t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
      assert.equal(new Headers(init!.headers).get("X-BawtHub-Background"), "shown", "no second, general error pops up");
      if (refuse) return Response.json({ detail: "Not just now." }, { status: 503 });
      changes.push(JSON.parse(String(init!.body)));
      return Response.json({ report: { ...base, topic: "tech", label: "Tech", local_time: "08:00" } });
    });
    const Fixture = () => <ReportControls watch={useReportWatch("jo")!} pickOnly />;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    const button = (name: string) => [...host.querySelectorAll("button")].find((el) => el.textContent === name)!;
    try {
      await act(async () => root.render(<Fixture />));
      await act(async () => button("Change").click());
      for (const [index, value] of ["Tech", "08:00"].entries()) await act(async () => {
        const select = host.querySelectorAll("select")[index];
        select.value = value;
        select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
      });
      await act(async () => button(label).click());
      assert.equal(host.querySelector('[role="alert"]')?.textContent, "Not just now.");
      assert.equal(host.querySelectorAll("select")[1].value, "08:00", "the edits are still there to try again");
      refuse = false;
      await act(async () => button(label).click());
      assert.deepEqual(changes, [{ topic: "tech", local_time: "08:00", state: "on" }]);
      assert.ok(!host.querySelector("select"), "the form closes once saved");
      assert.match(host.textContent ?? "", /Next report: /);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
}

test("a typed topic says what it finds before it is used, and only for what is in the box now", async (t) => {
  await setup();
  const { default: TopicField } = await import("./TopicField");
  const { useTopicCheck } = await import("./useTopicCheck");
  const { createRoot } = await import("react-dom/client");
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    const topic = new URL(url, "http://localhost").searchParams.get("topic")!;
    asked.push(topic);
    return topic === "ferret health" ? Response.json({ topic, label: topic, ready_made: false, answered: true, count: 0 })
      : topic === "badgers" ? new Response("down", { status: 502 })
      : Response.json({ detail: "Keep the topic to 60 characters." }, { status: 422 });
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let refused: string | null = null, warns = false;
  function Form({ value }: { value: string }) {
    const check = useTopicCheck(value);
    ({ refused, warns } = check);
    return <TopicField value={value} onChange={() => {}} check={check} />;
  }
  const show = (value: string) => act(async () => root.render(<Form value={value} />));
  const settle = () => act(async () => { t.mock.timers.tick(1000); await new Promise((resolve) => setImmediate(resolve)); });
  const says = () => host.querySelector('[role="status"]')?.textContent ?? "";
  try {
    await show("ferret");
    await show("ferret health");
    assert.match(says(), /^Looking/);
    await settle();
    assert.deepEqual(asked, ["ferret health"], "a topic is looked up once the typing stops");
    assert.match(says(), /^Nothing about “ferret health” in a quick look/);
    assert.equal(warns, false, "an empty quick look is no reason to drop the topic");
    assert.equal(refused, null, "a topic with no stories can still be used");
    await show("badgers");
    await settle();
    assert.match(says(), /^The news search didn’t answer/, "a search that failed isn't an empty one");
    assert.equal(warns, true);
    assert.equal(refused, null, "nor does it stop the topic being used");
    await show("something far too long");
    assert.match(says(), /^Looking/, "the last topic's answer is gone");
    await settle();
    assert.equal(says(), "Keep the topic to 60 characters.");
    assert.equal(refused, says());
    await show("something shorter");
    assert.equal(refused, null, "only the refused topic is held back");
    await show("Space");
    await settle();
    assert.equal(asked.length, 3, "a ready-made topic needs no look");
    assert.equal(host.querySelector('button[aria-pressed="true"]')?.textContent, "🚀Space");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
