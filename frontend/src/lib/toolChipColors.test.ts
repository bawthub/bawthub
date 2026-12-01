import assert from "node:assert/strict";
import test from "node:test";
import { applyToolChipColors } from "./useToolChipColors";
import {
  autoToolChipBg, hexToRgbText, parseColorInput, sanitizeToolChipColors, TOOL_CHIP_DEFAULTS, TOOL_CHIP_FAMILIES, toolChipColorStyle, toolPaneBg, toolFrameVars,
} from "./toolChipColors";
import { getToolMeta, toolFamilyIcon } from "@/app/chat/toolRegistry";

test("exact color entry accepts hex and RGB forms (TASK-1999)", () => {
  for (const [input, hex] of [
    ["#a3c2ff", "#a3c2ff"], ["A3C2FF", "#a3c2ff"], ["#abc", "#aabbcc"], ["  #ABC ", "#aabbcc"],
    ["16, 185, 129", "#10b981"], ["16 185 129", "#10b981"], ["rgb(16, 185, 129)", "#10b981"], ["0,0,0", "#000000"],
    ["255, 255, 255", "#ffffff"],
  ] as const) assert.equal(parseColorInput(input), hex, input);
  for (const input of ["", "#ab", "#abcd", "#gggggg", "256, 0, 0", "1, 2", "rgb(1, 2, 3", "1, 2, 3)", "red", "1,2,3,4"]) {
    assert.equal(parseColorInput(input), null, input);
  }
});

test("rgb readout round-trips the hex", () => {
  assert.equal(hexToRgbText("#10b981"), "16, 185, 129");
  assert.equal(parseColorInput(hexToRgbText("#bef264")), "#bef264");
});

test("sanitize keeps only known families with valid colors", () => {
  assert.deepEqual(sanitizeToolChipColors({ tasks: "#ABCDEF", shell: "1,2,3", nope: "#000000", ops: "not-a-color", read: 5 }),
    { tasks: { text: "#abcdef" }, shell: { text: "#010203" } });
  assert.deepEqual(sanitizeToolChipColors({
    tasks: { text: "#ABCDEF", bg: "0,0,0" }, shell: { bg: "#111" }, ops: { text: "#123456", bg: "nope" },
    read: { text: "#123456", extra: "#000000" }, file: {}, web: { text: null, bg: "#222222" },
  }), { tasks: { text: "#abcdef", bg: "#000000" }, shell: { bg: "#111111" }, web: { bg: "#222222" } });
  for (const value of [null, undefined, "x", [], 3]) assert.deepEqual(sanitizeToolChipColors(value), {});
});

