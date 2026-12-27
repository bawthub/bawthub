import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import PromptBar from "./PromptBar";
import PromptSettings, { ASPECTS, DURATIONS, RESOLUTIONS, settingsSummary } from "./PromptSettings";

for (const mode of ["image", "video"] as const) {
  test(`${mode} mode renders the selected model`, () => {
    const html = renderToStaticMarkup(
      <PromptBar
        mode={mode}
        onSubmit={() => {}}
        model={{ name: "Test Provider", provider: "test-provider" }}
        onPickModel={() => {}}
        aspectRatio="16:9"
        onAspectRatioChange={() => {}}
        duration={5}
        onDurationChange={() => {}}
        resolution="720p"
        onResolutionChange={() => {}}
      />,
    );
    assert.match(html, /Test Provider/);
  });
}

const baseProps = {
  mode: "video" as const,
  onSubmit: () => {},
  model: { name: "Local (Wan 2.2)", provider: "local-video" },
  onPickModel: () => {},
  aspectRatio: "16:9",
  onAspectRatioChange: () => {},
  duration: 5,
  onDurationChange: () => {},
  resolution: "480p",
  onResolutionChange: () => {},
};

test("magic button renders only when expansion is available", () => {
  const withExpand = renderToStaticMarkup(
    <PromptBar {...baseProps} onExpand={async (text) => text} />,
  );
  assert.match(withExpand, /Expand into a detailed prompt/);
  assert.doesNotMatch(renderToStaticMarkup(<PromptBar {...baseProps} />), /Expand into a detailed prompt/);
});

test("providers without image input hide the attach control", () => {
  assert.doesNotMatch(
    renderToStaticMarkup(<PromptBar {...baseProps} imageInput={false} />),
    /Attach reference image/,
  );
  assert.match(renderToStaticMarkup(<PromptBar {...baseProps} />), /Attach reference image/);
});

test("settings button carries a one-line summary instead of a toolbar", () => {
  const html = renderToStaticMarkup(<PromptBar {...baseProps} />);
  assert.match(html, /aria-label="Settings: Local \(Wan 2\.2\) · 480p · 5s · 16:9"/);
  assert.doesNotMatch(html, /aria-label="Resolution"/, "settings stay in the popup until opened");
});

const settingsProps = {
  ...baseProps,
  resolutionOptions: RESOLUTIONS.video,
  durationOptions: [{ value: "5", label: "5s" }],
  aspectOptions: ASPECTS.video,
  negativePrompt: "",
};

test("provider duration options replace the default list", () => {
  const html = renderToStaticMarkup(<PromptSettings {...settingsProps} />);
  assert.match(html, />5s</);
  assert.doesNotMatch(html, />15s</);
  assert.equal(DURATIONS.some((d) => d.label === "15s"), true);
  assert.doesNotMatch(renderToStaticMarkup(<PromptSettings {...settingsProps} mode="image" />), /aria-label="Duration"/);
});

test("summary names model, resolution, duration and aspect", () => {
  assert.equal(settingsSummary({ ...settingsProps, mode: "image" }), "Local (Wan 2.2) · 480p · 16:9");
  assert.equal(settingsSummary({ ...settingsProps, mode: "image", model: null, resolutionOptions: [], aspectOptions: [] }), "", "names nothing that can't be set");
});

test("dock content renders inside the fixed composer, before the prompt", () => {
  const html = renderToStaticMarkup(
    <PromptBar {...baseProps} dock={<p>GPU switching…</p>} />,
  );
  const fixed = html.indexOf("fixed right-0 bottom-0");
  const dock = html.indexOf("GPU switching…");
  assert.ok(fixed >= 0 && dock > fixed, "dock lives in the fixed area, not the page flow");
  assert.ok(dock < html.indexOf("<textarea"), "dock sits above the prompt");
  assert.doesNotMatch(renderToStaticMarkup(<PromptBar {...baseProps} />), /max-h-\[40vh\]/);
});

test("avoid field shows only when the provider takes a negative prompt", () => {
  const html = renderToStaticMarkup(
    <PromptSettings {...settingsProps} negativePrompt="watermarks" onNegativePromptChange={() => {}} />,
  );
  assert.match(html, /Things to avoid \(negative prompt\)/);
  assert.match(html, /value="watermarks"/);
  assert.doesNotMatch(renderToStaticMarkup(<PromptSettings {...settingsProps} />), /negative prompt/);
});
