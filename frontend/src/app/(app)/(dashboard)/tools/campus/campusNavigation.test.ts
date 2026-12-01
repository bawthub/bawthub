import assert from "node:assert/strict";
import test from "node:test";
import { activateSurface, surfaceDestination, surfaceTooltip } from "./campusNavigation";
import { applySnapshot, CAFE, EMPTY_CAMPUS, housePlace, MANSION_RUNTIME, runtimePlace, type CampusSnapshot } from "./campusModel";

const mansion = runtimePlace(MANSION_RUNTIME);
function loaded() {
  const snap: CampusSnapshot = {
    seq: 1, ts: "t", pool_configured: true, bots: [],
    mansion: { preview_host: "https://development.example.test" },
    houses: [
      { id: "arbitrary", harness: "claude-code", state: "up", configured: true, tenants: ["fixture"], preview_host: "https://preview-odd.example.test",
        preview: { up: true, checkout: "/worktree", repo: "app", branch: "fixture/task", commit: "aabbcc", task: "TASK-7" } },
    ],
  };
  return applySnapshot(EMPTY_CAMPUS, snap);
}

test("mansion, cafe and a house open their configured destinations, never derived hostnames", () => {
  const state = loaded();
  assert.equal(surfaceDestination(state, mansion, null).url, "https://development.example.test/");
  assert.equal(surfaceDestination(state, CAFE, "https://production.example.test/chat").url, "https://production.example.test/chat");
  assert.equal(surfaceDestination(state, housePlace("arbitrary"), null).url, "https://preview-odd.example.test/");
});

test("no preview tab for idle, down, recreating, starting, unknown or unconfigured houses", () => {
  const state = loaded();
  const house = state.houses.arbitrary;
  const variants = [
    { ...house, preview: null },
    { ...house, preview: undefined },
    { ...house, state: "down" as const },
    { ...house, state: "recreating" as const },
    { ...house, state: "unknown" as const },
    { ...house, configured: false },
    { ...house, tenants: [], hidden_tenants: 0 },
    { ...house, preview: { ...house.preview as Exclude<typeof house.preview, null | undefined | string>, up: false } },
    { ...house, preview_host: null },
  ];
  for (const variant of variants) {
    const result = surfaceDestination({ ...state, houses: { arbitrary: variant } }, housePlace("arbitrary"), null);
    assert.equal(result.url, null);
    assert.equal(result.unavailable, "No preview running");
  }
  assert.equal(surfaceDestination(state, housePlace("missing"), null).url, null);
  const privateHouse = { ...house, tenants: [], hidden_tenants: 1 };
  assert.equal(surfaceDestination({ ...state, houses: { arbitrary: privateHouse } }, housePlace("arbitrary"), null).url, "https://preview-odd.example.test/");
});

test("missing/unsafe dev and production addresses fail closed without origin fallback", () => {
  const state = loaded();
  assert.equal(surfaceDestination({ ...state, mansionPreviewHost: null }, mansion, null).url, null);
  assert.equal(surfaceDestination(state, CAFE, null).url, null);
  assert.equal(surfaceDestination(state, CAFE, "javascript:alert(1)").url, null);
  state.houses.arbitrary.preview_host = "javascript:alert(1)";
  assert.equal(surfaceDestination(state, housePlace("arbitrary"), null).url, null);
});

test("activation gives feedback first, opens one isolated tab synchronously and preserves Campus", () => {
  const calls: unknown[] = [];
  activateSurface(surfaceDestination(loaded(), mansion, null), {
    effect: () => calls.push("effect"),
    open: (...args) => calls.push(args),
    navigate: () => assert.fail("an external surface must not navigate in-app"),
    notice: (text) => calls.push(text),
  });
  assert.deepEqual(calls, ["effect", ["https://development.example.test/", "_blank", "noopener,noreferrer"]]);
});

test("unavailable buildings still respond but only announce a notice", () => {
  const calls: string[] = [];
  activateSurface(surfaceDestination(loaded(), housePlace("empty"), null), {
    effect: () => calls.push("effect"),
    open: () => assert.fail("an unavailable house must not open a tab"),
    navigate: () => assert.fail("an unavailable house must not navigate"),
    notice: (text) => calls.push(text),
  });
  assert.deepEqual(calls, ["effect", "No preview running"]);
});

test("tooltips retain task/branch/commit information without a card-first step", () => {
  const state = loaded();
  const tooltip = surfaceTooltip(state, housePlace("arbitrary"), surfaceDestination(state, housePlace("arbitrary"), null));
  assert.ok(tooltip.includes("https://preview-odd.example.test/"));
  assert.ok(tooltip.includes("TASK-7 · fixture/task · aabbcc"));
  assert.ok(tooltip.includes("Directory"));
});
