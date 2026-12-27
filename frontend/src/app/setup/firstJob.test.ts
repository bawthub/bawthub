import assert from "node:assert/strict";
import { test } from "node:test";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { chosenFirstJob, cleanFirstJob, readFirstJob, reportCostLine, reportZones } from "./firstJob";

test("nothing is chosen until the person chooses", () => {
  const draft = cleanFirstJob(null);
  assert.deepEqual(draft, { local_time: "07:00", timezone: viewerTimeZone() });
  assert.equal(chosenFirstJob(draft), null);
  // "Nothing yet" is a choice of its own.
  assert.deepEqual(chosenFirstJob({ ...draft, topic: null }), { topic: null, local_time: "07:00", timezone: draft.timezone });
});

test("a stored draft keeps only what still makes sense", () => {
  const saved = { topic: "space", local_time: "18:00", timezone: "Europe/Paris" };
  assert.deepEqual(cleanFirstJob(saved), saved);
  const typed = { ...saved, topic: "Formula 1 " };
  assert.equal(chosenFirstJob(cleanFirstJob(typed))?.topic, "Formula 1");
  assert.equal(chosenFirstJob({ ...saved, topic: " ? " }), null, "that names nothing");
  assert.deepEqual(cleanFirstJob({ topic: "?", local_time: "25:00", timezone: "Mars/Base" }), cleanFirstJob(null));
  assert.deepEqual(readFirstJob({ getItem: () => "{broken" }), cleanFirstJob(null));
});

test("the current zone is always on offer, once", () => {
  assert.equal(reportZones("America/New_York").filter((zone) => zone.id === "America/New_York").length, 1);
  assert.equal(reportZones("Asia/Kathmandu")[0].id, "Asia/Kathmandu");
});

test("the cost line names the plan, or says nothing about cost", () => {
  assert.equal(reportCostLine({ report: "Reports cost nothing." }), "Reports cost nothing. Pause, change or stop it any time.");
  assert.equal(reportCostLine(null), "Pause, change or stop it any time.");
});
