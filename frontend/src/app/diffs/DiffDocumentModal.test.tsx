import assert from "node:assert/strict";
import { mock, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import type { ContinuousDiffViewerProps } from "./ContinuousDiffViewer";
import type { DiffDocumentEntry } from "./document";

const win = new Window();
Object.assign(globalThis, { window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true });
mock.module("./DiffOverlay", { defaultExport: ({ children }: React.PropsWithChildren) => children });
mock.module("@/lib/ui/Select", { namedExports: {
  Select: ({ onChange }: { onChange: (key: string) => void }) => <button onClick={() => onChange("second")}>second</button>,
} });
mock.module("./ContinuousDiffViewer", { defaultExport: ({ entries, repoPicker, jumpRequest }: ContinuousDiffViewerProps) => (
  <div data-jump={jumpRequest?.id}>{repoPicker}<output>{entries.map(e => e.id).join(",")}</output></div>
) });

test("one repo needs no picker; selecting a repo narrows the document and jumps to its first file", async () => {
  const { default: Modal } = await import("./DiffDocumentModal");
  const { createRoot } = await import("react-dom/client");
  const host = document.createElement("div");
  const root = createRoot(host);
  const entries = ["first", "second", "second"].map((groupKey, i) => ({
    groupKey, groupLabel: groupKey, id: String(i), path: i === 2 ? "other.ts" : "index.ts",
  } as DiffDocumentEntry));
  const render = (count: number) => act(async () => root.render(
    <Modal repoFilter entries={entries.slice(0, count)} title="Changes" onClose={() => {}} />,
  ));
  try {
    await render(1);
    assert.ok(host.querySelector("button") === null);
    await render(3);
    assert.equal(host.querySelector("output")?.textContent, "0,1,2");
    await act(async () => host.querySelector("button")!.click());
    assert.equal(host.querySelector("output")?.textContent, "1,2");
    assert.equal(host.firstElementChild?.getAttribute("data-jump"), "1");
  } finally { await act(async () => root.unmount()); }
});
