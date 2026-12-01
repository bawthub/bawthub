import React from "react";
import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { AddVoiceButton, SectionCard } from "./SectionCard";

test("a collapsed provider card still shows its header Add voice action (TASK-1767)", () => {
  const html = renderToStaticMarkup(
    <SectionCard title="Moshi" description="d" actions={<AddVoiceButton provider="Moshi" onClick={() => {}} />}>
      <p>body-only</p>
    </SectionCard>,
  );
  assert.match(html, /aria-expanded="false"/);
  assert.match(html, /aria-label="Add Moshi voice"/);
  assert.doesNotMatch(html, /body-only/);
});
