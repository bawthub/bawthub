import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import type { BotPresetRow } from "./api";
import { EMPTY_DRAFT } from "./FirstBotPanel";
import { FinishStep } from "./FinishStep";

type Props = ComponentProps<typeof FinishStep>;
const noop = () => {};

function render(rows: BotPresetRow[]) {
  const lineup = { lineupPending: false, presets: null, presetEndpoints: {}, presetError: null, presetResults: null,
    plannedRows: rows, presetName: (row: BotPresetRow) => row.name } as unknown as Props["lineup"];
  const connections = { eligibleEndpoints: [], teamModels: [], modelIssue: null } as unknown as Props["connections"];
  const install = { posture: undefined, voice: { mode: "pocket", degraded: false },
    runtime: { ready: true, backend: "claude-code", instance: null, detail: null }, runtimeReady: true } as unknown as Props["install"];
  return renderToStaticMarkup(<FinishStep botMode="presets" contactName="Rook" newInstall={false} adminReady
    connections={connections} lineup={lineup} install={install} draft={EMPTY_DRAFT}
    firstJob={{} as Props["firstJob"]} onFirstJob={noop} topicCheck={{ says: "", warns: false, refused: null }} finalizing={false} finalizeError={null} agentCreated={false}
    onEditBots={noop} onRecheck={noop} onOpenBot={noop} />);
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
