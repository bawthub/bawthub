import React from "react";
import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

// TASK-1529: the focus list sits over TaskModal, whose window Escape listener
// would close the whole popup. The list must claim Escape for itself while it
// is open, as a popover (sm and up) and as a sheet (below). The listener's own
// behaviour is covered in focusChipState.test.ts and topmostEscape.test.ts.

const claims: { active: boolean; onEscape: () => void }[] = [];
mock.module("@/lib/ui/topmostEscape", {
  namedExports: { useTopmostEscape: (active: boolean, onEscape: () => void) => { claims.push({ active, onEscape }); } },
});
const surfaces: string[] = [];
mock.module("@/lib/ui/AnchoredPopover", { defaultExport: () => { surfaces.push("popover"); return null; } });
mock.module("@/lib/ui/ViewportOverlay", { namedExports: { ViewportOverlay: () => { surfaces.push("sheet"); return null; } } });

let TaskFocusList: typeof import("./TaskFocusList").default;
before(async () => { ({ default: TaskFocusList } = await import("./TaskFocusList")); });

const g = globalThis as { window?: unknown };
afterEach(() => { delete g.window; claims.length = 0; surfaces.length = 0; });

function render(open: boolean, onClose: () => void) {
  return renderToStaticMarkup(
    <TaskFocusList open={open} onClose={onClose} anchorRef={{ current: null }}
      task={{ id: "t1", shortId: "TASK-1" }} busy={false} error={null} onMove={() => {}} />,
  );
}

for (const [layout, wide] of [["sheet", false], ["popover", true]] as const) {
  test(`the open ${layout} claims Escape with its own close`, () => {
    g.window = { matchMedia: () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }) };
    const onClose = () => {};
    render(true, onClose);
    assert.deepEqual(surfaces, [layout]);
    assert.equal(claims.length, 1);
    assert.equal(claims[0].active, true);
    assert.equal(claims[0].onEscape, onClose);
  });
}

test("the closed list renders nothing and leaves Escape to the task popup", () => {
  assert.equal(render(false, () => {}), "");
  assert.deepEqual(claims.map((c) => c.active), [false]);
  assert.deepEqual(surfaces, []);
});
