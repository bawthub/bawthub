import assert from "node:assert/strict";
import test from "node:test";
import type { PlaygroundArtifact, PlaygroundList } from "../../playground/api";
import { viewerBox } from "../../playground/PlaygroundViewer";
import { layoutCampus, slotPoint, project, type LayoutInput } from "./campusLayout";
import { activateSurface, surfaceDestination, surfaceTooltip, PLAYGROUND_ROUTE } from "./campusNavigation";
import { CAFE, EMPTY_CAMPUS, PLAYGROUND, housePlace, runtimePlace, type CampusHouse } from "./campusModel";
import { placeWithPlayground, playgroundMoves, playgroundVisit } from "./campusPlayground";

function artifact(id: string, sender: string, status: PlaygroundArtifact["status"]): PlaygroundArtifact {
  return {
    id, sender_bot_id: sender, title: id, note: null, kind: "image", mime: "image/png", filename: null,
    size_bytes: 1, created_at: "2026-11-11T00:00:00Z", opened_at: null, expired_at: null, status,
  };
}

function house(id: string): CampusHouse {
  return { id, harness: null, state: "up", configured: true, tenants: [], preview_host: null };
}

function input(extra: Partial<LayoutInput> = {}): LayoutInput {
  return { runtimes: ["claude-code-bridge"], houses: [house("h1"), house("h2")], strayHouses: [], hasCafe: true, hasPlayground: true, counts: {}, ...extra };
}

test("the sign counts unopened artifacts; only their senders go to the lot", () => {
  const list: PlaygroundList = {
    items: [artifact("a", "alpha", "unopened"), artifact("b", "alpha", "unopened"), artifact("c", "beta", "expired"), artifact("d", "gamma", "opened")],
    senders: ["alpha", "beta", "gamma"], view_timeout_minutes: 30,
  };
  const visit = playgroundVisit(list)!;
  assert.equal(visit.unopened, 2);
  assert.deepEqual([...visit.senders], ["alpha"]);
  assert.equal(placeWithPlayground("alpha", housePlace("h1"), visit), PLAYGROUND);
  assert.equal(placeWithPlayground("beta", housePlace("h1"), visit), housePlace("h1"));
  assert.equal(placeWithPlayground("alpha", housePlace("h1"), null), housePlace("h1"), "no list yet: nobody moves");
  assert.equal(playgroundVisit(undefined), null);
});

test("a new artifact walks its bot to the lot; opening it sends the bot home", () => {
  const home = (slug: string) => (slug === "alpha" ? housePlace("h1") : runtimePlace("claude-code-bridge"));
  assert.deepEqual(playgroundMoves(new Set(), new Set(["alpha"]), home),
    [{ bot_id: "alpha", from: housePlace("h1"), to: PLAYGROUND, reason: "playground_sent" }]);
  assert.deepEqual(playgroundMoves(new Set(["alpha", "beta"]), new Set(["beta"]), home),
    [{ bot_id: "alpha", from: PLAYGROUND, to: housePlace("h1"), reason: "playground_opened" }]);
  assert.deepEqual(playgroundMoves(new Set(["beta"]), new Set(["beta"]), home), []);
});

test("the lot stands in front of the café, left of the street, and bots stand on it", () => {
  for (const [n, cafe] of [[0, 0], [1, 1], [3, 4], [4, 7], [7, 2]]) {
    const layout = layoutCampus(input({ counts: { [PLAYGROUND]: n, [CAFE]: cafe } }));
    const lot = layout.byId[PLAYGROUND];
    assert.equal(lot.kind, "playground");
    assert.equal(lot.label, "Playground");
    const mansion = layout.byId[runtimePlace("claude-code-bridge")];
    const cafeLot = layout.byId[CAFE];
    assert.ok(lot.x + lot.w <= mansion.x, "left of the mansion and the street, not on them");
    assert.ok(lot.x <= cafeLot.x && lot.x + lot.w >= cafeLot.x + cafeLot.w, "lined up under the café");
    const cafeLastRow = cafeLot.y + cafeLot.d + cafeLot.lawnGap + Math.max(0, Math.ceil(cafe / cafeLot.perRow) - 1) * 2.6;
    assert.ok(lot.y >= cafeLastRow + 2.6, `clears the café's ${cafe} bots`);
    for (const id of ["h1", "h2"]) {
      const h = layout.byId[housePlace(id)];
      assert.ok(lot.x + lot.w < h.x, `left of ${id}`);
    }
    // The first row stands on the mat, in front of the equipment.
    if (n > 0) {
      // A lone bot stands centred on the first row.
      const first = slotPoint(lot, 0, 1);
      const inside = project(lot.x + lot.w / 2, lot.y + lot.d + lot.lawnGap);
      assert.deepEqual(first, inside);
      assert.ok(lot.lawnGap < 0 && lot.d + lot.lawnGap > 0, "first row is inside the lot");
    }
  }
  assert.equal(layoutCampus(input({ hasPlayground: false })).byId[PLAYGROUND], undefined);
  // Without a café the lot takes the café's spot.
  const solo = layoutCampus(input({ hasCafe: false })).byId[PLAYGROUND];
  assert.equal(solo.y, 9);
});

test("the lot navigates in-app to the Playground with the same press-and-glow, never a new tab", () => {
  const destination = surfaceDestination(EMPTY_CAMPUS, PLAYGROUND, null);
  assert.equal(destination.url, PLAYGROUND_ROUTE);
  assert.equal(PLAYGROUND_ROUTE, "/media/playground");
  assert.equal(surfaceTooltip(EMPTY_CAMPUS, PLAYGROUND, destination), "Open Playground");
  const calls: string[] = [];
  activateSurface(destination, {
    effect: () => calls.push("effect"),
    open: () => calls.push("open"),
    navigate: (path) => calls.push(`navigate ${path}`),
    notice: () => calls.push("notice"),
  });
  assert.deepEqual(calls, ["effect", "navigate /media/playground"]);
});

test("the viewer covers only the route pane when a chat is pinned beside it", () => {
  assert.equal(viewerBox(null, 1280), null, "no pane: the whole window");
  assert.equal(viewerBox({ left: 0, width: 1280 }, 1280), null, "full-width pane: the whole window");
  assert.deepEqual(viewerBox({ left: 710, width: 570 }, 1280), { left: 710, width: 570 }, "pinned chat on the left");
  assert.deepEqual(viewerBox({ left: 0, width: 600.4 }, 1280), { left: 0, width: 600 }, "pinned chat on the right");
  assert.deepEqual(viewerBox({ left: 900, width: 600 }, 1280), { left: 900, width: 380 }, "never past the window");
});
