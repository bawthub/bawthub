import assert from "node:assert/strict";
import test from "node:test";
import { hiddenBotIds, toggledBotHiding } from "./hiddenBots";

const REAL = { slug: "helper" };
const TESTER = { slug: "zz-check", test_bot: true };
const BOTS = [REAL, TESTER];

test("a test bot starts hidden and every other bot starts shown", () => {
  assert.deepEqual([...hiddenBotIds(BOTS, null, null)], ["zz-check"]);
  assert.deepEqual([...hiddenBotIds(BOTS, ["helper", "deleted-bot"], [])], ["helper", "zz-check"]);
});

test("missing or malformed saved lists leave only the defaults", () => {
  for (const saved of [undefined, null, "helper", {}, 42, [1, null]]) {
    assert.deepEqual([...hiddenBotIds(BOTS, saved, saved)], ["zz-check"]);
  }
});

test("Show bot keeps a test bot out, and Hide bot puts it back", () => {
  const out = toggledBotHiding(TESTER, ["other"], []);
  assert.deepEqual(out, { hidden: ["other"], shown: ["zz-check"] });
  assert.equal(hiddenBotIds(BOTS, out.hidden, out.shown).size, 0);
  const back = toggledBotHiding(TESTER, out.hidden, out.shown);
  assert.deepEqual(back, { hidden: ["other"], shown: [] });
  assert.deepEqual([...hiddenBotIds(BOTS, back.hidden, back.shown)], ["zz-check"]);
});

test("a test bot already on the hidden list still comes out with one Show bot", () => {
  const out = toggledBotHiding(TESTER, ["zz-check"], []);
  assert.deepEqual(out, { hidden: [], shown: ["zz-check"] });
});

test("an ordinary bot only ever uses the hidden list", () => {
  const hidden = toggledBotHiding(REAL, [], []);
  assert.deepEqual(hidden, { hidden: ["helper"], shown: [] });
  assert.deepEqual(toggledBotHiding(REAL, hidden.hidden, hidden.shown), { hidden: [], shown: [] });
});
