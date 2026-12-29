import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProviderQuota } from "./ProviderQuota";
import { ProviderUsageDetails, UsagePopover } from "./ContextPill";
import { TurnStats } from "./TurnStats";
import { AssistantFooter } from "./AssistantFooter";
import { ManualSpeakContext, type ManualSpeak } from "./useManualSpeak";
import { useAppStore } from "@/lib/useAppStore";
import { STATS_GROUP_BUTTON, STATS_METRICS_ROW, STATS_PROVIDER_ROW, STATS_WIDE_INLINE, statsShowFrom } from "./turnStatsLayout";
import { usageQueryOptions } from "./useUsage";
import { publishLiveTurnUsage } from "./usage/liveTurnUsage";

const props = {
  model: "gpt-6-astra@openai-oauth",
  durationLabel: "5m 46s",
  selectedBot: "caid",
  usage: {
    input_tokens: 502,
    cache_read_tokens: 79_488,
    cache_creation_tokens: 0,
    output_tokens: 5_068,
    context_window: 1_000_000,
    total_cost_usd: 1.67,
  },
};

function render(overrides: Partial<React.ComponentProps<typeof TurnStats>> = {}) {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "openai-oauth").queryKey, {
    provider: "openai_chatgpt", display_name: "ChatGPT · codex · Prolite",
    kind: "subscription_windows", available: true, status: "ok",
    limits: [{ id: "session_5h", label: "5-hour limit", used_pct: 14, active: true }],
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <TurnStats {...props} {...overrides} />
    </QueryClientProvider>,
  );
}

/** What a reader sees, without the spans that shorten it on narrow rows. */
const text = (html: string) => html.replace(/<[^>]*>/g, "");

test("summary and both tap targets stay on one row at every container width", () => {
  const html = render();
  assert.doesNotMatch(html, /flex-wrap/);
  assert.match(html, /text-left/);
  assert.match(html, /data-turn-metrics/);
  assert.match(html, /flex w-full min-w-0 flex-nowrap items-center/);
  assert.match(STATS_METRICS_ROW, /w-auto shrink-0 justify-start/);
  assert.match(STATS_PROVIDER_ROW, /ml-auto w-auto shrink justify-end/);
  assert.match(STATS_GROUP_BUTTON, /max-w-full flex-nowrap items-center/);
  assert.doesNotMatch(STATS_METRICS_ROW + STATS_PROVIDER_ROW, /w-full|justify-center|flex-wrap/);
  assert.match(html, /min-h-7 min-w-0 max-w-full/);
  assert.match(html, /ChatGPT/);
  assert.match(text(html), /14%/);
  assert.doesNotMatch(html, /Quota /);
  assert.match(html, /Current account quota · 5-hour limit: 14% used/);
  assert.ok(html.indexOf("Context:") < html.indexOf("data-provider-quota"));
  assert.match(html, /Context: 80\.0k tokens, 8 percent/);
  assert.match(html, /Duration: 5m 46s/);
  // Two tap targets: metrics → this turn's usage, provider group → plan quota.
  assert.equal((html.match(/<button\b/g) ?? []).length, 2);
  assert.match(html, /<button[^>]*data-turn-metrics[^>]*aria-haspopup="dialog"/);
  assert.match(html, /<button[^>]*data-provider-quota[^>]*aria-haspopup="dialog"/);
  assert.doesNotMatch(html, /<d[lt]\b/);
  assert.doesNotMatch(html, /Subscription|Fresh input/);
  assert.match(html, /aria-expanded="false"/);
});

test("TASK-3062: stats frame is a plain line; each group is a 28px target", () => {
  const html = render();
  const frame = html.match(/<div[^>]*data-turn-stats[^>]*class="([^"]*)"/)?.[1];
  assert.ok(frame);
  assert.doesNotMatch(frame, /\bborder\b|font-mono|min-h-/);
  const buttons = html.match(/<button\b[^>]*>/g) ?? [];
  assert.equal(buttons.length, 2);
  for (const button of buttons) assert.match(button, /\bmin-h-7\b/);
});

