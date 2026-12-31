/** TASK-3733: a server-side Ollama download in its account's section on Models. */
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { CatalogModel, ModelAccessPath, ModelEndpoint } from "@/app/tools/api";
import type { OllamaPull } from "@/app/models/ollamaPullsLive";
import { buildAccessLanes, laneInUse, ProviderAccessLanes } from "./ProviderAccessLanes";

const access = (key: string) => ({ id: 1, key, vendor: "ollama", protocol: "ollama", engine_kind: "ollama", auth_mechanism: "none" }) as unknown as ModelAccessPath;
const pull = (more: Partial<OllamaPull>): OllamaPull => ({ id: "p1", access: "sample-a", model: "sample4:9b", context_length: null, state: "running", error: null, total: 6e9, completed: 3e9, percent: 50, ...more });
const lanesWith = (pulls: OllamaPull[], endpoints: ModelEndpoint[] = [], models: CatalogModel[] = []) => buildAccessLanes([access("sample-a"), access("sample-b")], endpoints, models, [], new Map(), pulls);
const html = (pulls: OllamaPull[], canManage = true) => renderToStaticMarkup(<ProviderAccessLanes canManage={canManage} lanes={lanesWith(pulls).filter(laneInUse)} movingSlug={null} onMoveBot={() => {}} onAddToLane={() => {}} onAddDownloaded={() => {}} onManage={() => {}} />);

test("a download gives its own access a lane, even with no models on it", () => {
  assert.deepEqual(lanesWith([pull({})]).filter(laneInUse).map((lane) => lane.access.key), ["sample-a"]);
  assert.match(html([pull({})]), /Downloading · 50% · 3\.0 GB of 6\.0 GB.*Cancel/s);
  assert.doesNotMatch(html([pull({})]), /No models added/);
  assert.match(html([pull({ name: "Tiny Q4" })]), /aria-label="Cancel downloading Tiny Q4"/, "the readable name when there is one");
});

test("finished offers Add, failed says why and offers Try again", () => {
  assert.match(html([pull({ state: "done" })]), /Downloaded.*aria-label="Add sample4:9b"/s);
  assert.match(html([pull({ state: "failed", error: "Out of disk space." })]), /Out of disk space\..*Try again/s);
});

test("a finished download goes away once its model is on the access", () => {
  const endpoint = { id: "e1", model_key: "sample4", access_path_key: "sample-a", upstream_model_id: "sample4" } as unknown as ModelEndpoint;
  const model = { id: 1, key: "sample4", display_name: "Sample 4" } as unknown as CatalogModel;
  assert.deepEqual(lanesWith([pull({ model: "sample4:latest", state: "done" })], [endpoint], [model])[0].pulls, []);
  assert.equal(lanesWith([pull({ model: "sample4:latest" })], [endpoint], [model])[0].pulls.length, 1);
});

test("someone who can't change models sees the download, without its buttons", () => {
  for (const state of ["running", "done", "failed"] as const) assert.doesNotMatch(html([pull({ state })], false), /<button/);
  assert.match(html([pull({})], false), /Downloading · 50%/);
});

test("where one Ollama holds local and cloud models, each row says which it is", () => {
  const ollama = { id: 1, key: "ollama", vendor: "local", protocol: "chat-completions", engine_kind: "ollama", auth_mechanism: "none" } as unknown as ModelAccessPath;
  const names = ["sample:8b", "sample-coder:480b-cloud"];
  const models = names.map((key, id) => ({ id, key, display_name: `Model ${id}` }) as unknown as CatalogModel);
  const endpoints = names.map((name, id) => ({ id, model_key: name, upstream_model_id: name, access_path_key: "ollama", access_vendor: "local", engine_kind: "ollama" }) as unknown as ModelEndpoint);
  const rowKinds = (routes: ModelEndpoint[]) => {
    const lanes = buildAccessLanes([ollama], routes, models, [], new Map([["ollama", "Ollama"]]));
    const page = renderToStaticMarkup(<ProviderAccessLanes canManage lanes={lanes} movingSlug={null} onMoveBot={() => {}} onAddToLane={() => {}} onAddDownloaded={() => {}} onManage={() => {}} />);
    return [...page.matchAll(/<\/h4><span[^>]*>([^<]*)/g)].map((match) => match[1]);
  };
  assert.deepEqual(rowKinds(endpoints), ["Local", "Ollama Cloud"]);
  // One kind only: the lane's own text already says it.
  assert.deepEqual(rowKinds([endpoints[0]]), []);
  assert.deepEqual(rowKinds([endpoints[1]]), []);
});
