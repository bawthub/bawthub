import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CloudTurnActions } from "./CloudTurnStatus";
import type { LiveUpstreamStatus } from "./liveUpstreamStatus";

const phase: LiveUpstreamStatus = {
  botId: "actions-test", userMessageId: "prompt", turnId: "turn", phase: "stalled",
  state: "stalled", text: "Model stalled", since: 100, updatedAt: 100_000,
};
const noop = () => {};

for (const layout of ["inline", "row"] as const) {
  test(`${layout} actions integrate with the parent surface and retain accessible targets`, () => {
    const html = renderToStaticMarkup(createElement(CloudTurnActions, {
      phase, layout, onResume: noop, onStop: noop,
    }));
    const buttons = [...html.matchAll(/<button\b[^>]*class="([^"]+)"[^>]*>/g)];
    assert.equal(buttons.length, 2);
    for (const [, classes] of buttons) {
      const tokens = classes.split(" ");
      for (const expected of ["touch-target", "min-h-8", "max-w-full", "bg-transparent", "py-0.5", "focus-visible:outline-2"]) {
        assert.ok(tokens.includes(expected), expected);
      }
      assert.ok(!tokens.some((token) => /^(ring-|border|min-h-11|bg-(white|amber))/.test(token)), "no separate framed button surface");
      assert.ok(tokens.some((token) => token.startsWith("hover:bg-")));
    }
    assert.match(html, /aria-label="Resume this turn"/);
    assert.match(html, /aria-label="Stop stalled turn"/);
    assert.match(html, /flex-wrap/);
    assert.match(html, /gap-2/);
  });
}

test("actions remain gated by stall state and available callbacks", () => {
  const render = (props: Partial<Parameters<typeof CloudTurnActions>[0]>) => renderToStaticMarkup(createElement(CloudTurnActions, {
    phase, layout: "inline", onResume: noop, onStop: noop, ...props,
  }));
  assert.equal(render({ phase: null }), "");
  assert.equal(render({ phase: { ...phase, phase: "retrying" } }), "");
  assert.equal(render({ onResume: undefined, onStop: undefined }), "");
  assert.doesNotMatch(render({ onResume: undefined }), /aria-label="Resume this turn"/);
  assert.doesNotMatch(render({ onStop: undefined }), /aria-label="Stop stalled turn"/);
});