test("touch footer keeps copy and delete visible above the stats strip", () => {
  const client = new QueryClient();
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AssistantFooter message={{ id: "assistant-1", role: "assistant", content: "Hello", model: props.model,
        timestamp: "2026-10-18T00:00:00Z", tokenUsage: props.usage }}
        streamState={{ isStreaming: false, startedAt: null }} selectedBot="caid" onDelete={() => {}} />
    </QueryClientProvider>,
  );
  assert.match(html, /title="Copy message"/);
  assert.match(html, /title="Delete message"/);
  assert.match(html, /data-turn-stats/);
  assert.doesNotMatch(html, /\[@media\(pointer:coarse\)\]:\[&gt;button\]:min-h-11/);
  assert.ok(html.indexOf("title=\"Copy message\"") < html.indexOf("data-turn-stats"));
});

test("reset receipt book icon matches copy and delete controls without enlarging the row", () => {
  const client = new QueryClient();
  const selectedUser = useAppStore.getState().selectedUser || null;
  client.setQueryData(["message-session-continuity", "caid", selectedUser, "reset-1"], {
    session: { id: "session-1" },
    continuity: { status: "restored", source_message_ids: ["source-1"] },
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <AssistantFooter message={{ id: "reset-1", role: "assistant", content: "Session reset. Seeded 1 message.",
        timestamp: "2026-10-18T00:00:00Z", tokenUsage: props.usage, model: props.model }}
        streamState={{ isStreaming: false, startedAt: null }} selectedBot="caid" onDelete={() => {}} />
    </QueryClientProvider>,
  );
  assert.match(html, /title="Copy message"/);
  assert.match(html, /title="Delete message"/);
  const book = html.match(/<button[^>]*aria-label="View restored messages and session details"[^>]*>/)?.[0];
  assert.ok(book);
  assert.match(book, /class="p-0\.5 rounded/);
  assert.doesNotMatch(book, /min-h-|min-w-|\[@media\(pointer:coarse\)\]/);
  assert.match(html, /class="lucide lucide-book-open w-3 h-3"/);
  assert.ok(html.indexOf(book) < html.indexOf("data-turn-stats"));
});

test("phone-width banner keeps the provider logo and accessible name, but hides redundant text", () => {
  const html = render();
  const phoneGated = (inner: string) =>
    new RegExp(`<span class="${STATS_WIDE_INLINE.replace(/[[\]/]/g, "\\$&")}[^"]*"[^>]*>${inner}`);
  assert.doesNotMatch(html, /\$1\.67|aria-label="Cost:/);
  assert.match(html, phoneGated("ChatGPT</span>"));
  // The model label is on by default (TASK-2896), so it is part of the name.
  assert.match(html, /<button[^>]*data-provider-quota[^>]*aria-label="ChatGPT · gpt-6-astra · Show current account usage"/);
  assert.match(html, /h-3\.5 w-3\.5 shrink-0/);
  // TASK-3062: the receipt no longer counts tools, and no cyan.
  assert.doesNotMatch(html, /tool calls|text-cyan/);
  // TASK-3127: one line, never wrapped. The "context" word and the duration
  // drop at narrow widths; the figure and the quota stay.
  assert.match(html, /<span class="shrink-0 whitespace-nowrap hidden @min-\[[\d.]+rem\]\/stats:inline text-white\/65"[^>]*><span class="hidden @min-\[30rem\]\/stats:inline">context <\/span>80\.0k<span class="hidden @min-\[25\.5rem\]\/stats:inline">, 8%<\/span>/);
  assert.match(html, /<span class="hidden shrink-0 whitespace-nowrap @min-\[28\.5rem\]\/stats:inline"[^>]*aria-label="Duration: 5m 46s"/);
  assert.match(text(html), /14%/);
  // TASK-3062: the cache share lives in the usage panel, not the receipt.
  assert.doesNotMatch(html, /% cached/);
});

test("a completed duration can render without usage, but cannot open empty details", () => {
  const html = render({ usage: null });
  assert.match(html, /<button[^>]*data-turn-metrics[^>]*disabled=""/);
  assert.match(html, /5m 46s/);
  assert.doesNotMatch(html, /<button[^>]*data-turn-metrics[^>]*aria-haspopup/);
  // Plan quota is current account state, so it stays openable without turn usage.
  assert.match(html, /<button[^>]*data-provider-quota[^>]*aria-haspopup="dialog"/);
});

test("model sits in the right-hand group: provider, then model, then quota", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "openai-oauth").queryKey, {
    provider: "openai_chatgpt", display_name: "ChatGPT · codex · Prolite",
    kind: "subscription_windows", available: true, status: "ok",
    limits: [{ id: "weekly_all", label: "Weekly · all models", used_pct: 18, active: true, window: "7d", resets_at: null, severity: null }],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model={props.model} modelLabel="gpt-6-astra" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  const at = (s: string) => html.indexOf(s);
  assert.ok(at(">ChatGPT<") > 0);
  assert.ok(at(">ChatGPT<") < at(">gpt-6-astra<"));
  assert.ok(at(">gpt-6-astra<") < at("18%</span>"));
});

test("Anthropic API turn shows spend, never Claude subscription windows", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, {
    provider: "anthropic_api", display_name: "Anthropic API", kind: "spend", available: true,
    status: "ok", fetched_at: 1_760_000_000, cached: true, limits: [],
    balance_supported: true, manual_balance_supported: true,
    balance: { amount_usd: 157, remaining_usd: 154.75, used_usd: 2.25,
      as_of: 1_760_000_000, source: "bawt_recorded_estimate" },
    spend: { today_usd: 0.75, seven_day_usd: 2.25, month_usd: 12.5,
      source: "bawt_recorded_estimate" },
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="claude-opus@anthropic-api" modelLabel="claude-opus" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  assert.match(html, /API <\/span>/);
  assert.match(html, /\$154\.75/);
  assert.match(html, /left/);
  assert.match(html, /Estimated prepaid balance/);
  assert.doesNotMatch(html, /Quota |5h |7d /);
});

test("frozen API route wins over an OAuth model ref in both usage panels", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, {
    provider: "anthropic_api", display_name: "Anthropic API", kind: "spend", available: true,
    status: "ok", fetched_at: 1_760_000_000, cached: true, limits: [],
    balance_supported: true, manual_balance_supported: true,
    balance: { amount_usd: 157, remaining_usd: 153, used_usd: 4, as_of: 1_760_000_000, source: "bawt_recorded_estimate" },
    spend: { today_usd: 0.75, seven_day_usd: 2.25, month_usd: 12.5, source: "anthropic_reported" },
  });
  const frozen = { key: "anthropic-api", vendor: "anthropic", protocol: "anthropic-messages", auth_mechanism: "api_key" };
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="claude-opus@anthropic-oauth" modelLabel="claude-opus" selectedBot="caid"
        provider={{ vendor: "anthropic", name: "Anthropic", route: "API key", key: frozen.key, billingMode: "metered" }} />
      <UsagePopover usage={{ ...props.usage, access_path: frozen }} selectedBot="caid"
        model="claude-opus@anthropic-oauth" className="" />
    </QueryClientProvider>,
  );
  assert.match(html, /Anthropic-reported organization spend/);
  assert.match(html, /This month spent/);
  assert.match(html, /API <\/span>/);
  assert.match(html, /\$153\.00/);
  assert.doesNotMatch(html, /5-hour limit|Current account quota|Weekly · all models/);
});

