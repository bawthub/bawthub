import assert from "node:assert/strict";
import test from "node:test";
import { artifactPopupOnTop, readArtifactPopup, withArtifactPopup } from "./artifactPopupUrl";
import { pageRewriteOnClose, pageSearch, withTaskOnTop } from "@/app/tasks/taskModalUrl";

const A = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
const B = "pg_01JABCDEFGHJKMNPQRSTVWXYZ1";

test("reads only a real item id", () => {
  assert.equal(readArtifactPopup(`?pgItem=${A}`), A);
  for (const search of ["", "?pgItem=", "?pgItem=../x", `?open=${A}`]) assert.equal(readArtifactPopup(search), null, search);
});

test("sets and clears the item without touching the page's own query", () => {
  assert.equal(withArtifactPopup("?bot=al", A), `?bot=al&pgItem=${A}`);
  assert.equal(withArtifactPopup(`?pgItem=${A}&bot=al`, B), `?bot=al&pgItem=${B}`);
  assert.equal(withArtifactPopup(`?pgItem=${A}`, null), "");
});

test("the popup opened last is on top", () => {
  const item = withArtifactPopup("?taskModal=TASK-1", A);
  assert.equal(artifactPopupOnTop(item), true, "an item from a task");
  const task = withTaskOnTop(item, "TASK-2");
  assert.equal(task, `?pgItem=${A}&taskModal=TASK-2`);
  assert.equal(artifactPopupOnTop(task), false, "a task from that item");
  assert.equal(artifactPopupOnTop("?taskModal=TASK-1"), false);
});

test("an item opened over a task is not part of the page the task returns to", () => {
  assert.equal(pageSearch(`?bot=al&taskModal=TASK-1&pgItem=${A}`), "?bot=al");
  const at = (search: string) => ({ pathname: "/tasks", search });
  assert.equal(pageRewriteOnClose(at(""), at(`?taskModal=TASK-1&pgItem=${A}`)), null);
  assert.equal(pageRewriteOnClose(at(`?pgItem=${A}`), at(`?pgItem=${A}&taskModal=TASK-1&view=all`)), "?view=all");
});
