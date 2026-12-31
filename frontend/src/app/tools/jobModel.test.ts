import assert from "node:assert/strict";
import test from "node:test";

import type { ModelEndpoint } from "@/lib/api-types";
import { jobModelEndpoint, jobModelReach, jobsLeftBehindNote } from "./jobModel";
import { endpointRef } from "./routing/api";

const endpoint = (id: number, model_key: string, access_path_key: string, access_vendor = access_path_key) =>
  ({ id, model_key, access_path_key, access_vendor, display_name: model_key.toUpperCase() }) as ModelEndpoint;
const small = endpoint(1, "small", "ollama");
const smallHosted = endpoint(2, "small", "hosted");
const big = endpoint(3, "big", "hosted");
const smallOtherPath = endpoint(4, "small", "ollama-anthropic", "ollama");
const all = [small, smallHosted, big, smallOtherPath];

test("a saved job model names one connection, and a bare name takes the first", () => {
  assert.equal(jobModelEndpoint("small@hosted", [small, smallHosted]), smallHosted);
  assert.equal(jobModelEndpoint("small", [small, smallHosted]), small);
  assert.equal(jobModelEndpoint("small@gone", [small, smallHosted]), undefined);
  assert.equal(jobModelEndpoint(endpointRef(smallHosted), [small, smallHosted]), smallHosted);
});

const note = (jobs: ModelEndpoint | undefined, from: number, to: ModelEndpoint, other: number, state: "ready" | "failed" | "loading" | "stale" = "ready") =>
  jobsLeftBehindNote({
    jobs: { state: state === "stale" ? "ready" : state, stale: state === "stale", endpoint: jobs }, bot: { slug: "a", endpoint_id: from }, to,
    bots: [{ slug: "a", endpoint_id: from }, { slug: "b", endpoint_id: other }], endpoints: all,
  });

test("only the last bot leaving the job model gets the note", () => {
  assert.match(note(small, 1, big, 3) ?? "", /^Background jobs still use SMALL\./);
  assert.equal(note(small, 1, big, 1), undefined, "b is still on it");
  assert.equal(note(big, 1, big, 2), undefined, "the jobs run elsewhere");
  assert.equal(note(undefined, 1, big, 3), undefined, "no job model");
  assert.equal(note(small, 2, big, 3), undefined, "the same model from another provider");
});

test("another connection to the job model counts as the job model", () => {
  assert.match(note(small, 4, big, 3) ?? "", /^Background jobs still use SMALL\./);
  assert.equal(note(small, 4, big, 1), undefined, "b still uses it over the first connection");
  assert.equal(note(small, 1, smallOtherPath, 3), undefined, "only the connection changed");
  assert.match(note(small, 1, smallHosted, 3) ?? "", /^Background jobs still use/, "a new provider is leaving");
});

test("an unread job model is said, not skipped", () => {
  assert.match(note(undefined, 1, big, 3, "failed") ?? "", /^Couldn't check whether background jobs still use SMALL\./);
  assert.match(note(undefined, 1, big, 3, "loading") ?? "", /^Couldn't check/);
  assert.equal(note(undefined, 1, big, 1, "failed"), undefined, "b is still on it");
});

test("an out-of-date job model is never stated as fact", () => {
  assert.match(note(small, 1, big, 3, "stale") ?? "", /^Couldn't check/, "last known: the model being left");
  assert.match(note(big, 1, big, 3, "stale") ?? "", /^Couldn't check/, "last known: another model");
  assert.equal(note(small, 1, big, 1, "stale"), undefined, "b is still on it");
  assert.equal(note(small, 1, smallOtherPath, 3, "stale"), undefined, "only the connection changed");
});

test("the job model says who picked it and whose chats it gets", () => {
  const rows = (chosen?: boolean) => ({
    settings: [{ key: "maintenance_model", value: "small@hosted" },
      ...(chosen === undefined ? [] : [{ key: "maintenance_model.chosen", value: chosen }])],
  });
  assert.match(jobModelReach(rows(true)) ?? "", /^You chose this default\. It can receive chats from every bot/);
  assert.match(jobModelReach(rows()) ?? "", /^Automatic choice\. Local bots/);
  assert.match(jobModelReach(rows(false)) ?? "", /^Automatic choice\. Local bots/);
  assert.equal(jobModelReach({ settings: [] }), undefined);
});
