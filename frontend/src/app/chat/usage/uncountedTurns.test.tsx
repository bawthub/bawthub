/** TASK-1821: an anchored balance with unpriced turns is an estimate, not "unavailable". */
import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProviderUsageDetails } from "../ContextPill";
import { ProviderQuota } from "../ProviderQuota";
import { AccountDetails, type Account } from "../../(app)/(dashboard)/tools/settings/quotas/accounts";
import { AccountTiles } from "../../(app)/(dashboard)/tools/settings/quotas/AccountTiles";
import { CreditBreakdown } from "../../providers/creditRows";
import ProviderBalanceControl from "../../providers/ProviderBalanceControl";
import { balanceLeftText, uncountedTurnsNote } from "./providerQuota";
import { usageQueryOptions, validUsageBalance, type ProviderUsage, type UsageBalance } from "../useUsage";

// The live shape that showed "unavailable": anchor 135, 82.40 recorded, one turn cut off by a restart.
const estimate: UsageBalance = { amount_usd: 135, remaining_usd: 52.6, used_usd: 82.4, as_of: 1_792_000_000,
  source: "bawt_recorded_estimate", updated_at: 1_792_000_100, unpriced_turns: 1 };
const report: ProviderUsage = { provider: "sample_api", display_name: "Sample API", backend: null,
  kind: "balance", access_path_key: "sample-api", available: true, status: "ok", error: null,
  fetched_at: 1_792_000_200, cached: false, limits: [], balance_supported: true,
  manual_balance_supported: true, balance: estimate };

test("an anchored estimate with uncounted turns is a valid balance", () => {
  assert.equal(validUsageBalance(estimate), true);
  assert.equal(validUsageBalance({ ...estimate, unpriced_turns: 0 }), true);
  const older: Partial<UsageBalance> = { ...estimate };
  delete older.unpriced_turns;
  assert.equal(validUsageBalance(older), true);
});

test("a malformed uncounted-turn count, or one on provider-reported credit, fails closed", () => {
  for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "1", true, null]) {
    assert.equal(validUsageBalance({ ...estimate, unpriced_turns: bad }), bad === null, String(bad));
  }
  const provider = { amount_usd: null, remaining_usd: 40, used_usd: null, as_of: null, source: "provider_reported" };
  assert.equal(validUsageBalance(provider), true);
  assert.equal(validUsageBalance({ ...provider, unpriced_turns: 0 }), true);
  assert.equal(validUsageBalance({ ...provider, unpriced_turns: 2 }), false);
});

test("one wording for the estimate across surfaces", () => {
  assert.equal(balanceLeftText(estimate), "≈ $52.60 left");
  assert.equal(balanceLeftText({ ...estimate, unpriced_turns: 0 }), "$52.60 left");
  assert.equal(uncountedTurnsNote({ ...estimate, source: "provider_reported", amount_usd: null, used_usd: null, as_of: null }), null);
});

test("the usage query keeps the estimate instead of rejecting it", async (t) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(report)));
  try {
    const current = await client.fetchQuery(usageQueryOptions("bot", null, "sample-api"));
    assert.equal(current.balance?.remaining_usd, 52.6);
    assert.equal(current.balance?.unpriced_turns, 1);
  } finally {
    client.clear();
  }
});

