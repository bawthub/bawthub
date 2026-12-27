import { mountTest } from "@/lib/testing/mountTest";
import { win } from "@/lib/testing/dom";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test from "node:test";
import React, { act } from "react";
import AnimationTriggersAdmin from "./AnimationTriggersAdmin";

test("a refused edit says why and puts the saved row back", async (t) => {
  const saved = [
    { id: 1, name: "Wave", description: "hello", enabled: true, sort_order: 0 },
    { id: 2, name: "Bow", description: null, enabled: true, sort_order: 1 },
  ];
  const writes: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return Response.json(saved);
    writes.push(JSON.parse(String(init.body)));
    return Response.json({ error: "Too long" }, { status: 400 });
  });
  const { host } = await mountTest(<AnimationTriggersAdmin />);
  await act(async () => host.querySelector<HTMLElement>(".cursor-pointer")!.click());

  const description = host.querySelector("input")!;
  Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")!.set!.call(description, "goodbye");
  await act(async () => { description.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event); });
  assert.equal(host.querySelector("input")!.value, "goodbye");
  await until(() => host.textContent!.includes("Too long") && host.querySelector("input")!.value === "hello");

  assert.deepEqual(writes, [{ description: "goodbye" }], "only the edited field is sent");
  assert.match(host.textContent!, /Wave: Too long/);
  assert.equal(host.querySelector("input")!.value, "hello");
});
