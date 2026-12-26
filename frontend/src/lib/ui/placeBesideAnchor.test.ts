import assert from "node:assert/strict";
import test from "node:test";
import { placeBesideAnchor, type Placement, type PlacementAnchor } from "./placeBesideAnchor";

const PANEL = { width: 440, height: 540 };
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

/** The Quick reply placement before TASK-1540: always left of the anchor, clamped. */
function oldQuickChat(anchor: PlacementAnchor, size: typeof PANEL, vp: typeof DESKTOP) {
  const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);
  const gap = 14;
  const centerY = anchor.top + anchor.height / 2;
  const left = clamp(anchor.left - size.width - gap, 12, vp.width - size.width - 12);
  const top = clamp(centerY - size.height / 2, 12, Math.max(12, vp.height - size.height - 12));
  return { left, top, originY: clamp(centerY - top, 18, size.height - 18) };
}

const overlaps = (p: Placement, size: typeof PANEL, a: PlacementAnchor) =>
  p.left < a.left + a.width && p.left + size.width > a.left && p.top < a.top + a.height && p.top + size.height > a.top;

const inside = (p: Placement, size: typeof PANEL, vp: typeof DESKTOP, margin = 12) =>
  p.left >= margin && p.top >= margin && p.left + size.width <= vp.width - margin && p.top + size.height <= vp.height - margin;

test("a rail anchor on the right edge opens to its left, exactly as before", () => {
  for (const top of [12, 200, 400, 760]) {
    const rail = { left: 1228, top, width: 44, height: 44 };
    const p = placeBesideAnchor(rail, PANEL, DESKTOP);
    assert.equal(p.side, "left");
    const old = oldQuickChat(rail, PANEL, DESKTOP);
    assert.deepEqual({ left: p.left, top: p.top, originY: p.originY }, old);
    assert.equal(p.originX, PANEL.width + 14);
  }
});

test("when no side fits it falls back to the old clamped left placement", () => {
  const rail = { left: 340, top: 400, width: 44, height: 44 };
  const tall = { width: 366, height: 820 };
  const p = placeBesideAnchor(rail, tall, PHONE);
  assert.equal(p.side, "left");
  assert.deepEqual({ left: p.left, top: p.top, originY: p.originY }, oldQuickChat(rail, tall, PHONE));
});

test("a left-edge anchor (board card, Home tile) opens to its right", () => {
  const card = { left: 15, top: 120, width: 160, height: 44 };
  const p = placeBesideAnchor(card, PANEL, DESKTOP);
  assert.equal(p.side, "right");
  assert.equal(p.left, 15 + 160 + 14);
  assert.equal(p.originX, -14);
  assert.ok(!overlaps(p, PANEL, card));
  assert.ok(inside(p, PANEL, DESKTOP));
});

test("a phone opens below the anchor, or above when below doesn't fit", () => {
  const size = { width: 366, height: 540 };
  const high = { left: 15, top: 120, width: 160, height: 44 };
  const below = placeBesideAnchor(high, size, PHONE);
  assert.equal(below.side, "below");
  assert.equal(below.top, 120 + 44 + 14);
  assert.equal(below.originY, -14);
  const low = { left: 15, top: 700, width: 160, height: 44 };
  const above = placeBesideAnchor(low, size, PHONE);
  assert.equal(above.side, "above");
  assert.equal(above.top, 700 - 14 - 540);
  for (const p of [below, above]) assert.ok(inside(p, size, PHONE));
  assert.ok(!overlaps(below, size, high));
  assert.ok(!overlaps(above, size, low));
});

test("a short phone opens Quick reply below the first board card at its real height", () => {
  // Loopy r1 (390×720): the 540 estimate ruled out below, clamping over the card.
  const vp = { width: 390, height: 720 };
  const card = { left: 16, top: 115, width: 136, height: 48 };
  const size = { width: 366, height: 526.5 };
  const p = placeBesideAnchor(card, size, vp);
  assert.equal(p.side, "below");
  assert.equal(p.top, 115 + 48 + 14);
  assert.ok(!overlaps(p, size, card));
  assert.ok(inside(p, size, vp));
});

test("never covers the anchor when any side fits, and stays inside the margins", () => {
  const sizes = [PANEL, { width: 260, height: 320 }, { width: 366, height: 540 }];
  for (const vp of [DESKTOP, PHONE]) {
    // Callers cap the width at the viewport less its margins (Quick reply: vw - 24).
    for (const size of sizes.filter((s) => s.width <= vp.width - 24)) {
      for (let x = 0; x <= vp.width - 40; x += 37) {
        for (let y = 0; y <= vp.height - 40; y += 53) {
          const a = { left: x, top: y, width: 40, height: 40 };
          const p = placeBesideAnchor(a, size, vp);
          const anyFits = a.left - 14 - size.width >= 12 || a.left + 40 + 14 + size.width <= vp.width - 12
            || a.top + 40 + 14 + size.height <= vp.height - 12 || a.top - 14 - size.height >= 12;
          if (!anyFits) continue;
          assert.ok(!overlaps(p, size, a), `${vp.width}: ${size.width}×${size.height} at ${x},${y} → ${p.side}`);
          assert.ok(inside(p, size, vp), `${vp.width}: ${size.width}×${size.height} at ${x},${y} → ${p.side}`);
        }
      }
    }
  }
});

test("prefer right tries right first (the action card's order)", () => {
  const mid = { left: 600, top: 300, width: 40, height: 40 };
  assert.equal(placeBesideAnchor(mid, { width: 260, height: 320 }, DESKTOP, { prefer: "right", gap: 10, margin: 8 }).side, "right");
  assert.equal(placeBesideAnchor(mid, { width: 260, height: 320 }, DESKTOP).side, "left");
  const nearRight = { left: 1200, top: 300, width: 40, height: 40 };
  assert.equal(placeBesideAnchor(nearRight, { width: 260, height: 320 }, DESKTOP, { prefer: "right", gap: 10, margin: 8 }).side, "left");
});
