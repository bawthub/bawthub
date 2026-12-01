import assert from "node:assert/strict";
import test from "node:test";
import { APP_ACTIONS, findAppAction, isAppActionId } from "./appActions";
import { ICONS } from "./slashCommands";
import { NAVIGATION_ICON_REFS } from "@/app/navigationIconRegistry";

test("app action registry: unique ids, lookups, and icons every binding surface can render", () => {
  const ids = APP_ACTIONS.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const action of APP_ACTIONS) {
    assert.equal(isAppActionId(action.id), true);
    assert.equal(findAppAction(action.id), action);
    assert.ok(NAVIGATION_ICON_REFS.includes(action.icon), `${action.id} shortcut icon`);
    assert.ok(action.slashIcon in ICONS, `${action.id} slash icon`);
  }
  assert.equal(isAppActionId("message-bots"), true);
  for (const bad of ["nope", "", null, undefined, 3, { id: "message-bots" }]) {
    assert.equal(isAppActionId(bad), false);
    assert.equal(findAppAction(bad), null);
  }
});
