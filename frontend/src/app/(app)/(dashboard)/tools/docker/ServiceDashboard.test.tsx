import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { ServiceCard } from "./ServiceDashboard";

function render(instances: Array<{ instanceId: string; state: string; health: string | null; startedAt: string | null; restartCount: number | null }>, catalogFresh = true) {
  return renderToStaticMarkup(createElement(MemoryRouter, null,
    createElement(ServiceCard, {
      service: {
        id: "sample.app", project: "sample", service: "app", instances,
        capabilities: catalogFresh ? [{ operation: "sample.restart-app", action: "restart", args: {} }] : null,
      },
      catalogFresh,
    }),
  ));
}

const instance = (suffix: string) => ({ instanceId: `0123456789abcde${suffix}`, state: "running", health: "healthy", startedAt: null, restartCount: 0 });

test("service card shows zero, one and multiple opaque instances without a Docker name", () => {
  assert.match(render([]), /No instances observed/);
  assert.match(render([instance("0")]), /1\/1 running/);
  const html = render([instance("0"), instance("1")]);
  assert.match(html, /2\/2 running/);
  assert.equal(html.split(/title="Instance /).length - 1, 2);
  assert.doesNotMatch(html, /container-name|docker\.sock/);
});

test("a stale catalog never renders an operation link, but keeps fresh instances", () => {
  const html = render([instance("0")], false);
  assert.match(html, /1\/1 running/);
  assert.match(html, /Operations unavailable until catalog observations recover/);
  assert.doesNotMatch(html, /href=.*?operation=/);
});

test("fresh capabilities link to the existing catalog, never dispatch directly", () => {
  const html = render([instance("0")]);
  assert.match(html, /href="\/ops\/approvals\?tab=operations/);
  assert.match(html, /Review sample\.restart-app for sample\.app/);
  assert.doesNotMatch(html, /api\/docker|api\/ops\/jobs/);
});
