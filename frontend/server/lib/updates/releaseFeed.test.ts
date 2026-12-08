import assert from "node:assert/strict";
import test from "node:test";
import { compareRanks, parseFeedRelease, selectUpdate, updateNotificationTurnId, versionRank } from "./releaseFeed";

const rel = (tag: string, extra: Record<string, unknown> = {}) => ({
  tag_name: tag, name: `BawtHub ${tag}`, body: `Notes for ${tag}`, draft: false,
  prerelease: tag.includes("-rc."), immutable: true, published_at: "2026-12-01T00:00:00Z",
  html_url: "https://evil.example/elsewhere", ...extra,
});

test("versions rank finals above their release candidates", () => {
  assert.ok(compareRanks(versionRank("0.1.156")!, versionRank("0.1.156-rc.2")!) > 0);
  assert.ok(compareRanks(versionRank("0.1.10")!, versionRank("0.1.9")!) > 0);
  assert.equal(versionRank("0.1"), null);
  assert.equal(versionRank("01.2.3"), null);
});

test("only immutable, published, well-formed releases count", () => {
  assert.equal(parseFeedRelease(rel("v0.1.156", { immutable: false })), null);
  assert.equal(parseFeedRelease(rel("v0.1.156", { immutable: undefined })), null);
  assert.equal(parseFeedRelease(rel("v0.1.156", { draft: true })), null);
  assert.equal(parseFeedRelease(rel("0.1.156")), null);
  assert.equal(parseFeedRelease(rel("v0.1.156-beta")), null);
  // A prerelease flag must agree with the rc-ness of the version.
  assert.equal(parseFeedRelease(rel("v0.1.156", { prerelease: true })), null);
  assert.equal(parseFeedRelease(rel("v0.1.156-rc.1", { prerelease: false })), null);
});

test("the release link is built from the fixed repo, never the record", () => {
  assert.equal(parseFeedRelease(rel("v0.1.156"))?.url, "https://github.com/bawthub/bawthub/releases/tag/v0.1.156");
});

test("stable picks the newest final release and ignores previews", () => {
  const feed = [rel("v0.1.156"), rel("v0.1.158-rc.1"), rel("v0.1.157"), rel("v0.1.159", { immutable: false })];
  const s = selectUpdate(feed, "0.1.156", "stable");
  assert.equal(s.status, "update_available");
  assert.equal(s.latest?.version, "0.1.157");
});

test("preview includes release candidates", () => {
  const feed = [rel("v0.1.157"), rel("v0.1.158-rc.1")];
  assert.equal(selectUpdate(feed, "0.1.157", "preview").latest?.version, "0.1.158-rc.1");
});

test("the installed version or newer is up to date", () => {
  assert.equal(selectUpdate([rel("v0.1.157")], "0.1.157", "stable").status, "up_to_date");
  assert.equal(selectUpdate([rel("v0.1.157")], "v0.1.158", "stable").status, "up_to_date");
});

test("an unknown installed version is never up to date", () => {
  for (const installed of [null, "", "dev", "abc1234"]) {
    const s = selectUpdate([rel("v0.1.157")], installed, "stable");
    assert.equal(s.status, "installed_unknown", String(installed));
    assert.equal(s.latest?.version, "0.1.157");
  }
});

test("an unreadable feed and an empty channel are reported as such", () => {
  assert.deepEqual(selectUpdate(null, "0.1.157", "stable"), { status: "unavailable", latest: null });
  assert.equal(selectUpdate([rel("v0.1.158-rc.1"), "junk", null], "0.1.157", "stable").status, "no_eligible_release");
});

test("the notification key is per version, not per channel", () => {
  assert.equal(updateNotificationTurnId("0.1.157"), "release-update:0.1.157");
});