test("old aggregate response cached for an unknown route never crashes or shows OAuth quota", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "unknown").queryKey, {
    providers: [{ provider: "claude", display_name: "Claude", available: true,
      limits: [{ id: "session_5h", used_pct: 87, window: "5h" }] }],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="legacy-claude" modelLabel="legacy-claude" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  assert.match(html, /legacy-claude/);
  assert.doesNotMatch(html, /Quota |5h |87%|Claude ·/);
});

test("no anchor leaves the balance out of the line; its button still opens the panel that sets one", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, {
    provider: "anthropic_api", display_name: "Anthropic API", kind: "spend", available: true,
    status: "ok", fetched_at: 1_760_000_000, cached: false, limits: [], balance_supported: true, manual_balance_supported: true,
    spend: { today_usd: 1, seven_day_usd: 10, month_usd: 2970, source: "bawt_recorded_estimate" },
  });
  const html = renderToStaticMarkup(<QueryClientProvider client={client}>
    <ProviderQuota model="claude-opus@anthropic-api" modelLabel="claude-opus" selectedBot="caid" provider={null} />
  </QueryClientProvider>);
  assert.match(html, /aria-label="[^"]*Set API balance"/);
  assert.doesNotMatch(html, /set balance|unavailable|·<\/span><\/button>/);
  assert.doesNotMatch(html, /2970|API month|Quota /);
});