test("every registry family has a default chip color and an icon", () => {
  for (const family of TOOL_CHIP_FAMILIES) {
    assert.match(TOOL_CHIP_DEFAULTS[family], /^#[0-9a-f]{6}$/);
    assert.ok(toolFamilyIcon(family));
  }
  assert.equal(getToolMeta("mcp__bawthub__tasks_get").family, "tasks");
});

test("chip style reads the saved variable with the registry default as fallback", () => {
  assert.deepEqual(toolChipColorStyle("tasks"), {
    color: "var(--tool-chip-tasks, #bef264)",
    "--tool-chip-bg": "var(--tool-chip-tasks-bg)",
  });
});

test("the auto background is the text at 15% over the dark base", () => {
  assert.equal(autoToolChipBg("#0a1018"), "#0a1018");
  assert.equal(autoToolChipBg("#ffffff"), "#2f343b");
  assert.equal(autoToolChipBg("#bef264"), "#253223");
});

test("root sync sets saved families and clears reset ones", () => {
  const props = new Map<string, string>();
  const attrs = new Set<string>();
  const root = { style: {
    setProperty: (name: string, value: string) => { props.set(name, value); },
    removeProperty: (name: string) => { props.delete(name); return ""; },
  },
  setAttribute: (name: string) => { attrs.add(name); },
  removeAttribute: (name: string) => { attrs.delete(name); },
  } as unknown as HTMLElement;
  // TASK-2026: see-through panes flag the root only below 100%.
  applyToolChipColors(root, { pane: { bgOpacity: 20 } });
  assert.equal(attrs.has("data-tool-pane-clear"), true);
  applyToolChipColors(root, {});
  assert.equal(attrs.has("data-tool-pane-clear"), false);
  applyToolChipColors(root, { tasks: { text: "#123456", bg: "#010101" }, ops: { text: "#654321" } });
  assert.equal(props.get("--tool-chip-tasks"), "#123456");
  assert.equal(props.get("--tool-chip-tasks-bg"), "#010101");
  assert.equal(props.get("--tool-chip-ops"), "#654321");
  assert.equal(props.has("--tool-chip-ops-bg"), false);
  applyToolChipColors(root, { ops: { bg: "#020202" } });
  assert.equal(props.has("--tool-chip-tasks"), false);
  assert.equal(props.has("--tool-chip-tasks-bg"), false);
  assert.equal(props.has("--tool-chip-ops"), false);
  assert.equal(props.get("--tool-chip-ops-bg"), "#020202");
});

test("TASK-2026: the pane entry is kept like a family; unknown keys still drop", () => {
  assert.deepEqual(sanitizeToolChipColors({ pane: { text: "#EEEEEE", bg: "10,20,30" }, panes: "#000000" }),
    { pane: { text: "#eeeeee", bg: "#0a141e" } });
});

test("TASK-2026: pane bgOpacity is a whole percent, pane-only; 100 stores nothing", () => {
  assert.deepEqual(sanitizeToolChipColors({ pane: { bgOpacity: 40 } }), { pane: { bgOpacity: 40 } });
  assert.deepEqual(sanitizeToolChipColors({ pane: { bg: "#112233", bgOpacity: 100 } }), { pane: { bg: "#112233" } });
  assert.deepEqual(sanitizeToolChipColors({ pane: { bgOpacity: 40.5 } }), {});
  assert.deepEqual(sanitizeToolChipColors({ pane: { bgOpacity: 101 } }), {});
  assert.deepEqual(sanitizeToolChipColors({ shell: { text: "#000000", bgOpacity: 40 } }), {});
  assert.equal(toolPaneBg({ bgOpacity: 25 }), "color-mix(in srgb, #000000 25%, transparent)");
  assert.equal(toolPaneBg({ bg: "#112233" }), "#112233");
  assert.equal(toolPaneBg(undefined), undefined);
});

test("TASK-2026: pane frame/rim are pane-only colors; unset leaves the CSS defaults", () => {
  assert.deepEqual(sanitizeToolChipColors({ pane: { frame: "#102030", rim: "40,50,60" } }), { pane: { frame: "#102030", rim: "#28323c" } });
  assert.deepEqual(sanitizeToolChipColors({ shell: { frame: "#102030" } }), {});
  assert.deepEqual(sanitizeToolChipColors({ pane: { frame: "nope" } }), {});
  assert.ok(Object.values(toolFrameVars(undefined)).every((v) => v === undefined));
  const vars = toolFrameVars({ frame: "#102030", rim: "#405060" });
  assert.equal(vars["--tool-frame-a"], "#102030");
  assert.equal(vars["--tool-rim-a"], "#405060");
  assert.equal(vars["--tool-rim-b"], "color-mix(in srgb, #405060 72%, #000)");
});

test("TASK-2026: frameOpacity fades only the fill stops; pane-only; 100 stores nothing", () => {
  assert.deepEqual(sanitizeToolChipColors({ pane: { frameOpacity: 0 } }), { pane: { frameOpacity: 0 } });
  assert.deepEqual(sanitizeToolChipColors({ pane: { frameOpacity: 100 } }), {});
  assert.deepEqual(sanitizeToolChipColors({ shell: { text: "#000000", frameOpacity: 0 } }), {});
  const vars = toolFrameVars({ frameOpacity: 0 });
  assert.equal(vars["--tool-frame-a"], "color-mix(in srgb, #0e1830 0%, transparent)");
  assert.equal(vars["--tool-frame-b"], "color-mix(in srgb, #0c1429 0%, transparent)");
  assert.equal(vars["--tool-frame-alt"], "color-mix(in srgb, #111d38 0%, transparent)");
  assert.equal(vars["--tool-rim-a"], undefined);
});

test("TASK-2623: the header band tints the opaque hue, then fades with Frame opacity", () => {
  const faded = toolFrameVars({ frame: "#602080", frameOpacity: 0 });
  assert.equal(faded["--tool-head-a"], "color-mix(in srgb, color-mix(in srgb, #602080 86%, #fff) 0%, transparent)");
  assert.equal(faded["--tool-head-b"], "color-mix(in srgb, color-mix(in srgb, #602080 93%, #fff) 0%, transparent)");
  const opaque = toolFrameVars({ frame: "#602080" });
  assert.equal(opaque["--tool-head-a"], "color-mix(in srgb, #602080 86%, #fff)");
  const defaultFaded = toolFrameVars({ frameOpacity: 50 });
  assert.equal(defaultFaded["--tool-head-a"], "color-mix(in srgb, color-mix(in srgb, #0e1830 86%, #fff) 50%, transparent)");
});
