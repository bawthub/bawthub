import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { ReportSource } from "./ReportSources";

const window = new Window({ url: "http://localhost/start" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  localStorage: { configurable: true, value: window.localStorage },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

type State = ReportSource["state"];
const LABELS = { tavily: "Tavily", brave: "Brave Search", duckduckgo: "DuckDuckGo", feeds: "News feeds", x: "X (Twitter)" };
const list = (states: Partial<Record<keyof typeof LABELS, State>>): ReportSource[] =>
  (Object.keys(states) as (keyof typeof LABELS)[]).map((id) => ({
    id, label: LABELS[id], state: states[id]!, paid: ["tavily", "brave", "x"].includes(id),
  }));

test("each source is named under what a report does with it", async () => {
  const { sourceNotes } = await import("./ReportSources");
  const said = (states: Parameters<typeof list>[0]) => {
    const { used, notes } = sourceNotes(list(states));
    return [used, ...notes.map((note) => note.text)];
  };
  assert.deepEqual(said({ tavily: "not_connected", brave: "not_connected", duckduckgo: "used", feeds: "used", x: "not_connected" }),
    ["DuckDuckGo and News feeds.", "Not set up: Tavily, Brave Search, and X (Twitter)."]);
  assert.deepEqual(said({ tavily: "not_connected", brave: "used", duckduckgo: "off", feeds: "off", x: "asked" }),
    ["Brave Search.", "Paid searches: Brave Search.", "Backup: DuckDuckGo.", "Not set up: Tavily.", "Turned off: News feeds.",
      "Only when asked, so not in reports: X (Twitter)."]);
  assert.deepEqual(said({ tavily: "used", brave: "used", duckduckgo: "used", feeds: "used", x: "used" }),
    ["Tavily, Brave Search, DuckDuckGo, News feeds, and X (Twitter).", "Paid searches: Tavily, Brave Search, and X (Twitter)."]);
  assert.deepEqual(said({ duckduckgo: "off", feeds: "off" }), ["none right now.", "Turned off: DuckDuckGo and News feeds."]);
  assert.deepEqual(sourceNotes(list({ brave: "refused", feeds: "used" })).notes, [{ text: "Key not accepted: Brave Search.", warn: true }]);
});

test("a list that can't load says so and can be tried again", async (t) => {
  const { default: ReportSources } = await import("./ReportSources");
  const { createRoot } = await import("react-dom/client");
  let ok = false;
  t.mock.method(globalThis, "fetch", async (url: string) => {
    assert.equal(url, "/api/chat/proxy/v1/topic-reports/topics/sources");
    return ok ? Response.json({ sources: list({ feeds: "used", brave: "not_connected" }) }) : Response.json({}, { status: 503 });
  });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ReportSources link={false} />));
    assert.match(host.textContent ?? "", /Couldn’t check which sources/);
    assert.doesNotMatch(host.textContent ?? "", /Sources for this report/);
    ok = true;
    await act(async () => host.querySelector("button")!.click());
    assert.match(host.textContent ?? "", /Sources for this report: News feeds\.Not set up: Brave Search\./);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
