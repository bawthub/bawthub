import assert from "node:assert/strict";
import test from "node:test";

import { BOARD, boardCorners, groundCorners, layoutCampus, project, slotPoint, type LayoutInput } from "./campusLayout";
import { CAFE, housePlace, runtimePlace, type CampusHouse } from "./campusModel";

function house(id: string, state: CampusHouse["state"] = "up"): CampusHouse {
  return { id, harness: null, state, configured: true, tenants: [], preview_host: null };
}

function input(extra: Partial<LayoutInput> = {}): LayoutInput {
  return { runtimes: ["claude-code-bridge"], houses: [], strayHouses: [], hasCafe: false, counts: {}, ...extra };
}

test("buildings come from data: one per configured house, stray houses and other runtimes", () => {
  const layout = layoutCampus(input({
    runtimes: ["claude-code-bridge", "codex-bridge"],
    houses: [house("h1"), house("h2", "down"), house("h10", "unknown")],
    strayHouses: ["h7"],
    hasCafe: true,
  }));
  const ids = layout.buildings.map((b) => b.id);
  assert.ok(ids.includes(runtimePlace("claude-code-bridge")));
  assert.ok(ids.includes(runtimePlace("codex-bridge")));
  for (const h of ["h1", "h2", "h7", "h10"]) assert.ok(ids.includes(housePlace(h)), h);
  assert.ok(ids.includes(CAFE));
  assert.equal(layout.byId[housePlace("h2")].state, "down");
  assert.equal(layout.byId[housePlace("h7")].configured, false);
  // Natural order: h10 after h7.
  assert.ok(ids.indexOf(housePlace("h7")) < ids.indexOf(housePlace("h10")));
});

test("the Task Board stands in the world beside the Mansion's lawn, inside the bounds", () => {
  const counts = { [runtimePlace("claude-code-bridge")]: 9 };
  for (const portrait of [false, true]) {
    const layout = layoutCampus(input({ houses: [house("h1"), house("h2")], hasCafe: true, counts }), portrait);
    const mansion = layout.buildings.find((b) => b.kind === "mansion")!;
    const board = layout.board!;
    assert.ok(board.x > mansion.x + mansion.w / 2 + mansion.lawnHalfWidth, "clear of the lawn rows");
    for (const p of boardCorners(board)) {
      assert.ok(p.x > layout.bounds.minX && p.x < layout.bounds.maxX && p.y > layout.bounds.minY && p.y < layout.bounds.maxY);
    }
    for (const b of layout.buildings.filter((b) => b !== mansion)) {
      const apart = board.x + BOARD.w < b.x || board.x > b.x + b.w || board.y + 0.3 < b.y || board.y > b.y + b.d;
      assert.ok(apart, `board overlaps ${b.id}`);
    }
  }
});

test("an empty pool still lays out the mansion", () => {
  const layout = layoutCampus(input());
  assert.deepEqual(layout.buildings.map((b) => b.kind), ["mansion"]);
  assert.ok(layout.bounds.maxX > layout.bounds.minX);
});

