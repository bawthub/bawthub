import assert from "node:assert/strict";
import test from "node:test";
import {
  applyLabelEdit, completeLabelDraft, countLabels, hasLabel, labelDraft, labelHref, labelTerm, normalizeLabels, parseLabelQuery, suggestLabels,
} from "./taskLabels";

test("case, stray spaces and quotes never make a second label", () => {
  assert.deepEqual(normalizeLabels(["Bot Idea", "  bot   idea ", '"bot idea"', "", "  ", "phone"]), ["bot idea", "phone"]);
  assert.equal(hasLabel({ labels: ["bot idea"] }, " Bot  IDEA"), true);
  assert.equal(hasLabel({ labels: ["bot ideas"] }, "bot idea"), false);
  assert.equal(hasLabel({}, "bot idea"), false);
});

test("an edit keeps every label it doesn't name", () => {
  assert.deepEqual(applyLabelEdit(["a", "b"], { add: ["C", "a"], remove: [] }), ["a", "b", "c"]);
  assert.deepEqual(applyLabelEdit(["a", "b"], { add: [], remove: [" B ", "gone"] }), ["a"]);
});

test("label: terms are read out of a search from any place in it", () => {
  assert.deepEqual(parseLabelQuery("label:phone"), { labels: ["phone"], text: "" });
  assert.deepEqual(parseLabelQuery('dark LABEL:"Bot  Idea" mode label:phone'), { labels: ["bot idea", "phone"], text: "dark mode" });
  assert.deepEqual(parseLabelQuery("label:bot idea"), { labels: ["bot"], text: "idea" });
  assert.deepEqual(parseLabelQuery('label:"bot id'), { labels: ["bot id"], text: "" });
  assert.deepEqual(parseLabelQuery("fix label: now"), { labels: [], text: "fix now" });
  assert.deepEqual(parseLabelQuery("mylabel:x  y"), { labels: [], text: "mylabel:x  y" });
});

test("a label being typed is suggested and finished in place", () => {
  assert.deepEqual(["label:", "dark label:Ph", 'label:"bot id', "label:phone ", 'label:"bot idea"', "phone"].map(labelDraft),
    ["", "ph", "bot id", null, null, null]);
  assert.equal(completeLabelDraft("dark label:b", "bot idea"), 'dark label:"bot idea" ');
  assert.equal(completeLabelDraft('label:"ph', "phone"), "label:phone ");
  for (const label of ["phone", "bot idea"]) assert.deepEqual(parseLabelQuery(labelTerm(label)).labels, [label]);
});

test("suggestions put labels that start with the text first, and leave out those already on the card", () => {
  const known = countLabels([{ labels: ["smartphone", "phone"] }, { labels: ["smartphone"] }, {}, { labels: ["phantom"] }]);
  assert.deepEqual(known[0], { label: "smartphone", count: 2 });
  assert.deepEqual(suggestLabels(known, "Ph").map((s) => s.label), ["phantom", "phone", "smartphone"]);
  assert.deepEqual(suggestLabels(known, "ph", ["phone"]).map((s) => s.label), ["phantom", "smartphone"]);
});

test("clicking a label filters the task view you are in, or opens All Tasks from anywhere else", () => {
  assert.equal(labelHref({ pathname: "/tasks/board", search: "?bot=alpha&taskModal=TASK-1&label=old" }, "bot idea"), "/tasks/board?bot=alpha&label=bot+idea");
  assert.equal(labelHref({ pathname: "/chat/alpha", search: "?message=1" }, "phone"), "/tasks/all?status=all&label=phone");
  assert.equal(labelHref({ pathname: "/tasks/tasks/TASK-1", search: "" }, "a&b"), "/tasks/all?status=all&label=a%26b");
});
