import assert from "node:assert/strict";
import test, { mock } from "node:test";
import React from "react";
import { QueryClient } from "@tanstack/react-query";
import { staticMarkup, streamMarkup } from "./testRender";

test("static render clears its query cache after rendering", () => {
  const clear = mock.method(QueryClient.prototype, "clear");
  try {
    assert.match(staticMarkup(<span>ready</span>), /ready/);
    assert.equal(clear.mock.callCount(), 1);
  } finally {
    clear.mock.restore();
  }
});

test("streamed render clears its query cache when all content is ready", async () => {
  const clear = mock.method(QueryClient.prototype, "clear");
  try {
    const stream = await streamMarkup(<span>ready</span>);
    await stream.allReady;
    assert.equal(clear.mock.callCount(), 1);
    assert.match(await new Response(stream).text(), /ready/);
  } finally {
    clear.mock.restore();
  }
});

test("streamed render clears its query cache if React rendering fails", async () => {
  const clear = mock.method(QueryClient.prototype, "clear");
  const Fail = () => { throw new Error("render failed"); };
  try {
    await assert.rejects(streamMarkup(<Fail />), /render failed/);
    assert.equal(clear.mock.callCount(), 1);
  } finally {
    clear.mock.restore();
  }
});
