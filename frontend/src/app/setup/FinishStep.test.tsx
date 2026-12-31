import assert from "node:assert/strict";
import { test } from "node:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import type { BotPresetRow } from "./api";
import { EMPTY_DRAFT } from "./FirstBotPanel";
import { FinishStep } from "./FinishStep";

type Props = ComponentProps<typeof FinishStep>;
const noop = () => {};

function render(rows: BotPresetRow[], { jobs = null as string | null, teamModels = [] as unknown[], smallJobs = false, botSetup = undefined as boolean | undefined } = {}) {
  const client = new QueryClient();
  client.setQueryData(["runtime-settings", "global"], { settings: jobs ? [{ key: "maintenance_model", value: jobs }] : [] });
  client.setQueryData(["model-catalog", "endpoints", "scope", "jobs"], [{ id: 9, model_key: "small", access_path_key: "openrouter", display_name: "Small Model" }]);
  if (botSetup !== undefined) client.setQueryData(["away-access"], { botSetup });
  const lineup = { lineupPending: false, presets: null, presetEndpoints: {}, presetError: null, presetResults: null,
    plannedRows: rows, presetName: (row: BotPresetRow) => row.name } as unknown as Props["lineup"];
  const connections = { eligibleEndpoints: [], teamModels, modelIssue: null, connection: { billing: "claude-plan", small_jobs: smallJobs } } as unknown as Props["connections"];
  const install = { posture: undefined, voice: { mode: "pocket", degraded: false },
    runtime: { ready: true, backend: "claude-code", instance: null, detail: null }, runtimeReady: true } as unknown as Props["install"];
  const html = renderToStaticMarkup(<QueryClientProvider client={client}><FinishStep botMode="presets" contactName="Rook" newInstall={false} adminReady
    connections={connections} lineup={lineup} install={install} draft={EMPTY_DRAFT}
    firstJob={{} as Props["firstJob"]} onFirstJob={noop} topicCheck={{ says: "", warns: false, refused: null }} finalizing={false} finalizeError={null} agentCreated={false} awayNext={false} onAwayNext={noop}
    onEditBots={noop} onRecheck={noop} onOpenBot={noop} /></QueryClientProvider>);
  // Its cache timers would keep the test process open for minutes.
  client.clear();
  return html;
}

const row = (name: string, rest: Partial<BotPresetRow>): BotPresetRow =>
  ({ ref: `p/${name}`, slug: name.toLowerCase(), name, action: "create", ...rest });

test("bots that can't be created share one warning with one way to change them", () => {
  const html = render([row("Rook", {}),
    row("Ed", { action: "blocked", code: "no_chat_model", reason: "No model in your library can run this agent yet. Connect a provider (any provider)." }),
    row("Ada", { action: "failed", reason: "The model was refused." })]);
  assert.match(html, /Ed won’t be created\. Add a chat model\./);
  assert.match(html, /Ada won’t be created\. The model was refused\./);
  assert.doesNotMatch(html, /Connect a provider/);
  assert.equal(html.match(/data-notice="warning"/g)?.length, 1);
  assert.equal(html.match(/>Change bots</g)?.length, 1);
  assert.match(html, /Bots:<\/dt> <dd[^>]*>Rook<\/dd>/);
});

test("a bot that already exists is a plain line, not a warning", () => {
  const html = render([row("Rook", {}), row("Ed", { action: "skip", reason: "Already in your bots." })]);
  assert.match(html, /<li>Ed: Already in your bots\.<\/li>/);
  assert.doesNotMatch(html, /data-notice|Change bots/);
});

test("setup's last step offers the away from home card, unticked", () => {
  const html = render([row("Rook", {})], { botSetup: true });
  assert.match(html, /We recommend a home VPN\. After setup, check the one you have or ask Rook to help you set up Tailscale\./);
  // On Windows and Mac a bot can't, and the page it opens says so.
  for (const botSetup of [false, undefined]) {
    assert.match(render([row("Rook", {})], { botSetup }), /check the one you have or set up Tailscale\.<\/p>/);
  }
  assert.match(html, /type="checkbox"(?![^>]*checked)[^>]*\/>Open Settings › Phone app when I finish/);
});

test("the last step names the bots' model and the background jobs one", () => {
  const teamModels = [{ id: 1, label: "Big Model", vendor: "sample" }, { id: 2, label: "Other Model", vendor: "sample" }];
  const same = render([row("Rook", { endpoint_id: 1 }), row("Ed", { endpoint_id: 1 })], { jobs: "small@openrouter", teamModels });
  assert.match(same, /Model:<\/dt> <dd[^>]*>Big Model</);
  assert.match(same, /Background jobs:<\/dt> <dd[^>]*>Small Model</);
  const mixed = render([row("Rook", { endpoint_id: 1 }), row("Ed", { endpoint_id: 2 })], { teamModels });
  assert.doesNotMatch(mixed, /Model:<\/dt>/, "bots on different models have no one model to name");
  assert.match(mixed, /Background jobs:<\/dt> <dd[^>]*>Off</);
  assert.doesNotMatch(render([row("Rook", {})], { smallJobs: true }), /Background jobs:/, "the server has a model, so it isn't Off");
});
