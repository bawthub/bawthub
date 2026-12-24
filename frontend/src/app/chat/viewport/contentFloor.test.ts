import assert from "node:assert/strict";
import test from "node:test";
import { LATE_FOLD_POLICY, forgetFollowRoomTool, hasFollowRoom, recordFollowRoomHold, settleFollowRoom } from "./contentFloor";
import { FollowRoomSettlement } from "./followRoomSettlement";

/** Geometry-only DOM double: exercise production capture/resolve/record. */
function fixture(density = "minimal", expanded = false) {
  const state = { natural: 2000, height: 600, peerHeight: 600, peer: false, expanded, density, override: null as boolean | null,
    failed: false, policyPresent: true, status: "pending", width: 900, wrapperGap: 0, wrapperPresent: true, virtualGap: 0, absolute: false,
    remounted: false, present: true, rowPresent: true, rowTop: 1000, toolKey: "tool:call", container: false, rawPolicy: null as string | null, toolTop: null as number | null, livePeer: false };
  const row = { get dataset() { return { msgId: "turn", virtualSize: String(1000 + state.virtualGap) }; },
    get style() { return { position: state.absolute ? "absolute" : "relative" }; }, offsetHeight: 1000,
    get isConnected() { return state.rowPresent; },
    getBoundingClientRect: () => ({ top: state.rowTop - 1000 }) };
  const liveRow = { dataset: { msgId: "live" }, style: { position: "relative" }, offsetHeight: 1000, isConnected: true };
  const wrapper = { get offsetHeight() { return 1000 + state.wrapperGap; }, firstElementChild: { offsetHeight: 1000 } };
  const tool = {
    get dataset() { return { scrollAnchor: state.toolKey, toolExpanded: String(state.expanded),
      toolLayoutPolicy: state.policyPresent ? state.rawPolicy ?? JSON.stringify([state.density, state.override]) : undefined, toolFailed: String(state.failed), toolStatus: state.status }; },
    get offsetHeight() { return state.height; }, get offsetWidth() { return state.width; },
    querySelector: () => state.container ? {} : null,
    closest: (selector: string) => selector === '[data-msg-id]' ? row : state.wrapperPresent ? wrapper : null,
    contains: (target: unknown) => target === tool,
    getBoundingClientRect: () => ({ top: state.toolTop ?? state.rowTop - 900 }),
  };
  const replacementTool = Object.create(tool) as typeof tool;
  const peer = Object.create(tool, { dataset: { get: () => ({ ...tool.dataset, scrollAnchor: "tool:peer" }) },
    offsetHeight: { get: () => state.peerHeight }, querySelector: { value: () => null },
    // A second card in view, in a live row of its own.
    closest: { value: (selector: string) => state.livePeer && selector === '[data-msg-id]' ? liveRow : tool.closest(selector) },
    getBoundingClientRect: { value: () => state.livePeer ? { top: 200 } : tool.getBoundingClientRect() } }) as typeof tool;
  const container = {
    scrollTop: 1000, clientHeight: 800,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelector: (selector: string) => selector === "[data-chat-natural-content]"
      ? { offsetTop: 0, offsetHeight: state.natural } : state.rowPresent ? row : null,
    querySelectorAll: (selector: string) => selector === "[data-msg-id]"
      ? state.rowPresent ? [row] : [] : state.present ? [state.remounted ? replacementTool : tool, ...(state.peer ? [peer] : [])] : [],
  } as unknown as HTMLElement;
  let hold = recordFollowRoomHold(container, { floor: 0, pendingToolShrink: 0 });
  const resolve = (canGrow = true, advance: (room: number, activity: boolean) => number = room => room, holdAll = false) => {
    const result = settleFollowRoom(container, hold, canGrow, advance, holdAll);
    hold = recordFollowRoomHold(container, result);
    return result;
  };
  return {
    state, resolve,
    measure() { hold = recordFollowRoomHold(container, { floor: hold?.floor ?? 0, pendingToolShrink: 0 }); },
    shrink(amount: number, delayed = false) { state.height -= amount; if (delayed) state.wrapperGap += amount; else state.natural -= amount; },
    release() { state.natural -= state.wrapperGap; state.wrapperGap = 0; },
    manual() { forgetFollowRoomTool(hold, tool as unknown as Element); },
    hasRoom: () => hasFollowRoom(hold),
    settleRoom(room: number) { hold = recordFollowRoomHold(container, { floor: room ? state.natural + room : 0, pendingToolShrink: 0, pendingToolCredits: hold?.pendingToolCredits }); },
  };
}

