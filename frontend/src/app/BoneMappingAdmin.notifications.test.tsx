import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { useNotificationStore } from "./notifications/useNotificationStore";

const window = new Window({ url: "http://localhost/tools/bone-mapping" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
// Exercise the real page handlers without WebGL, asset downloads or live writes.
mock.module("@react-three/fiber", { namedExports: { Canvas: () => null, useFrame: () => {}, useLoader: () => {} } });
mock.module("@react-three/drei", { namedExports: { OrbitControls: () => null, Environment: () => null } });
const fetchModels = () => {};
mock.module("./useAvatarStore", { namedExports: { useAvatarStore: () => ({
  availableModels: [{ name: "Fixture", path: "/fixture.glb" }], fetchModels,
}) } });
mock.module("@/lib/ui", { namedExports: { Select: ({ value, onChange, options }: {
  value: string; onChange: (value: string) => void; options: { value: string; label: string }[];
}) => <select value={value} onChange={event => onChange(event.target.value)}>
  {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
</select> } });
let failLoad = false;
mock.module("@/lib/modelBoneExtractor", { namedExports: { extractModelBones: async () => {
  if (failLoad) throw new Error("Fixture model load failed");
  return { modelType: "glb", rigType: "unknown", allBoneNames: [], boneHierarchy: [], allMorphTargets: [] };
} } });
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });

test("bone mapping save success/failure use shared notifications; model load errors stay inline", async t => {
  useNotificationStore.setState({ notifications: [], history: [] });
  let failSave = true;
  let failRead = false;
  let failureStatus = 409;
  t.mock.method(console, "error", () => {});
  const requests = t.mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
    if (init?.method === "PUT") return new Response(JSON.stringify(failSave
      ? { error: "Fixture save refused" }
      : { id: "fixture", mapping: {} }), { status: failSave ? failureStatus : 200 });
    return failRead ? new Response("{}", { status: 500 }) : new Response("null");
  });
  const { default: BoneMappingAdmin } = await import("./BoneMappingAdmin");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  const button = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(b => b.textContent?.trim() === text)!;
  const choose = async (value: string) => {
    await act(async () => {
      const select = host.querySelector("select")!;
      select.value = value; select.dispatchEvent(new window.Event("change", { bubbles: true }) as unknown as Event);
    });
    await settle();
  };
  try {
    await act(async () => root.render(<BoneMappingAdmin />));
    await choose("/fixture.glb");
    await act(async () => button("Auto-Map").click());
    await act(async () => button("Save").click()); await settle();
    assert.equal(useNotificationStore.getState().notifications[0]?.message, "Fixture save refused");
    assert.equal(useNotificationStore.getState().notifications[0]?.tone, "error");
    assert.doesNotMatch(host.textContent!, /Fixture save refused/);
    assert.equal(button("Save").disabled, false, "failed save keeps edits retryable");
    failureStatus = 503;
    await act(async () => button("Save").click()); await settle();
    assert.equal(useNotificationStore.getState().notifications.length, 1, "global 5xx feedback is not duplicated locally");
    failSave = false;
    await act(async () => button("Save").click()); await settle();
    assert.equal(useNotificationStore.getState().notifications.at(-1)?.message, "Bone mapping saved.");
    assert.equal(button("Save").disabled, true);
    assert.equal(requests.mock.calls.filter(call => call.arguments[1]?.method === "PUT").length, 3);
    await choose("");
    failLoad = true;
    await choose("/fixture.glb");
    assert.match(host.textContent!, /Fixture model load failed/);
    assert.equal(useNotificationStore.getState().notifications.length, 2, "load failure never emits a toast");
    // An unreadable saved mapping must not look like "none saved": the next save would replace it.
    failLoad = false; failRead = true;
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Retry loading the avatar"]')!.click()); await settle();
    assert.match(host.textContent!, /Couldn't load this avatar's saved bone mapping/);
    assert.ok(!button("Save") || button("Save").disabled, "nothing can be saved over it");
    failRead = false;
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Retry loading the avatar"]')!.click()); await settle();
    assert.doesNotMatch(host.textContent!, /Couldn't load/);
  } finally {
    await act(async () => root.unmount()); host.remove();
    useNotificationStore.setState({ notifications: [], history: [] }); failLoad = false;
  }
});
