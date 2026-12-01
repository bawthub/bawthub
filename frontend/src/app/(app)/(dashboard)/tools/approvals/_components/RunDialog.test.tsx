import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { Operation } from "../_lib/types";
import RunDialog from "./RunDialog";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

test("selected release description and full frozen-scope authority are shown in the same Run dialog; high-risk slug remains required", async () => {
  const originalFetch = globalThis.fetch;
  // Policy preview only; every request stays in the deterministic fixture.
  globalThis.fetch = async () => Response.json({ action: "require_approval", subject: "fixture" });
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const runs: Record<string, unknown>[] = [];
  const operation = {
    slug: "example.release", executor_kind: "release", title: "Release production", description: "Selected catalog release description",
    risk_level: "high", args_defaults_json: '{"release_task":"TASK-1947"}', args_schema_json: null,
  } as Operation;
  try {
    await act(async () => root.render(<RunDialog operation={operation} busy={false} onCancel={() => {}} onRun={(args) => runs.push(args)} />));
    const dialog = document.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
    const text = dialog.textContent ?? "";
    assert.match(text, /Selected catalog release description/);
    assert.match(text, /Run authorizes the build and conditional production deployment/);
    assert.match(text, /source and target frozen by the server at submission/);
    assert.match(text, /changed production baseline or scope is refused/);
    assert.match(text, /Rollback is a separate action/);
    assert.match(text, /No second approval is needed/);
    assert.doesNotMatch(text, /Production deployment will require a separate approval/);
    const run = [...document.querySelectorAll("button")].find((button) => button.textContent?.trim() === "Run now");
    assert.ok(run);
    assert.equal(run.disabled, true);
    const confirmation = document.querySelector<HTMLInputElement>("input");
    assert.ok(confirmation);
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    assert.ok(setter);
    await act(async () => {
      setter.call(confirmation, operation.slug);
      confirmation.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      confirmation.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
    assert.equal(run.disabled, false);
    await act(async () => run.click());
    assert.deepEqual(runs, [{ release_task: "TASK-1947" }]);
    assert.equal(document.querySelectorAll('[role="dialog"]').length, 1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    globalThis.fetch = originalFetch;
  }
});
