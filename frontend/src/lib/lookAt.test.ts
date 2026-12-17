import assert from "node:assert/strict";
import test from "node:test";

import { isLookAtLink, lookAtTaskRef, lookAtWhere, parseLookAtInput } from "./lookAt";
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
  assert.deepEqual(parseLookAtInput([{ text: "  two\n lines ", link: "" }]), { items: [{ text: "two lines", link: null }] });
  assert.match(error([{ text: " " }]), /text is required/);
  assert.match(error([{ text: "x".repeat(161) }]), /over 160/);
  for (const link of ["https://example.test", "//example.test", "tasks", "/a\\b", 7]) {
    assert.match(error([{ text: "Look", link }]), /app path/, String(link));
  }
  assert.equal(error("nope"), "items must be a list");
  assert.ok(isLookAtLink("/tasks/tasks/TASK-12?x=1"));
});

test("the caption says where an item opens", () => {
  const names = (slug: string) => (slug === "nova" ? "Nova" : slug);
  assert.equal(lookAtWhere("/tasks/tasks/task-12", names), "Card · TASK-12");
  assert.equal(lookAtWhere("/bots/playground?open=pg_1", names), "Playground");
  assert.equal(lookAtWhere("/chat/nova?message=m1", names), "Chat · Nova");
  assert.equal(lookAtWhere("/settings/navigation", names), "Settings");
  assert.equal(lookAtWhere("/campus", names), "Open");
  assert.equal(lookAtWhere(null, names), null);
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
