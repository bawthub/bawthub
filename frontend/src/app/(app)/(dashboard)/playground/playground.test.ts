import { barsRoom, framePlace, nextBars, type Bars } from "./useViewerBars";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SCROLL_MESSAGE, folderOf, isTextKind, modifiedAgo, revisionOf, revisionSrc, sentAgo, trashDaysLeft, withScrollBridge,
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

test("trash shows the days left before it is deleted forever", () => {
  const now = Date.parse("2026-11-21T00:00:00Z");
  const trashed = artifact("a", { folder: "trash", trashed_at: "2026-11-11T00:00:00Z" });
  assert.equal(trashDaysLeft(trashed, 30, now), 20);
  assert.equal(trashDaysLeft(trashed, 5, now), 0);
  assert.equal(trashDaysLeft(trashed, 30, Date.parse("2026-11-10T23:59:58Z")), 30, "a server clock slightly ahead adds no day");
  assert.equal(trashDaysLeft(artifact("b"), 30, now), null);
});

test("archive and trash offer Undo; reversals don't", () => {
  assert.equal(UNDO.archive, "unarchive");
  assert.equal(UNDO.trash, "restore");
  assert.equal(UNDO.restore, undefined);
});

test("kinds and ages", () => {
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
  const [head, body, ...rest] = fresh.split(/<script>[\s\S]*?<\/script>/);
  assert.equal(head, "<!doctype html><html>", "never precedes the doctype");
  assert.equal(body, "<body><p>hi</p></body></html>\n");
  assert.deepEqual(rest, [""]);
  assert.match(fresh, /"x":0,"y":0,/);
  for (const [, script] of fresh.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Function(script), "the script parses");
  assert.match(fresh, new RegExp(SCROLL_MESSAGE));
  assert.match(withScrollBridge(html, { x: 12.6, y: 480 }), /"x":13,"y":480,/);
  assert.match(withScrollBridge(html, { x: Number.NaN, y: -5 }), /"x":0,"y":0,/);
});

const AT_TOP: Bars = { shown: true, note: true, turned: -150 };
/** Where the bars end up after the reader passes each position in turn. */
const scrolled = (from: Bars, ys: number[], full = false, room = 150) =>
  ys.reduce((bars, y) => nextBars(bars, framePlace({ y, pad: room, inner: 0 }), full), from);

test("the bars leave together once the content reaches their place, and return on a small scroll back (TASK-4145)", () => {
  assert.equal(scrolled(AT_TOP, [-100, -10]).shown, true, "nothing is there to show behind them yet");
  const away = scrolled(AT_TOP, [-10, 5]);
  assert.equal(away.shown, false);
  assert.equal(scrolled(away, [400, 390, 410, 395]).shown, false, "a wobble brings nothing back");
  const back = scrolled(away, [400, 390, 376]);
  assert.deepEqual([back.shown, back.note], [true, false], "over the content, without the description");
  assert.equal(scrolled(back, [386]).shown, true, "and a wobble sends nothing away");
  assert.equal(scrolled(back, [392]).shown, false);
  assert.deepEqual(scrolled(away, [-150]), AT_TOP, "all of it at the top");
});

test("scrolling inside a page never leaves the bars' room empty (TASK-4271)", () => {
  /** Page scroll and the scroll of a phone frame inside it, in turn. */
  const inside = (from: Bars, places: [y: number, inner: number][], pad = 150) =>
    places.reduce((bars, [y, inner]) => nextBars(bars, framePlace({ y, pad, inner }), false), from);
  const atTop = inside(AT_TOP, [[-150, 200], [-150, 900]]);
  assert.deepEqual([atTop.shown, atTop.note], [true, true], "the page is still at its top");
  assert.equal(inside(atTop, [[-60, 900]]).shown, true, "part of the room is still in view");
  const away = inside(atTop, [[-60, 900], [5, 900]]);
  assert.equal(away.shown, false, "the page has filled it");
  assert.equal(inside(away, [[5, 1200]]).shown, false);
  assert.equal(inside(away, [[-10, 1200]]).shown, true, "the page comes back down while the frame scrolls on");
  const top = inside(away, [[-150, 900]]);
  assert.deepEqual([top.shown, top.note], [true, true], "all of it, wherever the frame inside is");
  // Built of panels: no room in the page, so scrolling a panel sends the bars away.
  assert.equal(inside({ ...AT_TOP, turned: 0 }, [[0, 40]], 0).shown, false);
});

test("in full screen the top is the page's own; only scrolling back brings the bars", () => {
  const page: Bars = { shown: false, note: true, turned: 0 };
  assert.equal(scrolled(page, [0], true, 0).shown, false);
  assert.equal(scrolled(page, [100, 70], true, 0).shown, true);
  assert.equal(scrolled(page, [100, 70, 0], true, 0).shown, true);
});

test("the bars' room never resizes a page that scrolls, and full screen leaves none", () => {
  const at = { full: false, framed: true, tall: true, shown: true, atTop: true, rest: 150, height: 90 };
  assert.deepEqual(barsRoom(at), { scroller: 0, frame: 150, cover: 90 });
  assert.deepEqual(barsRoom({ ...at, shown: false }), { scroller: 0, frame: 150, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, full: true, shown: false }), { scroller: 0, frame: 0, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, full: true }), { scroller: 0, frame: 0, cover: 90 });
  // Built of panels: fitted below the bars, then given their place until the reader is back at the top.
  assert.deepEqual(barsRoom({ ...at, tall: false }), { scroller: 150, frame: 0, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, tall: false, shown: false }), { scroller: 0, frame: 0, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, tall: false, atTop: false }), { scroller: 0, frame: 0, cover: 90 });
  // A document scrolls in the viewer itself.
  const document = { ...at, framed: false, tall: false };
  assert.deepEqual(barsRoom(document), barsRoom({ ...document, shown: false }));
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
