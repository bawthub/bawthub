import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_MATCH_MODE,
  DEFAULT_SORT_BY,
  DEFAULT_TIME_RANGE,
  SPOTLIGHT_DEFAULTS_VERSION,
  SPOTLIGHT_PREF_KEYS,
  spotlightDefaultsMigration,
} from "./searchDefaults";

test("Spotlight defaults favor finding the best exact historical match", () => {
  assert.equal(DEFAULT_MATCH_MODE, "trgm");
  assert.equal(DEFAULT_SORT_BY, "relevance");
  assert.equal(DEFAULT_TIME_RANGE, "all");
});

test("Spotlight migration repairs restrictive legacy facets once", () => {
  assert.deepEqual(spotlightDefaultsMigration(undefined), {
    [SPOTLIGHT_PREF_KEYS.matchMode]: "trgm",
    [SPOTLIGHT_PREF_KEYS.sortBy]: "relevance",
    [SPOTLIGHT_PREF_KEYS.timeRange]: "all",
    [SPOTLIGHT_PREF_KEYS.defaultsVersion]: SPOTLIGHT_DEFAULTS_VERSION,
  });
  assert.equal(spotlightDefaultsMigration(SPOTLIGHT_DEFAULTS_VERSION), null);
});
