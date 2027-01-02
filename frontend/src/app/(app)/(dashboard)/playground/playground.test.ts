import { barsRoom, framePlace, nextBars, placeBars, type Bars } from "./useViewerBars";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  SCROLL_MESSAGE, folderOf, isTextKind, modifiedAgo, revisionOf, revisionSrc, sentAgo, trashDaysLeft, withScrollBridge,
  MEDIA_REQUEST, fillFramedUploads, framedUploads, withMediaBridge, versionChoices, versionSrc,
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

const AT_TOP: Bars = { at: "rest", slim: false, turned: -150 };
/** Where the bars end up after the reader passes each position in turn. */
const scrolled = (from: Bars, ys: number[], full = false, room = 150) =>
  ys.reduce((bars, y) => nextBars(bars, framePlace({ y, pad: room, inner: 0 }), full), from);
/** Where the bars' bottom edge is with the top of the content at `top`. */
const edge = (bars: Bars, top: number) => {
  const { height, up } = placeBars(bars, Math.max(0, top), 150, 90);
  return height - up;
};

test("from the top the bars leave and return exactly with the scroll, never over the content or short of it (TASK-4145)", () => {
  let bars = AT_TOP;
  const down = Array.from({ length: 33 }, (_, i) => i * 5);
  for (const gone of [...down, ...down.toReversed()]) {
    bars = scrolled(bars, [gone - 150]);
    assert.equal(edge(bars, 150 - gone), Math.max(0, 150 - gone), `scrolled ${gone}`);
    if (gone < 150) assert.equal(placeBars(bars, 150 - gone, 150, 90).height, 150, "in one piece");
  }
  assert.equal(bars.at, "rest");
  const away = scrolled(AT_TOP, [-10, 5]);
  assert.equal(away.at, "away");
  assert.equal(scrolled(away, [80, 20]).at, "away", "turned round near the top, they don't cover it");
  assert.equal(scrolled(away, [80, 20, -10]).at, "rest");
  let onward = scrolled(away, [200, 100]);
  for (const y of [125, 150, 200]) {
    onward = scrolled(onward, [y]);
    assert.equal(onward.at, "away", `and scrolling on down past ${y} doesn't bring them`);
  }
  assert.equal(scrolled(onward, [170]).at, "over", "only scrolling back again does");
});

test("further down the bars come back over the content on a small scroll back, and open out at the top", () => {
  const away = scrolled(AT_TOP, [400]);
  assert.equal(scrolled(away, [390, 410, 395]).at, "away", "a wobble brings nothing back");
  const back = scrolled(away, [390, 376]);
  assert.equal(back.at, "over");
  assert.deepEqual(placeBars(back, 0, 150, 90), { height: 90, up: 0 }, "without the description");
  assert.equal(scrolled(back, [386]).at, "over", "and a wobble sends nothing away");
  assert.equal(scrolled(back, [392]).at, "away");
  const near = scrolled(back, [100, -100]);
  assert.deepEqual(placeBars(near, 100, 150, 90), { height: 100, up: 0 }, "no gap below them");
  assert.deepEqual(scrolled(near, [-150]), AT_TOP);
  // Turned round before the top: they leave with the room, still folded.
  const turned = scrolled(near, [-60]);
  assert.equal(turned.at, "rest");
  assert.deepEqual(placeBars(turned, 60, 150, 90), { height: 90, up: 30 });
});

test("scrolling inside a page never leaves the bars' room empty (TASK-4271)", () => {
  /** Page scroll and the scroll of a phone frame inside it, in turn. */
  const inside = (from: Bars, places: [y: number, inner: number][], pad = 150) =>
    places.reduce((bars, [y, inner]) => nextBars(bars, framePlace({ y, pad, inner }), false), from);
  const atTop = inside(AT_TOP, [[-150, 200], [-150, 900]]);
  assert.equal(atTop.at, "rest", "the page is still at its top");
  assert.equal(inside(atTop, [[-60, 900]]).at, "rest", "part of the room is still in view");
  const away = inside(atTop, [[-60, 900], [5, 900]]);
  assert.equal(away.at, "away", "the page has filled it");
  assert.equal(inside(away, [[5, 1200]]).at, "away");
  assert.equal(inside(away, [[-10, 1200]]).at, "rest", "the page comes back down while the frame scrolls on");
  assert.equal(inside(away, [[-150, 900]]).at, "rest", "all of it, wherever the frame inside is");
});

test("in full screen the top is the page's own; only scrolling back brings the bars", () => {
  const page: Bars = { at: "away", slim: false, turned: 0 };
  assert.equal(scrolled(page, [0], true, 0).at, "away");
  assert.equal(scrolled(page, [100, 70], true, 0).at, "over");
  assert.equal(scrolled(page, [100, 70, 0], true, 0).at, "over");
});

test("the bars' room never resizes a page that scrolls, and full screen leaves none", () => {
  const at = { full: false, framed: true, tall: true, at: "rest" as Bars["at"], rest: 150, slim: 90 };
  assert.deepEqual(barsRoom(at), { scroller: 0, frame: 150, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, at: "away" }), { scroller: 0, frame: 150, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, at: "over" }), { scroller: 0, frame: 150, cover: 90 });
  assert.deepEqual(barsRoom({ ...at, full: true, at: "away" }), { scroller: 0, frame: 0, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, full: true, at: "over" }), { scroller: 0, frame: 0, cover: 90 });
  // Built of panels: fitted below the bars, which stay (TASK-5027).
  assert.deepEqual(barsRoom({ ...at, tall: false }), { scroller: 150, frame: 0, cover: 0 });
  assert.deepEqual(barsRoom({ ...at, tall: false, full: true, at: "away" }), { scroller: 0, frame: 0, cover: 0 });
  // A document scrolls in the viewer itself.
  const document = { ...at, framed: false, tall: false };
  assert.deepEqual(barsRoom(document), barsRoom({ ...document, at: "away" }));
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

test("a full-size picture loads in a page and in a mockup's own frames (TASK-5127)", () => {
  const full = "/api/chat/uploads/ma_01ABCDEFGHJKMNPQ/full";
  assert.deepEqual([...withMediaBridge(`<img src="${full}">`).paths], [full]);
  assert.deepEqual(framedUploads(`<iframe srcdoc="<img src=&quot;${full}&quot;>"></iframe>`), [full]);
});

test("uploads inside a mockup's own frames are written into them", () => {
  const one = "/api/chat/uploads/ma_01ABCDEFGHJKMNPQ", two = "/api/chat/uploads/ma_01ZZZZZZZZZZZZ/thumb";
  const html = `<img src="${one}"><iframe data-bh-phone="<img alt=&quot;a&quot; src=&quot;${one}&quot;>" `
    + `srcdoc="<img src=&quot;https://app.example.com${two}?x=1&amp;y=2&quot;><p>see ${one}</p>"></iframe>`;
  assert.deepEqual(framedUploads(html), [one, two]);
  const out = fillFramedUploads(html, new Map([[one, "data:image/png;base64,AA"]]));
  assert.match(out, /^<img src="\/api\/chat/, "the page's own picture is the media bridge's");
  assert.match(out, /alt=&quot;a&quot; src=&quot;data:image\/png;base64,AA&quot;>/);
  assert.ok(out.includes(`example.com${two}?x=1&amp;y=2&quot;`), "one that couldn't be read stays");
  assert.ok(out.includes(`<p>see ${one}</p>`));
});

test("a document without uploads is left exactly as it was", () => {
  const html = "<p>no media</p>";
  const { html: out, paths } = withMediaBridge(html);
  assert.equal(out, html);
  assert.equal(paths.size, 0);
});
