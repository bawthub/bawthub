import assert from "node:assert/strict";
import test from "node:test";
import { isOrdinaryTaskLinkActivation, taskRefFromLink } from "./taskLink";

const dev = "https://dev.bawthub.com";

const click = {
  button: 0,
  defaultPrevented: false,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
};

test("ordinary click and keyboard activation open the task modal", () => {
  assert.equal(isOrdinaryTaskLinkActivation(click), true);
});

for (const option of ["metaKey", "ctrlKey", "shiftKey", "altKey", "defaultPrevented"] as const) {
  test(`${option} preserves native navigation`, () => {
    assert.equal(isOrdinaryTaskLinkActivation({ ...click, [option]: true }), false);
  });
}

test("middle-click preserves native new-tab behavior", () => {
  assert.equal(isOrdinaryTaskLinkActivation({ ...click, button: 1 }), false);
});

for (const href of [
  "/tasks/tasks/TASK-938",
  "/tasks/tasks/task-938/",
  "../../tasks/tasks/TASK-938",
  "https://app.bawthub.com/tasks/tasks/TASK-938",
  "https://dev.bawthub.com/tasks/tasks/TASK-938",
  "/tasks/projects?project=unused&task=TASK-938",
  "/tasks/board?taskModal=TASK-938",
  "https://app.bawthub.com/chat/snark?taskModal=task-938",
]) {
  test(`recognizes first-party task link: ${href}`, () => {
    assert.equal(taskRefFromLink(href, `${dev}/chat/snark`), "TASK-938");
  });
}

test("keeps the existing task-id quicklink usable", () => {
  assert.equal(taskRefFromLink("/tasks/tasks/cmuikwmfn006l0mmzmwnct0fw", dev), "cmuikwmfn006l0mmzmwnct0fw");
});

for (const href of [
  "https://example.com/tasks/tasks/TASK-938",
  "https://dev.bawthub.com.evil.example/tasks/tasks/TASK-938",
  "//example.com/tasks/tasks/TASK-938",
  "http://app.bawthub.com/tasks/tasks/TASK-938",
  "https://fixture-user@links.example.test/tasks/tasks/TASK-938",
  "/api/tasks/tasks/TASK-938",
  "/tasks/tasks/TASK-938/other",
  "/tasks/tasks/%2E%2E",
  "/tasks/projects?project=abc",
  "/tasks/projects?task=not-a-task",
  "/chat/snark?task=TASK-938",
  "/tasks/board?taskModal=not-a-task",
  "https://example.com/tasks/board?taskModal=TASK-938",
  "javascript:alert(1)",
]) {
  test(`leaves non-task destinations alone: ${href}`, () => {
    assert.equal(taskRefFromLink(href, dev), null);
  });
}
