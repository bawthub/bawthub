import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import NotificationTitleRow from "./NotificationTitleRow";
import { formatDayTime } from "@/lib/dates";

const at = new Date(Date.now() - 5 * 3_600_000).toISOString();

test("a row shows its title, clock time and age, and says what the time marks", () => {
  const html = renderToStaticMarkup(<NotificationTitleRow at={at} timeLabel="Started">Title</NotificationTitleRow>);
  assert.ok(html.includes(`${formatDayTime(at)} ·`));
  assert.ok(html.includes(">5h<"));
  assert.match(html, new RegExp(`<time dateTime="${at}" title="Started `));
});

test("a row without a readable time is only its title", () => {
  for (const missing of [undefined, null, "soon"]) {
    assert.doesNotMatch(renderToStaticMarkup(<NotificationTitleRow at={missing}>Title</NotificationTitleRow>), /<time/);
  }
});

test("a wide-only row keeps its time off phones, where the title needs the width", () => {
  assert.match(renderToStaticMarkup(<NotificationTitleRow at={at} wideOnly>Title</NotificationTitleRow>), /<time[^>]* class="[^"]*hidden sm:contents"/);
  assert.doesNotMatch(renderToStaticMarkup(<NotificationTitleRow at={at}>Title</NotificationTitleRow>), /sm:contents/);
});
