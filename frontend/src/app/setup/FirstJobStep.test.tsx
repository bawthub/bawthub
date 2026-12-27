import assert from "node:assert/strict";
import test from "node:test";
import React, { act, useState } from "react";
import { Window } from "happy-dom";
import { chosenFirstJob, type FirstJobDraft } from "./firstJob";

const window = new Window({ url: "http://localhost/setup" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("a topic is picked by the person, by mouse or keys, and Nothing yet has no time", async () => {
  const { createRoot } = await import("react-dom/client");
  const { FirstJobStep } = await import("./FirstJobStep");
  const { useTopicCheck } = await import("@/app/start/useTopicCheck");
  let draft: FirstJobDraft = { local_time: "07:00", timezone: "America/New_York" };
  function Fixture() {
    const [value, setValue] = useState(draft);
    draft = value;
    return <FirstJobStep value={value} onChange={setValue} check={useTopicCheck(value.topic ?? "")} use={{ report: "Each report is one short request on your Claude plan." }} />;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const radio = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((el) => el.textContent?.includes(label))!;
  const checked = () => [...host.querySelectorAll('[role="radio"][aria-checked="true"]')].length;
  try {
    await act(async () => root.render(<Fixture />));
    assert.equal(checked(), 0, "nothing is picked for the person");
    assert.equal(host.querySelectorAll('[role="radio"][tabindex="0"]').length, 1, "Tab still reaches the choices");
    assert.match(host.textContent ?? "", /one short request on your Claude plan/);

    await act(async () => radio("Space").click());
    assert.equal(chosenFirstJob(draft)?.topic, "space");
    assert.equal(host.querySelector("input")?.value, "Space", "the box shows what was picked");
    await act(async () => { radio("Space").dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }) as unknown as Event); });
    assert.equal(chosenFirstJob(draft)?.topic, "tech");

    await act(async () => radio("Nothing yet").click());
    assert.equal(draft.topic, null);
    assert.equal(checked(), 1);
    assert.equal(host.querySelector("input")?.value, "");
    assert.ok(host.querySelector("select") === null, "no report, so no time to pick");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
