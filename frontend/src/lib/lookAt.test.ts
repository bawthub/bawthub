import assert from "node:assert/strict";
import test from "node:test";

import { askFromSteps, isLookAtLink, isReviewItemId, lookAtFullText, lookAtTaskRef, parseLookAtInput, reviewLookAtItems } from "./lookAt";
import { parseLookAtChanged } from "./lookAtLive";
import { HOME_WIDGETS, widgetOn } from "./homeWidgets";

const error = (input: unknown) => {
  const parsed = parseLookAtInput(input);
  return "error" in parsed ? parsed.error : "ok";
};

test("the list is capped at 4 items (TASK-3335)", () => {
  const item = { text: "Look" };
  assert.equal(error([item, item, item, item]), "ok");
  assert.equal(error([item, item, item, item, item]), "at most 4 items");
  assert.equal(error([]), "ok");
});

test("items need short text and an in-app link", () => {
  assert.deepEqual(parseLookAtInput([{ text: "  two\n lines ", link: "" }]), { items: [{ text: "two lines", ask: null, link: null }] });
  assert.deepEqual(parseLookAtInput([{ text: "Menu", ask: " Which\none? " }]), { items: [{ text: "Menu", ask: "Which one?", link: null }] });
  assert.match(error([{ text: "Menu", ask: "x".repeat(241) }]), /ask over 240/);
  assert.match(error([{ text: "Menu", ask: 7 }]), /ask must be text/);
  assert.match(error([{ text: " " }]), /text is required/);
  assert.match(error([{ text: "x".repeat(161) }]), /over 160/);
  for (const link of ["https://example.test", "//example.test", "tasks", "/a\\b", 7]) {
    assert.match(error([{ text: "Look", link }]), /app path/, String(link));
  }
  assert.equal(error("nope"), "items must be a list");
  assert.ok(isLookAtLink("/tasks/tasks/TASK-12?x=1"));
});

test("TASK-4469: a review row asks its card's last question, or shows its longest step", () => {
  assert.equal(askFromSteps(["Open it at phone width.", "Keep the blue one? Or the green one?", "Say yes, or what to change"]), "Or the green one?");
  assert.equal(askFromSteps(["Compare the two\nmenus side by side", "Say yes"]), "Compare the two menus side by side");
  for (const none of [null, [], [" ", 7]]) assert.equal(askFromSteps(none), null);
  assert.equal(askFromSteps(["x".repeat(400)])?.length, 240);
});

test("an item reads as one string where its parts aren't shown apart", () => {
  assert.equal(lookAtFullText({ text: "Menu", ask: "Which one?" }), "Menu: Which one?");
  assert.equal(lookAtFullText({ text: "Menu" }), "Menu");
  assert.equal(lookAtFullText(null), "");
});

test("only a card link opens the task popup in place", () => {
  assert.equal(lookAtTaskRef("/tasks/tasks/task-12"), "TASK-12");
  assert.equal(lookAtTaskRef("/tasks/tasks/TASK-12/?tab=reviews#top"), "TASK-12");
  assert.equal(lookAtTaskRef("/tasks"), null);
  assert.equal(lookAtTaskRef("/tasks/tasks/TASK-12/reviews"), null);
  assert.equal(lookAtTaskRef("/chat/nova?message=TASK-12"), null);
  assert.equal(lookAtTaskRef(null), null);
});

test("look_at_changed frames carry the whole list", () => {
  const items = [{ id: "a", text: "Look", link: null, setBy: "coord", setAt: "t", dismissedAt: null }];
  assert.deepEqual(parseLookAtChanged({ _type: "look_at_changed", user_id: "u", at: 5, items }), { user_id: "u", at: 5, items });
  assert.equal(parseLookAtChanged({ _type: "notification_changed", user_id: "u", at: 5, items }), null);
  assert.equal(parseLookAtChanged({ _type: "look_at_changed", user_id: "u", items }), null);
});

test("home widgets default on except task activity, and a saved choice wins", () => {
  assert.deepEqual(HOME_WIDGETS.filter((w) => !w.defaultOn).map((w) => w.id), ["taskActivity"]);
  assert.equal(widgetOn({}, "lookAt"), true);
  assert.equal(widgetOn({}, "taskActivity"), false);
  assert.equal(widgetOn({ taskActivity: true, quotas: false }, "taskActivity"), true);
  assert.equal(widgetOn({ quotas: false }, "quotas"), false);
});

const reviewCard = (checkLinks: unknown) => ({ shortId: "TASK-7", title: "Pose editor", checkLinks, updatedAt: "2026-01-01T00:00:00.000Z", agentBotId: "ada" });

test("TASK-3630: review items come only from Playground item links, labelled by the link", () => {
  const items = reviewLookAtItems([reviewCard([
    { label: "Mockup", path: "/media/playground?open=pg_01ABCDEFGH", steps: ["Is this it?"] },
    { label: "Tasks", path: "/tasks/tasks/TASK-7", steps: [] },
    { label: "", path: "/bots/playground?x=1&open=pg_02DEFGHIJK", steps: [] },
  ])]);
  assert.deepEqual(items.map((i) => [i.text, i.ask, i.task, i.link]), [
    ["Mockup", "Is this it?", "TASK-7", "/media/playground?open=pg_01ABCDEFGH"],
    ["Pose editor", null, "TASK-7", "/bots/playground?x=1&open=pg_02DEFGHIJK"],
  ]);
  assert.ok(items.every((i) => isReviewItemId(i.id)));
});

test("TASK-3630: a changed link gives a new id, so a dismissal doesn't hide it", () => {
  const a = reviewLookAtItems([reviewCard([{ label: "M", path: "/media/playground?open=pg_0000000001", steps: [] }])])[0];
  const b = reviewLookAtItems([reviewCard([{ label: "M", path: "/media/playground?open=pg_0000000002", steps: [] }])])[0];
  assert.notEqual(a.id, b.id);
});

test("TASK-3630: malformed checkLinks give no review items", () => {
  assert.deepEqual(reviewLookAtItems([reviewCard(null), reviewCard([null, { path: 5 }])]), []);
});