test("lawn slots are distinct and the street clears a crowded mansion lawn", () => {
  const counts = { [runtimePlace("claude-code-bridge")]: 14 };
  const layout = layoutCampus(input({ houses: [house("h1")], counts }));
  const mansion = layout.byId[runtimePlace("claude-code-bridge")];
  const pts = Array.from({ length: 14 }, (_, i) => slotPoint(mansion, i, 14));
  const keys = new Set(pts.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`));
  assert.equal(keys.size, 14);
  const h1 = layout.byId[housePlace("h1")];
  assert.ok(h1.y > mansion.y + mansion.d + mansion.lawnDepth, "street sits beyond the lawn");
});

test("bounds cover every lawn slot", () => {
  const counts = { [housePlace("h1")]: 5 };
  const layout = layoutCampus(input({ houses: [house("h1")], counts }));
  const b = layout.byId[housePlace("h1")];
  for (let i = 0; i < 5; i++) {
    const p = slotPoint(b, i, 5);
    assert.ok(p.x >= layout.bounds.minX && p.x <= layout.bounds.maxX && p.y <= layout.bounds.maxY);
  }
});

test("portrait roads circle the mansion itself and connect amenities and the shared rear house street", () => {
  const onSegment = (p: { x: number; y: number }, a: typeof p, b: typeof p) => {
    const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
    return Math.abs(cross) < 1e-6 && p.x >= Math.min(a.x, b.x) - 1e-6
      && p.x <= Math.max(a.x, b.x) + 1e-6 && p.y >= Math.min(a.y, b.y) - 1e-6
      && p.y <= Math.max(a.y, b.y) + 1e-6;
  };
  for (const count of [0, 3, 7]) {
    const layout = layoutCampus(input({
      runtimes: ["claude-code-bridge", "sample-bridge"],
      houses: Array.from({ length: count }, (_, i) => house(`house-${i + 1}`)),
      hasCafe: true, hasPlayground: true,
      counts: { [runtimePlace("claude-code-bridge")]: 16, [housePlace("house-2")]: 7, [CAFE]: 4 },
    }), true);
    const ring = layout.paths.find((p) => p.id === "mansion-road")!;
    assert.ok(ring);
    assert.deepEqual(ring.points[0], ring.points.at(-1), "mansion road is a continuous loop");
    const mansion = layout.buildings.find((b) => b.kind === "mansion")!;
    const world = ring.points.map((p) => ({ x: (p.x / 2 + p.y) / 26, y: (p.y - p.x / 2) / 26 }));
    assert.ok(world[0].x < mansion.x && world[0].y < mansion.y);
    assert.ok(world[2].x > mansion.x + mansion.w && world[2].y > mansion.y + mansion.d + mansion.lawnDepth);
    assert.ok(Math.abs(world[0].x - world[3].x) < 1e-8);
    assert.ok(Math.abs(world[0].y - world[1].y) < 1e-8, "loop follows the dimetric ground, not a screen border");
    assert.equal(layout.paths.some((p) => p.id === "perimeter"), false);
    const onRing = (p: { x: number; y: number }) =>
      ring.points.slice(1).some((end, i) => onSegment(p, ring.points[i], end));
    for (const b of layout.buildings) {
      const spur = layout.paths.find((p) => p.id === b.id)!;
      const end = spur.points.at(-1)!;
      if (b.kind === "mansion" || b.kind === "lodge") {
        assert.deepEqual(spur.points[0], project(b.x + b.w * 0.62, b.y), "runtime road goes out the back");
        assert.ok(onRing(end), "runtime spur connects to the mansion road");
        continue;
      }
      assert.deepEqual(spur.points[0], b.kind === "house" ? project(b.x + b.w * 0.62, b.y) : b.door,
        `${b.id} connects on the correct side`);
      const street = layout.paths.find((p) => p.id.startsWith("street:")
        && onSegment(end, p.points[0], p.points[1]));
      assert.ok(street, `${b.id} connects to a row street`);
      const link = layout.paths.find((p) => p.id === street.id.replace("street:", "link:"))!;
      assert.ok(onSegment(link.points[0], street.points[0], street.points[1]));
      assert.ok(onRing(link.points[1]), "shared street joins the central mansion loop");
      if (b.kind === "house") assert.ok(end.y < project(b.x, b.y).y, "house road is behind the houses");
      else assert.ok(end.y > Math.max(...groundCorners(b).map((p) => p.y)), "amenity street clears the lawn");
    }
    for (const p of [...layout.paths.flatMap((p) => p.points), ...layout.buildings.flatMap(groundCorners)]) {
      assert.ok(p.x >= layout.bounds.minX + 20 && p.x <= layout.bounds.maxX - 20);
      assert.ok(p.y >= layout.bounds.minY + 20 && p.y <= layout.bounds.maxY - 20);
    }
  }
});

test("desktop retains its original dimetric door-to-door routes", () => {
  const layout = layoutCampus(input({ houses: [house("sample")], hasCafe: true }));
  const mansion = layout.buildings.find((b) => b.kind === "mansion")!;
  const start = { x: mansion.x + mansion.w * 0.62, y: mansion.y + mansion.d };
  assert.equal(layout.paths.length, layout.buildings.length - 1);
  for (const b of layout.buildings.filter((b) => b !== mansion)) {
    const end = { x: b.x + b.w * 0.62, y: b.y + b.d };
    assert.deepEqual(layout.paths.find((p) => p.id === b.id)!.points, [
      project(start.x, start.y), project(start.x, start.y + 1.2),
      project(start.x, end.y + 1.2), project(end.x, end.y + 1.2), project(end.x, end.y),
    ]);
  }
});

test("portrait keeps amenities together at the top and grows one aligned house street", () => {
  const data = input({
    houses: Array.from({ length: 7 }, (_, i) => house(`house-${i + 1}`)),
    hasCafe: true, hasPlayground: true,
    counts: { [housePlace("house-2")]: 7 },
  });
  const layout = layoutCampus(data, true);
  const ground = (b: typeof layout.buildings[number]) => project(b.x + b.w, b.y + b.d);
  const houses = layout.buildings.filter((b) => b.kind === "house");
  for (let i = 1; i < houses.length; i++) {
    assert.ok(Math.abs(ground(houses[i]).y - ground(houses[0]).y) < 1e-8, "house street never wraps or staggers");
    assert.ok(ground(houses[i]).x > ground(houses[i - 1]).x, "new houses extend horizontally");
  }
  const amenities = layout.buildings.filter((b) => b.kind === "cafe" || b.kind === "playground");
  assert.ok(Math.abs(ground(amenities[0]).y - ground(amenities[1]).y) < 1e-8);
  const mansion = layout.buildings.find((b) => b.kind === "mansion")!;
  assert.ok(amenities.every((b) => ground(b).y < ground(mansion).y));
  assert.ok(houses.every((b) => ground(b).y > ground(mansion).y));
});

test("portrait keeps the mansion approach compact without changing its road loop or house spacing", () => {
  const layout = layoutCampus(input({
    houses: [house("h1"), house("h2"), house("h3")],
    hasCafe: true, hasPlayground: true,
  }), true);
  const mansion = layout.buildings.find((b) => b.kind === "mansion")!;
  const amenities = layout.buildings.filter((b) => b.kind === "cafe" || b.kind === "playground");
  // Reflow reserves a conservative roof box as well as this connecting space.
  // Keep that extra space bounded: the former 192 px approach looked detached.
  const amenityBottom = Math.max(...amenities.map((b) => project(b.x + b.w, b.y + b.d).y));
  const roofBoxTop = project(mansion.x, mansion.y, mansion.h + 3).y;
  assert.ok(Math.abs(roofBoxTop - amenityBottom - 144) < 1e-8);
  const loop = layout.paths.find((p) => p.id === "mansion-road")!;
  assert.deepEqual(loop.points[0], loop.points.at(-1));
  const houses = layout.buildings.filter((b) => b.kind === "house");
  assert.ok(houses.every((b) =>
    Math.abs(project(b.x + b.w, b.y + b.d).y - project(houses[0].x + houses[0].w, houses[0].y + houses[0].d).y) < 1e-8));
});

test("portrait reflows all places into a taller, narrower campus without losing live identities", () => {
  const data = input({
    houses: [house("h1"), house("h2", "down"), house("h3")],
    hasCafe: true, hasPlayground: true,
    counts: { [runtimePlace("claude-code-bridge")]: 12, [housePlace("h1")]: 2, [CAFE]: 1 },
  });
  const wide = layoutCampus(data);
  const portrait = layoutCampus(data, true);
  assert.deepEqual(portrait.buildings.map((b) => b.id), wide.buildings.map((b) => b.id));
  assert.ok(portrait.bounds.maxX - portrait.bounds.minX < wide.bounds.maxX - wide.bounds.minX);
  assert.ok(portrait.bounds.maxY - portrait.bounds.minY > wide.bounds.maxY - wide.bounds.minY);
  for (const before of wide.buildings) {
    const after = portrait.byId[before.id];
    for (const key of ["kind", "label", "detail", "state", "configured", "w", "d", "h", "perRow"] as const) {
      assert.equal(after[key], before[key], `${before.id} retains ${key}`);
    }
    const n = data.counts[before.id] ?? 0;
    for (let i = 0; i < n; i++) {
      const oldSlot = slotPoint(before, i, n), slot = slotPoint(after, i, n);
      assert.ok(Math.abs((slot.x - after.door.x) - (oldSlot.x - before.door.x)) < 1e-8);
      assert.ok(Math.abs((slot.y - after.door.y) - (oldSlot.y - before.door.y)) < 1e-8);
      assert.ok(slot.x >= portrait.bounds.minX && slot.x <= portrait.bounds.maxX);
      assert.ok(slot.y >= portrait.bounds.minY && slot.y <= portrait.bounds.maxY);
    }
  }
  assert.deepEqual(layoutCampus(data, false), wide, "desktop geometry stays unchanged");
});

test("portrait handles an empty pool and extra runtimes/stray houses deterministically", () => {
  for (const data of [
    input(),
    input({ runtimes: ["claude-code-bridge", "sample-bridge"], strayHouses: ["spare"], hasPlayground: true }),
  ]) {
    const layout = layoutCampus(data, true);
    assert.ok(Number.isFinite(layout.bounds.minX));
    assert.ok(layout.bounds.maxX > layout.bounds.minX);
    assert.ok(layout.bounds.maxY > layout.bounds.minY);
    assert.deepEqual(layoutCampus(data, true), layout);
    assert.equal(Object.keys(layout.byId).length, layout.buildings.length);
  }
});
