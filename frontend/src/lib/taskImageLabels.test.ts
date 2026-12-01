import assert from "node:assert/strict";
import test from "node:test";
import {
  applyImageLabelsEdit,
  groupTaskImages,
  parseImageLabelsEdit,
  readImageLabels,
  type ImageLabels,
} from "./taskImageLabels";

const [A, B, C, D] = ["/api/chat/uploads/ma_A", "/api/chat/uploads/ma_B", "/api/chat/uploads/ma_C", "/api/chat/uploads/ma_D"];

test("stored labels are read leniently; anything malformed is Unsorted", () => {
  assert.deepEqual(readImageLabels(null), {});
  assert.deepEqual(readImageLabels([]), {});
  assert.deepEqual(readImageLabels({
    [A]: { role: "result", caption: "  Phone  " },
    [B]: { role: "bogus" },
    [C]: "result",
    [D]: { caption: "note only" },
  }), { [A]: { role: "result", caption: "Phone" }, [D]: { caption: "note only" } });
});

test("parse accepts roles, null clears and rejects bad shapes", () => {
  assert.deepEqual(parseImageLabelsEdit({}), { ok: true, value: undefined });
  assert.deepEqual(parseImageLabelsEdit({ imageLabelsSet: { [A]: { role: "result", caption: "x" }, [B]: { role: null } } }), {
    ok: true, value: { set: { [A]: { role: "result", caption: "x" }, [B]: { role: null } }, replaceResults: false },
  });
  assert.equal(parseImageLabelsEdit({ imageLabelsSet: { [A]: { role: "final" } } }).ok, false);
  assert.equal(parseImageLabelsEdit({ imageLabelsSet: [A] }).ok, false);
  assert.equal(parseImageLabelsEdit({ imageLabelsSet: { [A]: "result" } }).ok, false);
  assert.equal(parseImageLabelsEdit({ imageLabelsSet: { [A]: { caption: "x".repeat(201) } } }).ok, false);
  assert.equal(parseImageLabelsEdit({ replaceResults: "yes" }).ok, false);
  assert.deepEqual(parseImageLabelsEdit({ replaceResults: true }), { ok: true, value: { set: {}, replaceResults: true } });
});

test("adding a result keeps sibling results current unless the set is replaced explicitly", () => {
  const current: ImageLabels = { [A]: { role: "requirement" }, [B]: { role: "result", caption: "phone" } };
  const added = applyImageLabelsEdit(current, [A, B, C], { set: { [C]: { role: "result", caption: "desktop" } }, replaceResults: false });
  assert.deepEqual(added.labels, { ...current, [C]: { role: "result", caption: "desktop" } });

  const round2 = applyImageLabelsEdit(added.labels!, [A, B, C, D], { set: { [D]: { role: "result" } }, replaceResults: true });
  assert.deepEqual(round2.labels, {
    [A]: { role: "requirement" },
    [B]: { role: "history", caption: "phone" },
    [C]: { role: "history", caption: "desktop" },
    [D]: { role: "result" },
  });
});

test("replacing results never touches requirements or unsorted images", () => {
  const current: ImageLabels = { [A]: { role: "requirement" }, [B]: { role: "result" } };
  const { labels } = applyImageLabelsEdit(current, [A, B, C], { set: {}, replaceResults: true });
  assert.deepEqual(labels, { [A]: { role: "requirement" }, [B]: { role: "history" } });
});

test("a removed image loses its label; naming an image not on the task is refused", () => {
  const current: ImageLabels = { [A]: { role: "requirement" }, [B]: { role: "result" } };
  assert.deepEqual(applyImageLabelsEdit(current, [A], undefined).labels, { [A]: { role: "requirement" } });
  assert.deepEqual(applyImageLabelsEdit(current, [A, B], { set: { [C]: { role: "result" } }, replaceResults: false }),
    { labels: null, missing: [C] });
});

test("clearing role and caption makes an image Unsorted; no change reports null", () => {
  const current: ImageLabels = { [A]: { role: "result", caption: "x" } };
  assert.deepEqual(applyImageLabelsEdit(current, [A], { set: { [A]: { role: null, caption: "" } }, replaceResults: false }).labels, {});
  assert.equal(applyImageLabelsEdit(current, [A], { set: { [A]: { role: "result" } }, replaceResults: false }).labels, null);
  assert.equal(applyImageLabelsEdit(current, [A], undefined).labels, null);
});

test("groups come in display order, keep attachment order and skip empty groups", () => {
  const groups = groupTaskImages([A, B, C, D], { [B]: { role: "history" }, [C]: { role: "requirement", caption: "ref" }, [D]: { role: "history" } });
  assert.deepEqual(groups.map((g) => [g.key, g.items.map((i) => i.url)]), [
    ["requirement", [C]],
    ["unsorted", [A]],
    ["history", [B, D]],
  ]);
  assert.deepEqual(groups[0].items[0], { url: C, caption: "ref" });
});
