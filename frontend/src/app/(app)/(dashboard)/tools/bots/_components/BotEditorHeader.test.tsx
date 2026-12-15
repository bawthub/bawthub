import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const window = new Window({ url: "http://localhost/tools/bots" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: window },
  document: { configurable: true, value: window.document },
  navigator: { configurable: true, value: window.navigator },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});

// Header-only, offline test: grant and purge controls must not query live bots.
mock.module("@/app/chat/OpsApproverBadge", {
  namedExports: { OpsApproverBadge: () => null, useOpsApproverGrant: () => ({ held: false, grant: null }) },
});
mock.module("./BotPurgePreviewDialog", { namedExports: { BotPurgePreviewControl: () => null } });

let BotEditorHeader: typeof import("./BotEditorHeader").BotEditorHeader;
let createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ BotEditorHeader } = await import("./BotEditorHeader"));
  ({ createRoot } = await import("react-dom/client"));
});

test("TASK-2166: header follows the selected saved profile, not a generic current model or draft", async (t) => {
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Unexpected network request in offline header test");
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const snark = { slug: "snark", name: "Snark", default_model: "claude-opus-5-5@anthropic-oauth" };
  const other = { slug: "fixture-other", name: "Other fixture", default_model: "gpt-6.1-sol" };
  const noop = () => {};
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } });
  const render = async (activeProfile: typeof snark | null, selectedSlug: string, hasChanges = false) => {
    await act(async () => root.render(
      <QueryClientProvider client={queryClient}>
        <BotEditorHeader activeProfile={activeProfile} selectedSlug={selectedSlug} hasChanges={hasChanges}
          onReload={noop} confirmDelete={false} onRequestDelete={noop} onCancelDelete={noop}
          onDelete={noop} deleting={false} onPurged={noop} onInspect={noop} />
      </QueryClientProvider>,
    ));
  };
  const model = () => host.querySelector("p")?.textContent;
  try {
    await render(other, other.slug);
    assert.equal(model(), "Configured model: gpt-6.1-sol");

    // TASK-2365: the card scrolls with the page; pinning it covered the form on phones.
    const card = host.firstElementChild as HTMLElement;
    assert.equal(card.classList.contains("sticky"), false);
    assert.equal(card.getAttribute("style"), null);

    // Selection changes before its request resolves: no stale name/model.
    await render(other, snark.slug);
    assert.equal(host.querySelector("h2")?.textContent, "snark");
    assert.equal(model(), "Configured model: -");

    await render(snark, snark.slug);
    assert.equal(host.querySelector("h2")?.textContent, "Snark");
    assert.equal(model(), "Configured model: claude-opus-5-5@anthropic-oauth");
    assert.equal(host.textContent?.includes("gpt-6.1-sol"), false);

    // A pending model edit changes the form, not the saved profile snapshot.
    await render(snark, snark.slug, true);
    assert.equal(model(), "Configured model: claude-opus-5-5@anthropic-oauth");
    assert.ok([...host.querySelectorAll("span")].some((node) => node.textContent === "Unsaved"));

    // Save/reload replaces the snapshot; the header must follow that value.
    await render({ ...snark, default_model: "fixture-saved-model@fixture-route" }, snark.slug);
    assert.equal(model(), "Configured model: fixture-saved-model@fixture-route");
    assert.equal([...host.querySelectorAll("span")].some((node) => node.textContent === "Unsaved"), false);

    await render({ ...snark, default_model: "" }, snark.slug);
    assert.equal(model(), "Configured model: -");
    await render(null, snark.slug);
    assert.equal(model(), "Configured model: -");
  } finally {
    await act(async () => root.unmount());
    queryClient.clear();
    host.remove();
    assert.equal(network.mock.callCount(), 0);
  }
});