test("chip, popover, row, details and breakdown render the estimate, never 'unavailable'", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("bot", null, "sample-api").queryKey, report);
  const account: Account = { provider: report, descriptor: { id: "sample-api", label: "Sample API",
    auth_methods: ["api_key"], connection: { provider: "sample-api", status: "connected", auth_method: "api_key",
      account: null, meta: {}, connected: true, connected_at: null, updated_at: null } } };
  try {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement("div", null,
        createElement(ProviderQuota, { selectedBot: "bot", model: "model@sample-api", modelLabel: "Model", provider: null }),
        createElement(ProviderUsageDetails, { selectedBot: "bot", model: "model@sample-api", withIcon: true }),
        createElement("div", { "data-row": "" }, createElement(AccountTiles, { accounts: [account], onRenamed: () => {} })),
        createElement(AccountDetails, { account, onBalanceRefresh: () => {}, onVisibility: () => {}, updating: false }),
        createElement(CreditBreakdown, { report, name: "Sample API" }))));
    assert.doesNotMatch(html, /unavailable/i);
    // Chip: approximate amount only; chip, tooltip and popover carry no uncounted-turn note.
    assert.match(html, />≈ \$52\.60<\/span> left<\/span>/);
    assert.doesNotMatch(html.slice(0, html.indexOf("data-row")), /uncounted/);
    // Only the usage details and the summary keep the caveat sentence.
    assert.equal(html.match(/1 turn since the balance was set had no recorded cost and is not subtracted/g)?.length, 2);
    // Nobody can fix those turns, so nothing says it unasked: closed details only, no warning color (TASK-4295).
    assert.equal(html.match(/<details/g)?.length, 2);
    assert.doesNotMatch(html, /<details[^>]* open/);
    const outside = html.replace(/<details.*?<\/details>/gs, "");
    assert.doesNotMatch(outside, /uncounted|may be lower/);
    assert.match(outside.slice(outside.indexOf("data-row")), /≈ \$52\.60/);
    assert.doesNotMatch(html, /text-amber|Dismiss notice/);
  } finally {
    client.clear();
  }
});

test("a fully priced estimate renders unchanged", () => {
  const priced = { ...report, balance: { ...estimate, unpriced_turns: 0 } };
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("bot", null, "sample-api").queryKey, priced);
  try {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement("div", null,
        createElement(ProviderQuota, { selectedBot: "bot", model: "model@sample-api", modelLabel: "Model", provider: null }),
        createElement(CreditBreakdown, { report: priced, name: "Sample API" }),
        createElement(AccountTiles, { accounts: [{ provider: priced }], onRenamed: () => {} }))));
    assert.doesNotMatch(html, /≈|uncounted/);
    assert.match(html, /\$52\.60/);
  } finally {
    client.clear();
  }
});

test("summary identifies app estimates and the ledger time, not the report fetch time", () => {
  const html = renderToStaticMarkup(createElement(CreditBreakdown, { report, name: "Sample API" }));
  assert.match(html, /App-recorded estimate, not a live provider balance/);
  assert.match(html, /Last ledger update/);
  assert.match(html, new RegExp(`datetime="${new Date(estimate.updated_at! * 1000).toISOString()}"`, "i"));
  assert.doesNotMatch(html, new RegExp(`datetime="${new Date(report.fetched_at! * 1000).toISOString()}"`, "i"));
  assert.match(html, /a model has no known price or a turn(?:&#x27;|&#39;|')s token counts never arrived/);
  assert.match(html, /1 turn uncounted/);
});

test("estimate provenance never borrows a fetch time or an anchor for missing ledger time", () => {
  for (const updated_at of [undefined, null, 0, -1, Number.NaN, Number.POSITIVE_INFINITY, 1e100]) {
    const html = renderToStaticMarkup(createElement(CreditBreakdown, {
      report: { ...report, balance: { ...estimate, updated_at } }, name: "Sample API",
    }));
    assert.match(html, /Last ledger update unavailable/);
    assert.doesNotMatch(html, /<time/);
  }
});

test("provider-reported credit is not mislabeled as an app estimate", () => {
  const html = renderToStaticMarkup(createElement(CreditBreakdown, {
    report: { ...report, balance: { ...estimate, source: "provider_reported", unpriced_turns: 0, credits: [{ amount_usd: 52.6, remaining_usd: 52.6, expires_at: null }] } }, name: "Sample API",
  }));
  assert.doesNotMatch(html, /App-recorded estimate|Last ledger update|uncounted|missing final costs/);
  assert.match(html, /\$52\.60/);
});

test("the balance form warns that an uncounted estimate isn't the credit to re-enter", () => {
  const form = (provider: typeof report) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(ProviderBalanceControl, { provider, onSaved: () => {} })));
  const html = form(report);
  assert.match(html, /The estimate has 1 turn uncounted.*Enter the credit your provider console shows, not the estimate/);
  const priced = form({ ...report, balance: { ...estimate, unpriced_turns: 0 } });
  assert.match(priced, /value="52\.60"/);
  assert.doesNotMatch(priced, /uncounted/);
});