for (const density of ["minimal", "preview", "expanded"]) {
  test(`${density}: automatic card shrink reserves bounded room, not a density change`, () => {
    const f = fixture(density, density !== "minimal");
    if (density === "preview") f.state.expanded = false; // automatic running → completed
    f.shrink(180);
    assert.equal(f.resolve().room, 180);
    f.state.natural += 80;
    assert.equal(f.resolve().room, 100, "new output fills retained room first");
    f.state.natural += 150;
    assert.equal(f.resolve().floor, 0);
  });

  test(`${density}: automatic reflow can reserve room without changing expansion`, () => {
    const f = fixture(density, density === "expanded");
    f.shrink(100);
    assert.equal(f.resolve().room, 100);
    f.shrink(50);
    assert.equal(f.resolve().room, 150);
  });

  test(`${density}: credit survives the streaming wrapper, then is spent only once`, () => {
    const f = fixture(density, density === "expanded");
    f.shrink(200, true);
    assert.equal(f.resolve().pendingToolShrink, 200);
    f.release();
    assert.equal(f.resolve().room, 200);
    assert.equal(f.resolve().pendingToolShrink, 0);
    f.state.natural -= 100;
    assert.equal(f.resolve().room, 200, "unrelated text shrink cannot enlarge room");
  });
}

for (const delayed of [false, true]) {
  for (const action of ["density", "override", "failed", "click", "remount", "remove"] as const) {
    test(`${action} cannot mint or later spend automatic credit (delayed=${delayed})`, () => {
      const f = fixture("expanded", true);
      if (delayed) { f.shrink(100, true); assert.equal(f.resolve().pendingToolShrink, 100); }
      if (action === "density") f.state.density = "preview";
      if (action === "override") f.state.override = false;
      if (action === "failed") f.state.failed = true;
      if (action === "click") f.manual();
      if (action === "remount") f.state.remounted = true;
      if (action === "remove") f.state.present = false;
      f.shrink(100);
      const result = f.resolve();
      assert.equal(result.room, 0);
      assert.equal(result.pendingToolShrink, 0);
      f.release();
      assert.equal(f.resolve().room, 0);
    });
  }
}

test("missing provenance and responsive width-only reflow cannot mint room", () => {
  for (const missing of [false, true]) {
    const f = fixture("expanded", true);
    if (missing) f.state.policyPresent = false;
    else f.state.width = 500;
    f.shrink(150);
    assert.equal(f.resolve().room, 0);
  }
});

test("automatic Med expansion-to-preview can also change grid width", () => {
  const f = fixture("preview", true);
  f.state.expanded = false;
  f.state.width = 450;
  f.shrink(150);
  assert.equal(f.resolve().room, 150);
});

test("Min completion may return a formerly full-row preview to a compact grid cell", () => {
  const f = fixture("minimal", false);
  f.state.status = "completed";
  f.state.width = 450;
  f.shrink(96);
  assert.equal(f.resolve().room, 96);
});

test("parallel grid shrink does not leave duplicate credit for an unrelated later shrink", () => {
  const f = fixture("preview", false);
  f.state.peer = true; f.measure();
  f.state.height -= 200;
  f.state.peerHeight -= 200;
  f.state.natural -= 200; // two side-by-side cards: one row shrink, not two
  const result = f.resolve();
  assert.equal(result.room, 200);
  assert.equal(result.pendingToolShrink, 0);
  f.state.natural -= 100;
  assert.equal(f.resolve().room, 200);
});

test("pending credit is capped to the actual remaining wrapper gap", () => {
  const f = fixture("expanded", true);
  f.shrink(500, true);
  // StreamingHeightLock's cap already released 300px, retaining only 200px.
  f.state.natural -= 300; f.state.wrapperGap = 200;
  const result = f.resolve();
  assert.equal(result.room, 300);
  assert.equal(result.pendingToolShrink, 200);
  f.release();
  assert.equal(f.resolve().room, 400, "existing half-viewport cap remains authoritative");
});

