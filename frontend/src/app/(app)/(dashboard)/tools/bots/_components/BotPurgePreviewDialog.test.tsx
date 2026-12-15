import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { purgePreviewFixture } from "../_lib/purgePreview.fixture";
import { BotPurgePreviewControl, PurgePreviewReport } from "./BotPurgePreviewDialog";
import { BotEditorHeader, BotEditorMenuItems } from "./BotEditorHeader";

function report() {
  return renderToStaticMarkup(createElement(PurgePreviewReport, { preview: purgePreviewFixture() }));
}

test("report separates deleted, kept and not-checked, and keeps unknown distinct from zero", () => {
  const html = report();
  assert.match(html, /Will be deleted/);
  assert.match(html, /Kept/);
  assert.match(html, /Not checked never means zero/);
  assert.match(html, /<span[^>]*>Unknown<\/span>/);
  assert.match(html, /<span[^>]*>0<\/span>/);
  assert.match(html, /aria-label="bot_profile_tags"/);
  assert.match(html, /can&#x27;t be undone/);
  assert.match(html, /don&#x27;t add them up/);
  assert.match(html, /d{64}/);
});

test("report flags storage it can't attribute to the bot", () => {
  const preview = purgePreviewFixture();
  preview.storage_ownership.status = "ambiguous";
  const html = renderToStaticMarkup(createElement(PurgePreviewReport, { preview }));
  assert.match(html, /can&#x27;t be tied to it alone \(ambiguous\)/);
});

test("control is on-demand and never opens a network observation during SSR", () => {
  const html = renderToStaticMarkup(createElement(BotPurgePreviewControl, { slug: "fixture-alpha", onDeleted: () => {} }));
  assert.match(html, /Delete and purge data…/);
  assert.doesNotMatch(html, /role="dialog"/);
});

for (const confirmDelete of [false, true]) {
  test(`header offers profile-only delete and an enabled delete-and-purge (confirmation=${confirmDelete})`, () => {
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const noop = () => {};
    try {
      const html = renderToStaticMarkup(createElement(QueryClientProvider, { client: query }, createElement(BotEditorHeader, {
        activeProfile: { slug: "fixture-alpha", name: "Fixture Alpha", default_model: "fixture-model" }, selectedSlug: "fixture-alpha", hasChanges: false,
        onReload: noop, confirmDelete, onRequestDelete: noop, onCancelDelete: noop, onDelete: noop,
        deleting: false, onPurged: noop, onInspect: noop,
      })));
      // TASK-3231: the delete actions live in the header's ⋯ menu.
      assert.match(html, /aria-label="Bot actions"/);
      const menu = renderToStaticMarkup(createElement(BotEditorMenuItems, {
        selectedSlug: "fixture-alpha", onInspect: noop, onReload: noop, onRequestDelete: noop, onRequestPurge: noop, close: noop,
      }));
      const buttons = menu.match(/<button\b[\s\S]*?<\/button>/g) ?? [];
      const purge = buttons.find((button) => button.includes("Delete and purge data"));
      assert.ok(purge && !purge.includes('disabled=""'));
      assert.doesNotMatch(html, /\(unavailable\)/);
      assert.ok(buttons.find((button) => button.includes("Delete profile only") && !button.includes('disabled=""')));
      if (confirmDelete) assert.match(html, /Associated data is retained/);
    } finally { query.clear(); }
  });
}
