import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { applyBoneMappingChange, parseBoneMappingChange, type BoneMappingFields } from "@/lib/boneMappingChange";
import type { ModelBoneData } from "@/app/avatar/modelBoneExtractor";

const window = new Window({ url: "http://localhost/avatar" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  Node: { configurable: true, value: window.Node },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

const morph = (morphName: string) => ({ key: `Face::${morphName}`, meshName: "Face", morphName });
const GLB: ModelBoneData = {
  modelType: "glb", rigType: "unknown", allBoneNames: ["Hips", "Head", "Skull"],
  allMorphTargets: [morph("jawOpen"), morph("Blink"), morph("Smile")],
};
const VRM: ModelBoneData = {
  modelType: "vrm", rigType: "vroid", allBoneNames: ["Root", "Skull"],
  allMorphTargets: GLB.allMorphTargets, vrmHumanoidMapping: { hips: "Root", head: "Skull" },
};
let model = GLB;
mock.module("@/app/avatar/modelBoneExtractor", { namedExports: { extractModelBones: async () => model } });

let stored: BoneMappingFields & { id: string } | null = null;
let failSave = false, failRead = false;
mock.method(console, "error", () => {});
mock.method(globalThis, "fetch", async (_url: unknown, init?: RequestInit) => {
  if (init?.method !== "PUT") return failRead ? new Response("{}", { status: 500 }) : Response.json(stored ?? {});
  if (failSave) return new Response("{}", { status: 503 });
  const change = parseBoneMappingChange(JSON.parse(String(init.body)));
  assert.ok(typeof change !== "string", String(change));
  stored = { id: "row", ...applyBoneMappingChange(stored, change) };
  return Response.json(stored);
});

let unmount = async () => {};
afterEach(async () => {
  await unmount();
  model = GLB; stored = null; failSave = failRead = false;
});

async function open(isVrm = false) {
  const { default: BonesTab } = await import("./BonesTab");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const applied: unknown[] = [];
  const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 5)); });
  await act(async () => root.render(<BonesTab
    modelPath={isVrm ? "/a.vrm" : "/a.glb"} isVrm={isVrm}
    onMorphTargetOverrideChange={(change) => applied.push(change)} onMorphPreview={() => {}} onBoneTest={() => {}}
  />));
  await settle();
  unmount = async () => { await act(async () => root.unmount()); host.remove(); unmount = async () => {}; };
  const button = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent!.trim() === text)!;
  const click = async (el: Element) => { await act(async () => (el as HTMLElement).click()); await settle(); };
  /** The list showing which bone or shape a row uses. */
  const picker = (label: string) => host.querySelector(`[role="combobox"][aria-label="${label}"]`)!;
  /** Options are drawn on the page body, not in the tab. */
  const pick = async (label: string, choice: string) => {
    await click(picker(label));
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.querySelector(`[title="${choice}"]`))!;
    assert.ok(!host.contains(option));
    await click(option);
  };
  return { host, button, click, picker, pick, applied };
}

test("bones and lip-sync shapes save together, and Reset returns to what was saved", async () => {
  const tab = await open();
  await tab.click([...tab.host.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Core Body"))!);
  assert.equal(tab.picker("Head").textContent, "Head", "guessed by name");
  assert.equal(tab.button("Reset").disabled, true);

  await tab.pick("Head", "Skull");
  await tab.click(tab.button("Reset"));
  assert.equal(tab.picker("Head").textContent, "Head", "nothing saved yet: back to the guess");

  await tab.pick("Head", "Skull");
  await tab.pick("Mouth open", "Smile");
  await tab.click(tab.button("Save"));
  assert.deepEqual([stored!.mapping.Head, stored!.morphTargets.mouthOpen], ["Skull", "Face::Smile"]);
  assert.deepEqual(tab.applied, [{ mouthOpen: "Face::Smile", blink: "Face::Blink" }]);

  await tab.click(tab.button("Auto"));
  assert.deepEqual([tab.picker("Head").textContent, tab.picker("Mouth open").textContent], ["Head", "jawOpen"]);
  await tab.click(tab.button("Reset"));
  assert.deepEqual([tab.picker("Head").textContent, tab.picker("Mouth open").textContent], ["Skull", "Smile"]);
  assert.equal(tab.button("Save").disabled, true);
});

test("a VRM's bones are shown but not changed or stored", async () => {
  model = VRM;
  const tab = await open(true);
  await tab.click([...tab.host.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Core Body"))!);
  assert.ok(!tab.picker("Head"), "plain text, not a list");
  assert.match(tab.host.querySelector('[title="Head"]')!.parentElement!.textContent!, /^HeadSkullTEST$/);
  await tab.pick("Mouth open", "Smile");
  await tab.click(tab.button("Save"));
  assert.deepEqual(stored!.mapping, {});
  assert.equal(stored!.morphTargets.mouthOpen, "Face::Smile");
});

test("a model with no shapes can still save its bones", async () => {
  model = { ...GLB, allMorphTargets: [] };
  const tab = await open();
  await tab.click(tab.button("Auto"));
  await tab.click(tab.button("Save"));
  assert.equal(stored!.mapping.Hips, "Hips");
});

test("a save keeps what another window saved meanwhile, and shows it", async () => {
  stored = { id: "row", mapping: { Hips: "Hips", Head: "Head" }, morphTargets: { mouthOpen: "Face::jawOpen" } };
  const tab = await open();
  await tab.click([...tab.host.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Core Body"))!);
  stored = { ...stored, mapping: { Hips: "Skull", Head: "Head" }, morphTargets: { mouthOpen: "Face::jawOpen", blink: "Face::Blink" } };
  await tab.pick("Head", "Skull");
  await tab.pick("Mouth open", "Smile");
  await tab.click(tab.button("Save"));
  assert.deepEqual([stored.mapping, stored.morphTargets], [
    { Hips: "Skull", Head: "Skull" }, { mouthOpen: "Face::Smile", blink: "Face::Blink" },
  ]);
  assert.equal(tab.picker("Hips").textContent, "Skull");
  assert.deepEqual(tab.applied, [stored.morphTargets]);
  assert.equal(tab.button("Save").disabled, true);
});

test("a failed save keeps the edit; an unreadable saved mapping can't be saved over", async () => {
  let tab = await open();
  await tab.pick("Mouth open", "Smile");
  failSave = true;
  await tab.click(tab.button("Save"));
  assert.match(tab.host.textContent!, /Save failed/);
  assert.equal(tab.button("Save").disabled, false);
  assert.deepEqual(tab.applied, []);
  await unmount();

  failRead = true;
  tab = await open();
  assert.match(tab.host.textContent!, /Couldn't load this avatar's saved bone mapping/);
  assert.ok(!tab.button("Save"));
  failRead = false;
  await tab.click(tab.host.querySelector('[aria-label="Retry loading the bones"]')!);
  assert.doesNotMatch(tab.host.textContent!, /Couldn't load/);
  assert.ok(tab.button("Save"));
});
