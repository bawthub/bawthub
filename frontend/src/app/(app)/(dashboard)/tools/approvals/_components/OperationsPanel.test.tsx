import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { Operation } from "@/lib/opsApi";

const window = new Window({ url: "http://localhost/" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  HTMLElement: { configurable: true, value: window.HTMLElement },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
mock.module("@/app/system/useLiveOpsJobs", { namedExports: { useCachedLiveOpsJobs: () => [] } });
mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => null } });
mock.module("./SystemFreezePanel", { defaultExport: () => null });
mock.module("./PolicyPreview", { defaultExport: () => null });

const operation = (slug: string, title: string, description: string | null, enabled = true) => ({
  id: slug, slug, title, description, enabled, risk_level: "low", args_schema_json: null,
}) as Operation;
const rows = [
  operation("app.restart", "Restart application", "Restart the web service"),
  operation("cache.clean", "Clear cache", "Remove expired entries"),
  operation("db.backup", "Save database", null, false),
];

test("catalog searches identifier, name and description immediately; clear restores rows and actions", async () => {
  const { default: OperationsPanel } = await import("./OperationsPanel");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const calls: string[] = [];
  const props = {
    jobs: [], jobId: null, holds: [], holdsError: null, stuckHolds: [], loading: false, now: Date.now(),
    onNew() {}, onReload() {}, onSeed() {},
    onRun: (op: Operation) => { calls.push(`run:${op.slug}`); },
    onEdit: (op: Operation) => { calls.push(`edit:${op.slug}`); },
    onToggle: (op: Operation) => { calls.push(`toggle:${op.slug}`); },
    onDelete: (op: Operation) => { calls.push(`delete:${op.slug}`); },
  };
  const render = async (operations = rows, loading = false) => {
    await act(async () => root.render(<OperationsPanel {...props} operations={operations} loading={loading} />));
  };
  try {
    await render();
    const input = host.querySelector<HTMLInputElement>('input[type="search"]');
    assert.ok(input);
    assert.equal(host.querySelector("label")?.htmlFor, input.id);
    const setValue = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    const search = async (text: string) => {
      await act(async () => {
        setValue.call(input, text);
        input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
      });
    };
    const count = () => host.querySelector('[role="status"]')?.textContent;
    const action = (title: string) => host.querySelector<HTMLButtonElement>(`button[title="${title}"]`)!;
    assert.equal(count(), "3 of 3 operations");
    await search("  APP.RESTART ");
    assert.equal(count(), "1 of 3 operations");
    await act(async () => action("Run now").click());
    await search("CLEAR CACHE");
    assert.equal(count(), "1 of 3 operations");
    await act(async () => action("Edit").click());
    await search("EXPIRED");
    assert.equal(count(), "1 of 3 operations");
    await act(async () => action("Disable").click());
    await act(async () => action("Remove from catalog").click());
    assert.deepEqual(calls, ["run:app.restart", "edit:cache.clean", "toggle:cache.clean", "delete:cache.clean"]);
    await search("db.backup");
    assert.equal(action("Operation is disabled").disabled, true);
    await search("not-a-real-operation");
    assert.equal(count(), "0 of 3 operations");
    assert.match(host.textContent!, /No operations match.*not-a-real-operation/);
    assert.match(host.textContent!, /Try a different name, identifier or description/);
    assert.equal(host.querySelectorAll('button[title="Run now"]').length, 0);
    // Prop updates from the existing live refresh retain and reapply the query.
    await render([...rows, operation("not-a-real-operation", "New live entry", "")]);
    assert.equal(count(), "1 of 4 operations");
    await render(rows);
    assert.equal(count(), "0 of 3 operations");
    const clear = [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear");
    assert.ok(clear);
    await act(async () => clear.click());
    assert.equal(count(), "3 of 3 operations");
    assert.ok(document.activeElement === input);
    await search("   ");
    assert.equal(count(), "3 of 3 operations");
    await render([], true);
    assert.equal(count(), "Loading operations…");
    assert.doesNotMatch(host.textContent!, /The catalog is empty|No operations match/);
    await render([]);
    assert.match(host.textContent!, /The catalog is empty/);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await window.happyDOM.abort();
  }
});
