import assert from "node:assert/strict";
import { test } from "node:test";

import { routeRemembersBot } from "./useSetSelectedBot";

test("routeRemembersBot: remembers the bot unless the route says remember=0", () => {
  assert.equal(routeRemembersBot(""), true);
  assert.equal(routeRemembersBot("?thread=x"), true);
  assert.equal(routeRemembersBot("?remember=1"), true);
  assert.equal(routeRemembersBot("?remember=0"), false);
  assert.equal(routeRemembersBot("?a=b&remember=0"), false);
});
