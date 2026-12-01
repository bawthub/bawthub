import assert from "node:assert/strict";
import test from "node:test";
import { HistoryRequestOwner } from "./historyRequestOwner";

test("replacement revokes an old page and its finally cannot release the new request", () => {
  const owner = new HistoryRequestOwner("bot:user:thread:anchor");
  const page = owner.begin("page")!;
  assert.equal(owner.begin("page"), null);
  const latest = owner.begin("replace")!;
  assert.equal(page.isCurrent(), false);
  page.finish();
  assert.equal(owner.begin("page"), null);
  latest.finish();
  assert.ok(owner.begin("page"));
});

test("navigation revokes old anchor, latest, and page responses", () => {
  for (const kind of ["replace", "page"] as const) {
    const owner = new HistoryRequestOwner("scope");
    const request = owner.begin(kind)!;
    owner.invalidate();
    assert.equal(request.isCurrent(), false);
    assert.ok(owner.begin("replace")?.isCurrent());
  }
});

test("a new replacement supersedes an already queued scroll completion", () => {
  const owner = new HistoryRequestOwner("scope");
  const first = owner.begin("replace")!;
  first.finish();
  assert.equal(first.isCurrent(), true);
  owner.begin("replace");
  assert.equal(first.isCurrent(), false);
});