test("old backend spend report cannot show a misleading monthly balance", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, {
    provider: "anthropic_api", display_name: "Anthropic API", kind: "spend", available: true,
    status: "ok", fetched_at: 1_760_000_000, cached: false, limits: [],
    spend: { today_usd: 1, seven_day_usd: 10, month_usd: 2970, source: "bawt_recorded_estimate" },
  });
  const html = renderToStaticMarkup(<QueryClientProvider client={client}>
    <ProviderQuota model="claude-opus@anthropic-api" modelLabel="claude-opus" selectedBot="caid" provider={null} />
  </QueryClientProvider>);
  assert.match(html, /API balance needs update/);
  assert.doesNotMatch(html, /2970|API month|Quota /);
});

test("missing Admin report never invents a balance or subscription quota", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, {
    provider: "anthropic_api", display_name: "Anthropic API", kind: "spend", available: false,
    status: "unauthorized", fetched_at: null, cached: false, spend: null, balance_supported: true, manual_balance_supported: true, balance: null, limits: [],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="claude-opus@anthropic-api" modelLabel="claude-opus" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  assert.match(html, /Set API balance/);
  assert.doesNotMatch(html, /Quota |\$/);
});

test("unknown legacy model does not borrow the current bot subscription", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "unknown").queryKey, {
    provider: "unavailable", display_name: "Usage unavailable", kind: "subscription_windows", status: "not_implemented", available: false, limits: [],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="claude-opus" modelLabel="claude-opus" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  assert.doesNotMatch(html, /5h |7d |Quota /);
  assert.match(html, /Usage unavailable/);
});

test("a model with no account to report on gets one plain line; only one on the user's own hardware is called free", () => {
  const details = (model: string, path: string, vendor: string) => {
    const client = new QueryClient();
    // Older servers still send the internal route name as an error.
    client.setQueryData(usageQueryOptions("caid", null, path).queryKey, {
      provider: "unavailable", display_name: "Usage unavailable", kind: "subscription_windows", status: "not_implemented", available: false, limits: [],
      error: `No usage report for access path '${path}'.`,
    });
    return renderToStaticMarkup(<QueryClientProvider client={client}>
      <ProviderUsageDetails selectedBot="caid" model={`${model}@${path}`} frozen={{ key: path, vendor, protocol: "chat-completions" }} withIcon />
    </QueryClientProvider>);
  };
  for (const path of ["ollama", "ollama-anthropic", "llama-server", "local-vllm", "local-llamacpp"]) {
    const html = details("sample", path, "local");
    assert.match(html, /Runs free on your own hardware\./);
    assert.doesNotMatch(html, /access path|amber|<button/, path);
  }
  for (const html of [details("sample", "openai-compatible", "custom"), details("sample:120b-cloud", "ollama-anthropic", "local")]) {
    assert.match(html, /No account usage to show for this model\./);
    assert.doesNotMatch(html, /access path|amber|<button|free/);
  }
});

test("cached old Claude OAuth report still shows 5h and 7d, while API stays fail-closed", () => {
  const client = new QueryClient();
  const oldReport = {
    provider: "claude", display_name: "Claude", available: true, status: "ok",
    limits: [
      { id: "session_5h", label: "5-hour limit", used_pct: 2, active: false, window: "5h", resets_at: null, severity: null },
      { id: "weekly_all", label: "Weekly · all models", used_pct: 88, active: true, window: "7d", resets_at: null, severity: "warning" },
    ],
  };
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-oauth").queryKey, oldReport);
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, oldReport);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="claude-opus@anthropic-oauth" modelLabel="claude-opus" selectedBot="caid" provider={null} />
      <ProviderQuota model="claude-opus@anthropic-api" modelLabel="claude-opus" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  assert.match(html, /5 h 2%/);
  assert.match(text(html), /week 88%/);
  assert.match(html, /API balance needs the llm-bawt update/);
  assert.match(html, /API balance needs update/);
  assert.equal((html.match(/5 h 2%/g) ?? []).length, 1);
});