test("only a real delayed wrapper permits pending credit", () => {
  const f = fixture("expanded", true);
  f.state.wrapperPresent = false;
  f.shrink(150, true);
  assert.equal(f.resolve().pendingToolShrink, 0);
  f.release();
  assert.equal(f.resolve().room, 0);
});

test("commit credit survives a cleared streaming wrapper until the absolute virtual row is measured", () => {
  const f = fixture("expanded", true);
  f.state.absolute = true;
  f.state.virtualGap = 200;
  f.state.height -= 200;
  assert.equal(f.resolve().pendingToolShrink, 200);
  f.state.virtualGap = 0; f.state.natural -= 200;
  const result = f.resolve();
  assert.equal(result.room, 200);
  assert.equal(result.pendingToolShrink, 0);
});

test("a stale normal-flow row estimate does not preserve fictitious pending credit", () => {
  const f = fixture("expanded", true);
  f.state.virtualGap = 200;
  f.state.height -= 200;
  assert.equal(f.resolve().pendingToolShrink, 0);
  f.state.natural -= 200;
  assert.equal(f.resolve().room, 0);
});

test("nested Agent/Workflow shells are not counted in addition to their child tools", () => {
  const f = fixture("expanded", true);
  f.state.container = true; f.state.peer = true; f.measure();
  f.state.height -= 200; f.state.peerHeight -= 200; f.state.natural -= 200;
  const result = f.resolve();
  assert.equal(result.room, 200);
  assert.equal(result.pendingToolShrink, 0);
});

test("regrowth consumes pending card credit before wrapper settlement", () => {
  const f = fixture();
  f.shrink(200, true);
  assert.equal(f.resolve().pendingToolShrink, 200);
  f.state.height += 80; f.state.wrapperGap -= 80;
  assert.equal(f.resolve().pendingToolShrink, 120);
  f.release();
  assert.equal(f.resolve().room, 120);
});

test("after live grace, neither pending nor fresh shrink enlarges retained room", () => {
  const f = fixture("expanded", true);
  f.shrink(100);
  assert.equal(f.resolve().room, 100);
  f.shrink(100, true);
  assert.equal(f.resolve().pendingToolShrink, 100);
  f.release();
  assert.equal(f.resolve(false).room, 100);
  f.shrink(100);
  assert.equal(f.resolve(false).room, 100);
});

test("TASK-3166: a thought's linger fold after the live turn still reserves room", () => {
  const f = fixture();
  f.state.rawPolicy = LATE_FOLD_POLICY;
  f.state.expanded = true;
  f.measure();
  f.state.expanded = false;
  f.shrink(150);
  assert.equal(f.resolve(false).room, 150, "content below rises into the fold instead of the transcript dropping");
  f.state.natural -= 50;
  assert.equal(f.resolve(false).room, 150, "unrelated shrink after the turn still earns nothing");
});

test("room is capped; content removed above the row anchor cannot enlarge it", () => {
  const f = fixture();
  f.shrink(500);
  assert.equal(f.resolve().room, 400);
  f.state.rowTop -= 200; f.state.natural -= 200;
  assert.equal(f.resolve().room, 400);
  f.state.rowPresent = false;
  assert.equal(f.resolve().floor, 0);
});

test("real resolve/settle/record drains fractional room without recreating it", () => {
  const f = fixture();
  let now = 0;
  const settlement = new FollowRoomSettlement({ now: () => now, reducedMotion: () => false,
    timeout: () => 0, clearTimeout: () => {}, frame: () => 0, cancelFrame: () => {} });
  f.shrink(300);
  let previous = 300;
  for (; now <= 8000; now += 16) {
    const { room } = f.resolve(true, (retained, activity) => settlement.advance(retained, activity, () => {}));
    assert.ok(room <= previous + 0.0001, `room grew at ${now}ms: ${previous} -> ${room}`);
    if (now < 1500) assert.equal(room, 300);
    if (now >= 2000) assert.ok(room < 290);
    previous = room;
  }
  assert.equal(previous, 0);
  f.state.natural -= 50;
  assert.equal(f.resolve().room, 0);
});

test("only retained room needs a gesture retry, not an idle pane or pending credit", () => {
  const f = fixture();
  assert.equal(hasFollowRoom(null), false);
  assert.equal(f.hasRoom(), false);
  f.shrink(200, true); f.resolve();
  assert.equal(f.hasRoom(), false);
  f.release(); f.resolve();
  assert.equal(f.hasRoom(), true);
  f.settleRoom(0);
  assert.equal(f.hasRoom(), false);
});

