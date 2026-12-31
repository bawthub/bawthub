import { mountTest } from "@/lib/testing/mountTest";
import { until } from "@/lib/testing/until";
import assert from "node:assert/strict";
import test, { before, mock } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import { MemoryRouter } from "react-router-dom";

mock.module("@/lib/useBots", { namedExports: { useBotBySlug: () => ({ bot: { name: "Scout" } }) } });
mock.module("@/lib/bots/useBotIcon", { namedExports: { useBotIcon: () => () => null } });
mock.module("../(app)/(dashboard)/tools/schedules/useSchedules", { namedExports: { useScheduleEvents: () => {} } });
const row = (id: string, next: string | null, lifecycle = "active") => ({
  id, name: id, lifecycle, next_run_at: next, timing: { kind: "interval", interval_seconds: 3600, timezone: "UTC" },
});
let rows: object[] = [];
const asked: string[] = [];
mock.module("../(app)/(dashboard)/tools/schedules/operations", { namedExports: {
  byNextRun: (a: { next_run_at: string | null }, b: { next_run_at: string | null }) => (a.next_run_at ?? "9").localeCompare(b.next_run_at ?? "9"),
  loadScheduleViewIndex: async (user: string, _signal: AbortSignal, filters: { bot_id: string }) => {
    asked.push(`${user} ${filters.bot_id}`);
    return { schedules: rows, truncated: false };
  },
} });
let Popup: typeof import("./WakeupsPopup").default;
before(async () => { ({ default: Popup } = await import("./WakeupsPopup")); });

const open = () => mountTest((
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })}>
    <MemoryRouter><Popup botId="scout" user="sample-user" onClose={() => {}} /></MemoryRouter>
  </QueryClientProvider>
));

test("lists only this bot's schedules, soonest first, each opening on the Schedules page", async () => {
  rows = [row("weekly", "2099-02-01T00:00:00Z"), row("held", null, "paused"), row("daily", "2099-01-01T00:00:00Z")];
  await open();
  await until(() => document.querySelectorAll("li").length === 3);
  assert.deepEqual(asked, ["sample-user scout"]);
  assert.deepEqual([...document.querySelectorAll("li a")].map((a) => a.getAttribute("href")),
    ["daily", "weekly", "held"].map((id) => `/ops/schedules?bot_id=scout&id=${id}`));
  assert.match(document.querySelectorAll("li")[2].textContent ?? "", /Paused/);
});

test("says so when nothing is scheduled", async () => {
  rows = [];
  await open();
  await until(() => /Nothing scheduled/.test(document.body.textContent ?? ""));
  assert.match(document.body.textContent ?? "", /Nothing scheduled/);
});

test("names the schedule's time zone only when its clock isn't the viewer's", async () => {
  const daily = (id: string, timezone: string) => ({ ...row(id, "2099-01-01T00:00:00Z"), timing: { kind: "cron", cron_expression: "0 9 * * *", timezone } });
  rows = [daily("here", Intl.DateTimeFormat().resolvedOptions().timeZone), daily("there", "Asia/Tokyo")];
  await open();
  await until(() => document.querySelectorAll("li").length === 2);
  const [here, there] = [...document.querySelectorAll("li")].map((li) => li.textContent ?? "");
  assert.doesNotMatch(here, / time/);
  assert.match(there, /9:00 AM, Japan .*time/);
});
