import { strict as assert } from "node:assert";
import { test } from "node:test";
import { acceptPaletteEvent, resolvePaletteRead, parseBotColorsChanged, resetPaletteClock } from "./botColorsLive";

const colors = [{ richName: "cyan", label: "Cyan", hex: "#06b6d4", sortOrder: 0 }];

test("TASK-3183: a bot_colors_changed frame carries the whole palette", () => {
  resetPaletteClock();
  const event = parseBotColorsChanged({ _type: "bot_colors_changed", at: 5, colors })!;
  assert.deepEqual(acceptPaletteEvent(event), colors);
});

test("TASK-3183: a replay older than the last read or event is dropped", () => {
  resetPaletteClock();
  resolvePaletteRead(10, colors);
  assert.equal(acceptPaletteEvent({ at: 9, colors }), null);
  assert.deepEqual(acceptPaletteEvent({ at: 11, colors }), colors);
  assert.equal(acceptPaletteEvent({ at: 10, colors }), null);
});

test("TASK-3183: malformed frames are ignored", () => {
  assert.equal(parseBotColorsChanged({ _type: "bot_colors_changed", colors }), null);
  assert.equal(parseBotColorsChanged({ _type: "bot_colors_changed", at: 1, colors: {} }), null);
});

test("codex r1 blocker 2: a read that started before an accepted event keeps the event's palette", () => {
  resetPaletteClock();
  const edited = [{ ...colors[0], hex: "#000000" }];
  acceptPaletteEvent({ at: 20, colors: edited });
  assert.deepEqual(resolvePaletteRead(15, colors), edited);
  assert.deepEqual(resolvePaletteRead(25, colors), colors);
});
