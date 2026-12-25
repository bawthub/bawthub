import { hidesDescription } from "./useDescriptionRoom";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SCROLL_MESSAGE, folderOf, formatSize, isTextKind, modifiedAgo, revisionOf, revisionSrc, sentAgo, statusLabel, trashDaysLeft, withScrollBridge,
  MEDIA_REQUEST, withMediaBridge, versionChoices, versionSrc,
  type PlaygroundArtifact,
} from "./api";
import { UNDO } from "./mailbox";

function artifact(id: string, extra: Partial<PlaygroundArtifact> = {}): PlaygroundArtifact {
  return {
    id, sender_bot_id: "bot-a", title: id, note: null, kind: "image", mime: "image/png", filename: null,
    size_bytes: 10, created_at: "2026-11-11T00:00:00Z", opened_at: null, expired_at: null, status: "unopened",
    ...extra,
  };
}

test("folder comes from the server, or is derived for older servers", () => {
  assert.equal(folderOf(artifact("a", { folder: "archive" })), "archive");
  assert.equal(folderOf(artifact("a")), "inbox");
  assert.equal(folderOf(artifact("a", { archived_at: "2026-11-11T01:00:00Z" })), "archive");
  assert.equal(folderOf(artifact("a", { archived_at: "x", trashed_at: "2026-11-11T01:00:00Z" })), "trash");
  assert.equal(folderOf(artifact("a", { status: "expired", trashed_at: "x" })), "deleted");
});

test("labels read like mail", () => {
  assert.equal(statusLabel(artifact("a")), "Unread");
  assert.equal(statusLabel(artifact("a", { status: "opened" })), "Read");
  assert.equal(statusLabel(artifact("a", { folder: "trash" })), "In Trash");
  assert.equal(statusLabel(artifact("a", { status: "expired" })), "Deleted");
});

test("trash shows the days left before it is deleted forever", () => {
  const now = Date.parse("2026-11-21T00:00:00Z");
  const trashed = artifact("a", { folder: "trash", trashed_at: "2026-11-11T00:00:00Z" });
  assert.equal(trashDaysLeft(trashed, 30, now), 20);
  assert.equal(trashDaysLeft(trashed, 5, now), 0);
  assert.equal(trashDaysLeft(artifact("b"), 30, now), null);
});

test("archive and trash offer Undo; reversals don't", () => {
  assert.equal(UNDO.archive, "unarchive");
  assert.equal(UNDO.trash, "restore");
  assert.equal(UNDO.restore, undefined);
});

test("sizes, kinds and ages", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(2048), "2.0 KB");
  assert.equal(isTextKind("html"), true);
  assert.equal(isTextKind("image"), false);
  const now = Date.parse("2026-11-11T02:00:00Z");
  assert.equal(sentAgo("2026-11-11T01:59:30Z", now), "just now");
  assert.equal(sentAgo("2026-11-11T00:00:00Z", now), "2h ago");
  // TASK-3487: the modified time shows once revised.
  assert.equal(modifiedAgo({ created_at: "2026-11-10T00:00:00Z", updated_at: null }, now), "1d ago");
  assert.equal(modifiedAgo({ created_at: "2026-11-10T00:00:00Z", updated_at: "2026-11-11T01:55:00Z" }, now), "edited 5m ago");
});

test("revisions: older servers read as v1 and media URLs change per revision (TASK-2625)", () => {
  assert.equal(revisionOf(artifact("a")), 1);
  assert.equal(revisionOf(artifact("a", { revision: 3 })), 3);
  assert.equal(revisionSrc("/api/playground/a/content?token=t", 1), "/api/playground/a/content?token=t");
  assert.equal(revisionSrc("/api/playground/a/content?token=t", 3), "/api/playground/a/content?token=t&rev=3");
  assert.equal(revisionSrc("/api/playground/a/preview", 2), "/api/playground/a/preview?rev=2");
});

