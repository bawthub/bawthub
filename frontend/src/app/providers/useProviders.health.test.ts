import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { HealthLine } from "./ProviderConnections";
import { alertingProblems, type ProviderHealthEntry } from "./useProviders";

const entry = (over: Partial<ProviderHealthEntry>): ProviderHealthEntry => ({
  id: "x", label: "X", state: "ok", detail: null, expires_at: null, last_refresh_at: null, fix: null, ...over,
});

test("offline, non-critical and muted providers never raise an alert", () => {
  const problems = alertingProblems([
    entry({ id: "ollama", state: "offline", endpoint: true }),
    entry({ id: "not-critical", state: "broken", critical: false }),
    entry({ id: "muted", state: "broken", critical: true, muted: true }),
    entry({ id: "github", state: "broken", critical: true }),
    entry({ id: "claude", state: "warning" }),
    entry({ id: "fine", state: "ok" }),
  ]);
  assert.deepEqual(problems.map((p) => p.id), ["github", "claude"]);
});

test("an offline provider row reads Offline", () => {
  const html = renderToStaticMarkup(
    React.createElement(HealthLine, { health: entry({ state: "offline", detail: "Couldn't reach Ollama" }) }),
  );
  assert.match(html, /Offline · Couldn&#x27;t reach Ollama/);
  assert.doesNotMatch(html, /credential/);
});
