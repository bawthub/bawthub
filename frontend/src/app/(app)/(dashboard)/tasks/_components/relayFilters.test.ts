import assert from "node:assert/strict";
import test from "node:test";
import {
  STATUS_OPTIONS,
  TIME_OPTIONS,
  activeRelayFilterCount,
  relayFilterSummary,
} from "./relayFilters";

test("every option has a spelled-out label, never just an icon or a bare token", () => {
  for (const option of [...STATUS_OPTIONS, ...TIME_OPTIONS]) {
    assert.ok(option.label.length >= 4, `${option.value} needs a readable label`);
  }
  // The two "all" values must not both read as a bare "All" in the menu.
  assert.notEqual(
    STATUS_OPTIONS.find((o) => o.value === "all")?.label,
    TIME_OPTIONS.find((o) => o.value === "all")?.label,
  );
});

test("summary says Filter when nothing narrows, otherwise names the active filters", () => {
  assert.equal(relayFilterSummary("all", "all"), "Filter");
  assert.equal(relayFilterSummary("working", "all"), "Working");
  assert.equal(relayFilterSummary("all", "1h"), "1h");
  assert.equal(relayFilterSummary("complete", "older"), "Done · Older");
});

test("active count tracks each narrowing dimension", () => {
  assert.equal(activeRelayFilterCount("all", "all"), 0);
  assert.equal(activeRelayFilterCount("working", "all"), 1);
  assert.equal(activeRelayFilterCount("complete", "24h"), 2);
});