test("new identities, policy and geometry reset quiet; text/repeated observations do not", () => {
  const f = fixture();
  f.state.toolKey = "tool:next-call";
  assert.equal(f.resolve().toolActivity, true);
  assert.equal(f.resolve().toolActivity, false);
  f.state.height += 20;
  assert.equal(f.resolve().toolActivity, true);
  f.state.natural += 30;
  assert.equal(f.resolve().toolActivity, false);
  f.state.expanded = true;
  assert.equal(f.resolve().toolActivity, true);
  f.state.density = "expanded";
  assert.equal(f.resolve(false).toolActivity, true);
});

// TASK-2572: with Collapse animation off the followed bottom never drops while
// a turn is live: the pinned bottom (natural + room) may only stay or grow.
test("animation off: no shrink during a live turn lowers the followed bottom", () => {
  const f = fixture();
  const bottom = (r: { naturalBottom: number; room: number }) => r.naturalBottom + r.room;
  let last = f.state.natural;
  const step = (r: { naturalBottom: number; room: number }) => { assert.ok(bottom(r) >= last - 0.5, `bottom fell ${last} -> ${bottom(r)}`); last = bottom(r); };
  f.shrink(500); // larger than half the viewport: the cap used to clip this
  step(f.resolve(true, undefined, true));
  f.state.natural -= 120; // uncredited shrink (status row, placeholder swap)
  step(f.resolve(true, undefined, true));
  f.state.natural += 300; // growth drains held room first
  const r = f.resolve(true, undefined, true);
  step(r);
  assert.equal(r.room, 320);
});

test("animation on keeps the bounded, credit-only room", () => {
  const f = fixture();
  f.shrink(500);
  assert.equal(f.resolve().room, 400);
  f.state.natural -= 120;
  assert.equal(f.resolve().room, 400);
});

// TASK-3962: inside one tall live row, what folds above the view comes off
// scrollTop. It never becomes room under the running card.
for (const holdAll of [false, true]) {
  const same = (room: number) => room;
  const aboveView = () => { const f = fixture(LATE_FOLD_POLICY); f.state.rowTop = 100; f.state.toolTop = -700; f.measure(); return f; };

  test(`a fold above the view leaves no room (hold all: ${holdAll})`, () => {
    const f = aboveView();
    f.shrink(500);
    assert.equal(f.resolve(true, same, holdAll).floor, 0);
  });

  test(`a fold above the view neither fills nor adds to existing room (hold all: ${holdAll})`, () => {
    const f = aboveView();
    f.settleRoom(200);
    f.shrink(500);
    f.state.natural += 50;
    let activity = true;
    const { room } = f.resolve(true, (left, active) => { activity = active; return left; }, holdAll);
    assert.equal(room, 150, "only the new output fills it");
    assert.equal(activity, false, "and the room's settling is not restarted");
  });

  test(`a saved row's fold above the view is still not room once it is measured (hold all: ${holdAll})`, () => {
    const f = aboveView();
    f.state.absolute = true;
    f.state.height -= 500; f.state.virtualGap = 500;
    assert.equal(f.resolve(true, same, holdAll).room, 0);
    f.state.natural -= 500; f.state.virtualGap = 0;
    assert.equal(f.resolve(true, same, holdAll).room, 0);
    f.state.natural -= 100;
    assert.equal(f.resolve(true, same, holdAll).room, holdAll ? 100 : 0, "a later shrink is judged on its own");
  });

  test(`a card folding in view keeps its room while a saved row above waits to be measured (hold all: ${holdAll})`, () => {
    const f = aboveView();
    f.state.absolute = true; f.state.peer = true; f.state.livePeer = true;
    f.measure();
    f.state.height -= 500; f.state.virtualGap = 500;
    f.state.peerHeight -= 100; f.state.natural -= 100;
    assert.equal(f.resolve(true, same, holdAll).room, 100, "the card's fold is not mistaken for the row's");
    f.state.natural -= 500; f.state.virtualGap = 0;
    assert.equal(f.resolve(true, same, holdAll).room, 100, "and the whole 500px still comes off scrollTop");
  });
}
