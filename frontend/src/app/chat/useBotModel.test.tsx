import assert from "node:assert/strict";
import { after, test } from "node:test";
import React, { act } from "react";
import { Window } from "happy-dom";
import { createRoot } from "react-dom/client";
import { useBotModel } from "./useBotModel";

const win = new Window({ url: "http://localhost/chat" });
Object.defineProperties(globalThis, {
  window: { configurable: true, value: win },
  document: { configurable: true, value: win.document },
  IS_REACT_ACT_ENVIRONMENT: { configurable: true, value: true },
});
after(() => win.happyDOM.abort());

test("clears the previous bot's model when botId becomes null", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ turns: [{ model: "opus" }] }))) as typeof fetch;
  try {
    let model: string | null = "unset";
    function Probe({ id }: { id: string | null }) { model = useBotModel(id); return null; }
    const root = createRoot(document.createElement("div") as unknown as Element);
    await act(async () => { root.render(<Probe id="snark" />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    assert.equal(model, "opus");
    await act(async () => { root.render(<Probe id={null} />); });
    assert.equal(model, null);
    act(() => root.unmount());
  } finally {
    globalThis.fetch = realFetch;
  }
});