test("cached prepaid credit never renders an invented zero-percent subscription", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "moonshot-anthropic").queryKey, {
    provider: "moonshot", display_name: "Moonshot · Kimi", kind: "subscription_windows",
    available: true, status: "ok", limits: [{ id: "credit_balance", label: "Available credit",
      used_pct: null, used: null, limit: 49.53, unit: "USD", window: null,
      resets_at: null, severity: "normal", active: true }],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderUsageDetails selectedBot="caid" model="kimi@moonshot-anthropic" withIcon />
    </QueryClientProvider>,
  );
  assert.doesNotMatch(html, /Available credit|0%|49\.53/);
  assert.match(html, /API balance needs the llm-bawt update/);
});

test("long Claude model keeps both quota windows and uses a shorter mobile label", () => {
  const client = new QueryClient();
  client.setQueryData(usageQueryOptions("caid", null, "anthropic-oauth").queryKey, {
    provider: "claude", display_name: "Claude", kind: "subscription_windows", available: true, status: "ok",
    limits: [
      { id: "session_5h", label: "5-hour limit", used_pct: 4, active: true, window: "5h" },
      { id: "weekly_all", label: "Weekly", used_pct: 7, active: true, window: "7d" },
    ],
  });
  const html = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ProviderQuota model="claude-opus-5-5@anthropic-oauth" modelLabel="claude-opus-5-5" selectedBot="caid" provider={null} />
    </QueryClientProvider>,
  );
  assert.doesNotMatch(html, /flex-wrap/);
  assert.match(html, /w-auto shrink justify-end/);
  // Model label absorbs width pressure first; the route is never capped to a fraction of the button.
  assert.match(html, /min-w-8 shrink-\[999\] truncate hidden @min-/);
  assert.doesNotMatch(html, /max-w-\[50%\]/);
  assert.match(html, /title="claude-opus-5-5"/);
  // TASK-3062: one short model label at every width, then a dot before the quota.
  assert.match(html, /title="claude-opus-5-5">opus-5-5<\/span><span aria-hidden="true"[^>]*data-stats-separator/);
  assert.match(html, /shrink-0 whitespace-nowrap [^"]*text-white\/65/);
  assert.match(html, />5 h 4%<\/span>/);
  assert.match(text(html), /week 7%/);
});

test("stats row shortens Subscription to Sub and reveals the provider name once the row has room", () => {
  const client = new QueryClient();
  for (const [route, short] of [["Subscription", "Sub"], ["Codex subscription", "Codex sub"], ["ChatGPT app", "ChatGPT app"], ["API key", "API key"]]) {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ProviderQuota model="m@r" modelLabel="m" selectedBot="caid"
          provider={{ vendor: "anthropic", name: "Anthropic", route, key: "r", billingMode: "subscription" }} />
      </QueryClientProvider>,
    );
    assert.match(html, new RegExp(`<span class="hidden @min-\\[30rem\\]/stats:inline">Anthropic </span>${short}</span>`));
    // One dim dot separates the route from the model (the user: "Anthropic Sub · opus-5-5").
    assert.match(html, new RegExp(`${short}</span></span><span aria-hidden="true" class="shrink-0 text-white/35[^"]*" data-stats-separator="[^"]*">·</span><span class="min-w-8`));
    // Full route stays available to hover and assistive tech.
    assert.match(html, new RegExp(`title="Anthropic · ${route}"`));
    assert.match(html, new RegExp(`aria-label="Anthropic · ${route} · m`));
  }
});