test("history picker lists the live revision first, then earlier ones newest first (TASK-3487)", () => {
  const item = artifact("a", {
    revision: 3, updated_at: "2026-11-12T10:00:00Z", revised_by_bot_id: "nyx", sender_bot_id: "vex",
  });
  const choices = versionChoices(item, [
    { revision: 1, author_bot_id: "vex", created_at: "2026-11-11T00:00:00Z", kind: "markdown", filename: null },
    { revision: 2, author_bot_id: "byte", created_at: "2026-11-12T09:00:00Z", kind: "image", filename: "b.png" },
  ]);
  assert.deepEqual(choices, [
    { revision: 3, at: "2026-11-12T10:00:00Z", bot: "nyx", latest: true, kind: "image", filename: null },
    { revision: 2, at: "2026-11-12T09:00:00Z", bot: "byte", latest: false, kind: "image", filename: "b.png" },
    { revision: 1, at: "2026-11-11T00:00:00Z", bot: "vex", latest: false, kind: "markdown", filename: null },
  ]);
  // A never-revised artifact is just its live version, by its sender.
  assert.deepEqual(versionChoices(artifact("b"), []),
    [{ revision: 1, at: "2026-11-11T00:00:00Z", bot: "bot-a", latest: true, kind: "image", filename: null }]);
  assert.equal(versionSrc("/api/playground/a/content?token=t", 2), "/api/playground/a/content?token=t&version=2");
});

test("the scroll bridge is appended after the document and restores a sane position", () => {
  const html = "<!doctype html><html><body><p>hi</p></body></html>";
  const fresh = withScrollBridge(html, null);
  assert.ok(fresh.startsWith(html), "never precedes the doctype");
  assert.match(fresh, /var x=0,y=0,/);
  assert.doesNotThrow(() => new Function(/<script>([\s\S]*)<\/script>/.exec(fresh)![1]), "the script parses");
  assert.match(fresh, new RegExp(SCROLL_MESSAGE));
  assert.match(withScrollBridge(html, { x: 12.6, y: 480 }), /var x=13,y=480,/);
  assert.match(withScrollBridge(html, { x: Number.NaN, y: -5 }), /var x=0,y=0,/);
});

test("the description hides past its own height and returns only at the top (TASK-3916)", () => {
  assert.equal(hidesDescription(false, 0, 100), false);
  assert.equal(hidesDescription(false, 108, 100), false, "a page that barely scrolls keeps it");
  assert.equal(hidesDescription(false, 109, 100), true);
  // Hiding scrolls the content back by the height it freed; that must not bring it back.
  assert.equal(hidesDescription(true, 109 - 100, 100), true);
  assert.equal(hidesDescription(true, 0, 0), false);
});

test("the media bridge hands embedded uploads to the viewer, on any host (TASK-3164)", () => {
  const html = '<video controls src="https://app.example.com/api/chat/uploads/ma_01ABCDEFGHJKMNPQ"></video>'
    + "<img src='/api/chat/uploads/ma_01ZZZZZZZZZZZZ/thumb?x=1' alt=t>"
    + '<video poster="/api/chat/uploads/ma_01PPPPPPPPPPPP/preview"><source SRC="/api/chat/uploads/ma_01ABCDEFGHJKMNPQ" type="video/mp4"></video>'
    + '<img src="https://cdn.example.com/a.png"><p>see /api/chat/uploads/ma_01QQQQQQQQQQQQ</p>';
  const { html: out, paths } = withMediaBridge(html);
  assert.deepEqual([...paths].sort(), [
    "/api/chat/uploads/ma_01ABCDEFGHJKMNPQ",
    "/api/chat/uploads/ma_01PPPPPPPPPPPP/preview",
    "/api/chat/uploads/ma_01ZZZZZZZZZZZZ/thumb",
  ]);
  assert.match(out, /<video controls data-pg-src="\/api\/chat\/uploads\/ma_01ABCDEFGHJKMNPQ">/);
  assert.match(out, /<img data-pg-src='\/api\/chat\/uploads\/ma_01ZZZZZZZZZZZZ\/thumb' alt=t>/);
  assert.match(out, /data-pg-poster="\/api\/chat\/uploads\/ma_01PPPPPPPPPPPP\/preview"/);
  assert.match(out, /<source data-pg-src=/);
  assert.match(out, /<img src="https:\/\/cdn.example.com\/a.png">/, "other images untouched");
  assert.match(out, /see \/api\/chat\/uploads\/ma_01QQQQQQQQQQQQ/, "text is not an attribute");
  assert.ok(out.includes(MEDIA_REQUEST));
});

test("a document without uploads is left exactly as it was", () => {
  const html = "<p>no media</p>";
  const { html: out, paths } = withMediaBridge(html);
  assert.equal(out, html);
  assert.equal(paths.size, 0);
});
