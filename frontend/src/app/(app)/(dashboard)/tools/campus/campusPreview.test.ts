import assert from "node:assert/strict";
import test from "node:test";

import {
  EMPTY_CAMPUS, MANSION_RUNTIME, applyEvent, applySnapshot, housePlace, parseCampusEvent, runtimePlace,
  type CampusSnapshot, type HousePreview, type HousePreviewChanged,
} from "./campusModel";
import { hostLabel, placePreview, previewLinkable, previewOpenUrl, previewTone } from "./campusPreview";

const SERVING: HousePreview = {
  up: true, checkout: "/dev/.worktrees/.wt-bawthub-nova-TASK-7", repo: "bawthub",
  branch: "nova/task-7-x", commit: "abc1234", task: "TASK-7",
};

function snap(extra: Partial<CampusSnapshot> = {}): CampusSnapshot {
  return {
    seq: 10, ts: "t", pool_configured: true, bots: [],
    mansion: { preview_host: "https://dev.example.test" },
    houses: [
      { id: "h1", harness: "claude-code", state: "up", configured: true, tenants: ["fixture-a"], preview_host: "https://dev1.example.test", preview: SERVING },
      { id: "h2", harness: "claude-code", state: "up", configured: true, tenants: ["fixture-b"], preview_host: "https://dev2.example.test", preview: null },
    ],
    ...extra,
  };
}

function previewEvent(seq: number, house: string, preview: HousePreview | null): HousePreviewChanged {
  return { _type: "house_preview_changed", event_id: `p${seq}`, seq, ts: "t", house_id: house, preview };
}

test("the snapshot's preview and mansion origin come straight from the feed", () => {
  const state = applySnapshot(EMPTY_CAMPUS, snap());
  assert.deepEqual(placePreview(state, runtimePlace(MANSION_RUNTIME)), { host: "https://dev.example.test", shared: true });
  const h1 = placePreview(state, housePlace("h1"))!;
  assert.equal(h1.host, "https://dev1.example.test");
  assert.equal(previewTone(h1), "live");
  assert.equal(previewTone(placePreview(state, housePlace("h2"))!), "idle");
  assert.equal(placePreview(state, "cafe"), null);
});

test("an older backend without previews reads as unknown, and no mansion link", () => {
  const old = snap({ mansion: undefined });
  old.houses = old.houses.map((h) => {
    const copy = { ...h };
    delete copy.preview;
    return copy;
  });
  const state = applySnapshot(EMPTY_CAMPUS, old);
  assert.equal(placePreview(state, runtimePlace(MANSION_RUNTIME)), null);
  assert.equal(previewTone(placePreview(state, housePlace("h1"))!), "unknown");
});

test("a preview frame updates the house, advances seq and never animates", () => {
  const state = applySnapshot(EMPTY_CAMPUS, snap());
  const started = applyEvent(state, previewEvent(11, "h2", { ...SERVING, up: false }), true);
  assert.equal(started.gap, false);
  assert.deepEqual(started.moves, []);
  assert.equal(started.state.seq, 11);
  assert.equal(previewTone(placePreview(started.state, housePlace("h2"))!), "starting");
  const stopped = applyEvent(started.state, previewEvent(12, "h1", null), true);
  assert.equal(previewTone(placePreview(stopped.state, housePlace("h1"))!), "idle");
});

test("a down house reads as down whatever its last preview said", () => {
  const s = snap();
  s.houses[0] = { ...s.houses[0], state: "down" };
  assert.equal(previewTone(placePreview(applySnapshot(EMPTY_CAMPUS, s), housePlace("h1"))!), "down");
});

test("preview frames parse, and a malformed preview reads as none", () => {
  const ok = parseCampusEvent({ _type: "house_preview_changed", event_id: "x", seq: 3, house_id: "h1", preview: SERVING });
  assert.deepEqual(ok && ok._type === "house_preview_changed" && ok.preview, SERVING);
  const junk = parseCampusEvent({ _type: "house_preview_changed", event_id: "y", seq: 4, house_id: "h1", preview: { up: 1 } });
  assert.equal(junk && junk._type === "house_preview_changed" && junk.preview, null);
  assert.equal(parseCampusEvent({ _type: "house_preview_changed", event_id: "z", seq: 5 }), null);
});

test("host labels drop the scheme", () => {
  assert.equal(hostLabel("https://dev1.example.test"), "dev1.example.test");
  assert.equal(hostLabel("not a url"), "not a url");
});

test("only a live preview links (TASK-2135)", () => {
  const state = applySnapshot(EMPTY_CAMPUS, snap());
  const live = placePreview(state, housePlace("h1"))!;
  const idle = placePreview(state, housePlace("h2"))!;
  assert.equal(previewLinkable(live), true);
  assert.equal(previewLinkable(idle), false);
  assert.equal(previewLinkable({ ...live, preview: { ...SERVING, up: false } }), false);
  assert.equal(previewLinkable({ ...live, houseState: "down" }), false);
  assert.equal(previewLinkable({ ...live, preview: "unknown" }), false);
  assert.equal(previewLinkable(placePreview(state, runtimePlace(MANSION_RUNTIME))!), true);
});

// TASK-2228: one rule for tone, sign chip, card link and building click.
test("an empty, unconfigured or down house's running preview reads as idle and never links", () => {
  const state = applySnapshot(EMPTY_CAMPUS, snap());
  const live = placePreview(state, housePlace("h1"))!;
  for (const house of [
    { ...state.houses.h1, tenants: [], hidden_tenants: 0 },
    { ...state.houses.h1, configured: false },
  ]) {
    const p = placePreview({ ...state, houses: { ...state.houses, h1: house } }, housePlace("h1"))!;
    assert.equal(previewTone(p), "idle");
    assert.equal(previewLinkable(p), false);
  }
  const hidden = placePreview({ ...state, houses: { ...state.houses, h1: { ...state.houses.h1, tenants: [], hidden_tenants: 1 } } }, housePlace("h1"))!;
  assert.equal(previewLinkable(hidden), true);
  assert.equal(previewLinkable({ ...live, houseState: "down" }), false);
});

test("a gated house preview opens through the one-use link route; others open their origin", () => {
  const gated = snap();
  gated.houses[0] = { ...gated.houses[0], preview: { ...SERVING, gated: true } };
  const state = applySnapshot(EMPTY_CAMPUS, gated);
  assert.equal(previewOpenUrl(placePreview(state, housePlace("h1"))!), "/api/campus/houses/h1/preview");
  const plain = applySnapshot(EMPTY_CAMPUS, snap());
  assert.equal(previewOpenUrl(placePreview(plain, housePlace("h1"))!), "https://dev1.example.test/");
  assert.equal(previewOpenUrl(placePreview(plain, runtimePlace(MANSION_RUNTIME))!), "https://dev.example.test/");
});