test("TASK-1501: an older turn renders its stored quota, never the live value", () => {
  const fetchedAt = Date.UTC(2026, 10, 8, 10, 42) / 1000;
  const html = render({
    liveQuota: false,
    quotaSnapshot: {
      provider: "openai_chatgpt", display_name: "ChatGPT · codex · Prolite", kind: "subscription_windows",
      fetched_at: fetchedAt,
      limits: [{ id: "session_5h", label: "5-hour limit", used_pct: 63, window: "5h", active: true } as never],
    },
  });
  assert.match(html, /data-quota-stored/);
  assert.match(html, /5 h 63%/);
  assert.doesNotMatch(html, /14%/); // the live reading in the query cache
  assert.doesNotMatch(html, /Current account quota/);
  assert.match(html, /Account quota at [^"]*5-hour limit: 63% used/);
  assert.match(html, /cached reading from [^"]*can predate the turn/);
  assert.equal((html.match(/<button\b[^>]*data-provider-quota/g) ?? []).length, 0);
});

test("TASK-1501: an older turn without a stored snapshot shows no quota", () => {
  const html = render({ liveQuota: false, quotaSnapshot: null });
  // Only the (default-on) model label remains; no quota and nothing to open.
  assert.doesNotMatch(html, /14%|Quota|Account quota|<button[^>]*data-provider-quota/);
});

test("TASK-1501: the newest turn keeps live quota even with a stored snapshot", () => {
  const html = render({
    liveQuota: true,
    quotaSnapshot: { provider: "openai_chatgpt", fetched_at: 1, limits: [] },
  });
  assert.match(html, /Current account quota · 5-hour limit: 14% used/);
  assert.doesNotMatch(html, /data-quota-stored/);
});

test("TASK-2671: a running reply's bar copies and reads the text so far, without fork or delete", () => {
  const spoken: [string, string][] = [];
  const speak: ManualSpeak = { speak: (id: string, text: string) => { spoken.push([id, text]); }, stop: () => {},
    speakingId: null, loadingId: null, errorId: null, available: true };
  // TASK-3013: stats may show while live, so the bar can't grow at turn end;
  // the bar is reserved even before anything is measured.
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ManualSpeakContext.Provider value={speak}>
        <AssistantFooter message={{ role: "assistant", content: "Partial", replyToMessageId: "prompt-1" }}
          streamState={{ isStreaming: true, startedAt: null }} selectedBot="caid" onDelete={() => {}} />
      </ManualSpeakContext.Provider>
    </QueryClientProvider>,
  );
  assert.match(html, /title="Copy message"/);
  assert.match(html, /aria-label="Read message aloud"/);
  assert.doesNotMatch(html, /title="Delete message"/);
  assert.match(html, /data-turn-stats/);
});

test("TASK-2671: a read started live stays lit and stoppable on the saved reply", () => {
  const playing: ManualSpeak = { speak: () => {}, stop: () => {}, speakingId: "live-reply:prompt-1", loadingId: null, errorId: null, available: true };
  const footer = (ctx: ManualSpeak, id = "assistant-1") => renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ManualSpeakContext.Provider value={ctx}>
        <AssistantFooter message={{ id, role: "assistant", content: "Done", replyToMessageId: "prompt-1",
          timestamp: "2026-10-18T00:00:00Z", tokenUsage: props.usage, model: props.model }}
          streamState={{ isStreaming: false, startedAt: null }} selectedBot="caid" />
      </ManualSpeakContext.Provider>
    </QueryClientProvider>,
  );
  assert.match(footer(playing), /aria-label="Stop reading message"/);
  // Once that read ends, the saved reply reads under its own id.
  assert.match(footer({ ...playing, speakingId: null }), /aria-label="Read message aloud"/);
  assert.match(footer({ ...playing, speakingId: "assistant-1" }), /aria-label="Stop reading message"/);
});

test("TASK-3082: a running reply's stats line is never blank, and has no timer", () => {
  const footer = (prompt: string) => {
    const client = new QueryClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <AssistantFooter message={{ role: "assistant", content: "", replyToMessageId: prompt, model: "gpt-6-astra", timestamp: "2026-10-18T00:00:00Z" }}
          streamState={{ isStreaming: true, startedAt: Date.now() - 60_000 }} selectedBot="caid" />
      </QueryClientProvider>,
    );
    return html.slice(html.indexOf("data-turn-stats"));
  };
  // Before the turn reports anything: when it was asked, and the bot's model.
  const first = footer("prompt-3082-a");
  assert.match(first, /title="Started [^"]+"><span[^>]*><span[^>]*>\d+\/\d+ <\/span>/);
  assert.match(first, />gpt-6-astra</);
  assert.doesNotMatch(first, /Duration:|Context:/);
  // Then its own model and context, but no cost until it is final.
  publishLiveTurnUsage({ botId: "caid", turnId: "turn-3082", userMessageId: "prompt-3082-b",
    model: "gpt-6-nova@openai-oauth", usage: props.usage, updatedAt: 1 });
  const measured = footer("prompt-3082-b");
  assert.match(measured, />gpt-6-nova</);
  assert.match(measured, /Context: 80\.0k tokens/);
  assert.doesNotMatch(measured, /Duration:|Cost:/);
});

test("TASK-3944: both date formats are one item, so no separator leads the stats line", () => {
  const timestamp = { short: "10:15 PM", full: "Saturday, December 19, 10:15 PM", withDay: "Sat, Dec 19, 10:15 PM", day: "12/19", time: "10:15 PM" };
  for (const live of [false, true]) {
    const html = render({ timestamp, live });
    // The dots go before every direct child but the first: the date must be exactly one, and first.
    assert.match(html, /data-turn-metrics[^>]*><span data-stats-date[^>]*><span class="[^"]*"><span class="[^"]*">12\/19 <\/span>10:15 PM<\/span><span class="[^"]*">Sat, Dec 19, 10:15 PM<\/span><\/span><span[^>]*title="Prompt to reply"/);
  }
});

test("TASK-3614: a narrow line leaves the date out today, and drops the model before the date before the tokens", () => {
  const today = { short: "10:15 PM", full: "10:15 PM", withDay: "Sat, Dec 19, 10:15 PM", day: null, time: "10:15 PM" };
  assert.match(render({ timestamp: today }), /data-stats-date[^>]*><span class="[^"]*">10:15 PM<\/span>/);
  const html = render({ timestamp: { ...today, day: "12/19" } });
  const from = (before: string) => Number(html.slice(0, html.indexOf(before)).match(/.*hidden @min-\[([\d.]+)rem\]\/stats:inline/s)![1]);
  const [tokens, date, model] = [from('" aria-label="Context'), from('">12/19 '), from('" title="gpt-6-astra"')];
  assert.ok(tokens < date && date < model, `${tokens} < ${date} < ${model}`);
});

test("TASK-3614: a fact shows only where it fits whole, and by the wide layout at the latest", () => {
  // A 360 px phone with every reply button leaves the line about 127 px.
  assert.match(statsShowFrom(127), /@min-\[8rem\]/);
  assert.match(statsShowFrom(160), /@min-\[10rem\]/);
  assert.match(statsShowFrom(161), /@min-\[10\.25rem\]/);
  assert.match(statsShowFrom(9_999), /@min-\[25\.5rem\]/);
});

test("TASK-3614: a reply with only its time can still be tapped", () => {
  const timestamp = { short: "10:15 PM", full: "10:15 PM", withDay: "Sat, Dec 19, 10:15 PM", day: null, time: "10:15 PM" };
  assert.match(render({ usage: null, timestamp }), /<button[^>]*data-turn-metrics[^>]*aria-haspopup="dialog"/);
});

test("TASK-4232: a phone-width balance is whole dollars from $100, and hides whole instead of being cut", () => {
  const timestamp = { short: "10:15 PM", full: "10:15 PM", withDay: "Sat, Dec 19, 10:15 PM", day: null, time: "10:15 PM" };
  const line = (remaining_usd: number, liveQuota = true) => {
    const client = new QueryClient();
    const balance = { amount_usd: 2_000, remaining_usd, used_usd: 1, as_of: 1_760_000_000, source: "bawt_recorded_estimate" };
    const report = { provider: "anthropic_api", display_name: "Anthropic API", kind: "balance", available: true, status: "ok",
      fetched_at: 1_760_000_000, cached: true, limits: [], balance_supported: true, manual_balance_supported: true, balance };
    client.setQueryData(usageQueryOptions("caid", null, "anthropic-api").queryKey, report);
    return renderToStaticMarkup(<QueryClientProvider client={client}>
      <TurnStats {...props} model="claude-opus@anthropic-api" timestamp={timestamp} liveQuota={liveQuota}
        quotaSnapshot={liveQuota ? null : report as unknown as React.ComponentProps<typeof TurnStats>["quotaSnapshot"]} />
    </QueryClientProvider>);
  };
  for (const live of [true, false]) {
    const html = line(1_234.56, live);
    assert.match(html, /@min-\[25\.5rem\]\/stats:hidden">\$1,235<\/span>/);
    assert.match(html, /hidden @min-\[25\.5rem\]\/stats:inline">\$1,234\.56<\/span>/);
    // The amount and the dot before it appear at the same width.
    const steps = [...html.slice(html.indexOf("data-provider-quota")).matchAll(/text-white\/(?:35|65) hidden @min-\[([\d.]+)rem\]/g)].map((m) => m[1]);
    assert.equal(steps.at(-1), steps.at(-2));
    assert.ok(Number(steps.at(-1)) < 25.5);
    assert.equal(text(line(12.5, live)).match(/\$12\.50/g)?.length, 1);
  }
});
