import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { act } from "react";
import { Window } from "happy-dom";

const window = new Window({ url: "http://localhost/tasks" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  HTMLInputElement: { configurable: true, value: window.HTMLInputElement },
  HTMLTextAreaElement: { configurable: true, value: window.HTMLTextAreaElement },
  Event: { configurable: true, value: window.Event },
  KeyboardEvent: { configurable: true, value: window.KeyboardEvent },
  getComputedStyle: { configurable: true, value: window.getComputedStyle.bind(window) },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => window.close());

type StatusChange = import("./BlockedReasonDialog").StatusChange;
let useBlockedStatusChange: typeof import("./BlockedReasonDialog").useBlockedStatusChange;
// react-dom decides at load whether the DOM supports input events, so load it after the globals.
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ useBlockedStatusChange } = await import("./BlockedReasonDialog"));
});

function Harness({ apply, onReady }: { apply: (c: StatusChange) => Promise<string | null>; onReady: (change: (s: "WAITING") => void) => void }) {
  const { change, dialog } = useBlockedStatusChange("TASK-1", apply);
  onReady(change);
  return <>{dialog}</>;
}

function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
}

test("picking WAITING asks for waitingOn and a reason before PATCHing, and a rejected PATCH is shown", async () => {
  const applied: StatusChange[] = [];
  let reply: string | null = "waitingOn is required";
  let change!: (s: "WAITING") => void;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<Harness apply={async (c) => { applied.push(c); return reply; }} onReady={(c) => { change = c; }} />);
  });

  await act(async () => change("WAITING"));
  assert.deepEqual(applied, [], "WAITING is not sent bare");
  const submit = [...document.querySelectorAll("button")].find((b) => b.textContent === "Mark waiting")!;
  assert.ok(submit, "the waiting dialog is open");
  assert.equal(submit.disabled, true);

  const restart = document.querySelector<HTMLInputElement>("input[value='RESTART']")!;
  await act(async () => restart.click());
  await act(async () => typeInto(document.querySelector("textarea")!, "  bridge restart "));
  assert.equal(submit.disabled, false);
  await act(async () => submit.click());

  assert.deepEqual(applied, [{ status: "WAITING", waitingOn: "RESTART", waitingReason: "bridge restart" }]);
  assert.match(document.querySelector("[role='alert']")?.textContent ?? "", /Couldn’t change TASK-1: waitingOn is required/);

  reply = null;
  await act(async () => root.unmount());
  container.remove();
});
