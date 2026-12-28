import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";
import { captureToolCardAnchor, contentAnchorTop } from "./viewport/contentAnchor";
import { ClaudeToolBodyFullscreen } from "./ClaudeToolCallCard";
import ToolDiffViewer from "./ToolDiffViewer";
import ToolResultDisclosure from "./ToolResultDisclosure";
import { BashBody } from "./toolBodies/BashBody";
import { ResultFold, ToolFullViewContext } from "./toolFullView";
import { AgentSubagentBody } from "./toolBodies/AgentSubagentBody";
import { ToolBodyFooter } from "./toolResults/ToolResultParts";
import { call, markup } from "./toolResults/testRender";
import { toolResultFullKey } from "./toolResults/useCompleteToolResult";
import { useAppStore } from "@/lib/useAppStore";

const CAPPED = /max-h-\[(?!none)|max-h-(?!none)\d|line-clamp-|overflow-y-auto/;
const text = Array.from({ length: 80 }, (_, i) => `line ${i + 1}`).join("\n");
const both = (node: React.ReactNode) => ({
  own: markup(<ToolFullViewContext.Provider value={false}>{node}</ToolFullViewContext.Provider>),
  opened: markup(<ToolFullViewContext.Provider value>{node}</ToolFullViewContext.Provider>),
});

test("a card the reader opened has no inner height limit", () => {
  const bodies = {
    command: <BashBody call={{ ...call("Bash", text, { command: text }), name: "Bash" }} expanded />,
    edit: <ToolDiffViewer oldValue="a" newValue={text} />,
  };
  for (const [name, node] of Object.entries(bodies)) {
    const { own, opened } = both(node);
    assert.match(own, CAPPED, `${name} keeps its limit when it opened by itself`);
    assert.doesNotMatch(opened, CAPPED, name);
    assert.match(opened, /line 80/, name);
  }
});

test("a list result shows every row, with no Show more", () => {
  const rows = { items: Array.from({ length: 40 }, (_, i) => ({ id: i, label: `row ${i}` })) };
  const { own, opened } = both(<ClaudeToolBodyFullscreen call={call("unrendered_tool", JSON.stringify(rows))} />);
  assert.match(own, /Show \d+ more/);
  assert.doesNotMatch(opened, /Show \d+ more/);
  assert.match(opened, /row 39/);
});

test("folds inside a result start open only in a full view", () => {
  const { own, opened } = both(<ResultFold><summary>More</summary>rest</ResultFold>);
  assert.doesNotMatch(own, /<details[^>]* open/);
  assert.match(opened, /<details[^>]* open/);
});

test("a request its summary line cuts is written out in a full view, unless the body already shows it", () => {
  const prompt = Array.from({ length: 20 }, (_, i) => `step ${i + 1}`).join("\n");
  const { own, opened } = both(<ToolBodyFooter args={{ prompt, description: "Check" }} />);
  assert.doesNotMatch(own, /step 20/);
  assert.match(opened, /step 19\nstep 20/);
  assert.doesNotMatch(both(<ToolBodyFooter args={{ prompt }} requestShown />).opened, /step 20/);
  assert.doesNotMatch(both(<ToolBodyFooter args={{ limit: 5 }} />).opened, /data-tool-request-full/);
});

test("an opened agent card shows its response once, whole", () => {
  const agent = { ...call("Agent", `${text}\nTHE END`, { prompt: "go" }), name: "Agent" };
  const opened = markup(<ToolFullViewContext.Provider value><AgentSubagentBody call={agent} expanded /></ToolFullViewContext.Provider>);
  assert.equal(opened.match(/THE END/g)?.length, 1);
});

test("the inspector link goes once the opened card shows the complete result", () => {
  const meta = { recordId: 9, previewChars: 5, totalChars: text.length, complete: false, available: true };
  const key = toolResultFullKey(9, "bot-x", useAppStore.getInitialState().selectedUser);
  const node = <ToolFullViewContext.Provider value><ToolResultDisclosure meta={meta} title="Result" /></ToolFullViewContext.Provider>;
  assert.match(markup(node), /View full output/, "still offered while only the preview is in hand");
  assert.equal(markup(node, [[key, text]]), "");
});

test("a toggled card is held by its header's place on screen, measured from the card's top", () => {
  const window = new Window();
  const { document } = window;
  Object.defineProperty(globalThis, "getComputedStyle", { configurable: true, value: window.getComputedStyle.bind(window) });
  document.body.innerHTML = '<div id="c"><div class="tool-card" style="padding: 1px" data-scroll-anchor="tool:a"><div class="tool-card-head">h</div></div></div>';
  const container = document.getElementById("c") as unknown as HTMLElement;
  const card = container.firstElementChild as HTMLElement;
  const at = (element: Element, top: number) => {
    element.getBoundingClientRect = () => ({ top }) as DOMRect;
    element.getClientRects = () => [{}] as unknown as DOMRectList;
  };
  at(container, 100); at(card, -900); at(card.firstElementChild!, 156);
  const anchor = captureToolCardAnchor(container, card)!;
  assert.equal(anchor.offset, 55, "where the stuck header was clicked");
  assert.equal(contentAnchorTop(container, anchor), -900, "the closed card's own top moves back to it");
});
