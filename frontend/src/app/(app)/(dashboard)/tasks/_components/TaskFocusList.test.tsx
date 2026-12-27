import React from "react";
import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

// TASK-1529: the focus list sits over TaskModal. Both of its surfaces, the
// popover (sm and up) and the sheet (below), are layers of the shared overlay
// stack, so handing them onClose is what makes Escape close the list alone.

const surfaces: { kind: string; onClose: () => void }[] = [];
const surface = (kind: string) => ({ onClose }: { onClose: () => void }) => { surfaces.push({ kind, onClose }); return null; };
mock.module("@/lib/ui/AnchoredPopover", { defaultExport: surface("popover") });
mock.module("@/lib/ui/ViewportOverlay", { namedExports: { ViewportOverlay: surface("sheet") } });

let TaskFocusList: typeof import("./TaskFocusList").default;
before(async () => { ({ default: TaskFocusList } = await import("./TaskFocusList")); });

const g = globalThis as { window?: unknown };
afterEach(() => { delete g.window; surfaces.length = 0; });

function render(open: boolean, onClose: () => void) {
  return renderToStaticMarkup(
    <TaskFocusList open={open} onClose={onClose} anchorRef={{ current: null }}
      task={{ id: "t1", shortId: "TASK-1" }} busy={false} error={null} onMove={() => {}} />,
  );
}

for (const [layout, wide] of [["sheet", false], ["popover", true]] as const) {
  test(`the open list is a ${layout} that closes with its own close`, () => {
    g.window = { matchMedia: () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }) };
    const onClose = () => {};
    render(true, onClose);
    assert.deepEqual(surfaces, [{ kind: layout, onClose }]);
  });
}

test("the closed list renders nothing and leaves Escape to the task popup", () => {
  assert.equal(render(false, () => {}), "");
  assert.deepEqual(surfaces, []);
});
