import React from "react";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BotPickerAvatar, BotAvatar, OPS_APPROVER_LABEL } from "./BotAvatar";
import { derivePalette } from "@/lib/botColorUtils";

// TASK-1660: every bot picker (the sidebar rail, dropdown, tiles, thread
// picker) draws its own ring for "selected". An approve_ops holder's gold ring
// there read as a second selection, so pickers show only the seal and label.

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
after(() => queryClient.clear());
const palette = derivePalette("#3b82f6");
const render = (el: React.ReactElement) =>
  renderToStaticMarkup(<QueryClientProvider client={queryClient}>{el}</QueryClientProvider>);

/** The picker's selection rim: the inset overlay drawn only when selected. */
const SELECTION_RIM = /pointer-events-none absolute inset-0 z-10 rounded-full/;

for (const selected of [true, false]) {
  for (const opsApprover of [true, false]) {
    test(`picker avatar: selected=${selected}, ops approver=${opsApprover}`, () => {
      const html = render(
        <BotPickerAvatar avatar="🤖" palette={palette} size="md" selected={selected} opsApprover={opsApprover} />,
      );
      assert.doesNotMatch(html, /grant-gold-ring/, "a picker never draws the gold ring");
      assert.equal(SELECTION_RIM.test(html), selected, "the selection rim marks only the selected bot");
      assert.equal(/grant-gold-seal/.test(html), opsApprover);
      assert.equal(html.includes(OPS_APPROVER_LABEL), opsApprover, "the role stays announced");
    });
  }
}

test("outside pickers an ops approver keeps the gold ring", () => {
  const html = render(<BotAvatar avatar="🤖" palette={palette} size="md" opsApprover />);
  assert.match(html, /grant-gold-ring/);
  assert.match(html, /grant-gold-seal/);
});
