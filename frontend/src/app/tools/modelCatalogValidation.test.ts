import assert from "node:assert/strict";
import test from "node:test";

import { parseCompactThreshold, parseContextWindow, parsePricingThreshold } from "./modelCatalogValidation";

test("parsePricingThreshold: blank = default, 0 = off, else a whole number", () => {
  assert.equal(parsePricingThreshold(""), null);
  assert.equal(parsePricingThreshold("  "), null);
  assert.equal(parsePricingThreshold("200000"), 200_000);
  // Independent of the compact-threshold bounds: small values are valid.
  assert.equal(parsePricingThreshold("32000"), 32_000);
  assert.equal(parsePricingThreshold("0"), 0);
  for (const bad of ["-5", "1.5", "abc"]) assert.equal(parsePricingThreshold(bad), undefined);
});

test("parseContextWindow accepts positive whole token limits", () => {
  assert.equal(parseContextWindow("200000"), 200000);
  assert.equal(parseContextWindow(1_000_000), 1_000_000);
});

test("parseContextWindow rejects missing, fractional, non-numeric, and unsafe limits", () => {
  for (const value of ["", "  ", "nope", "0", "-1", "200000.5", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(parseContextWindow(value), null, `expected ${String(value)} to be rejected`);
  }
});

test("parseCompactThreshold treats blank as inherit-global and bounds the rest", () => {
  assert.equal(parseCompactThreshold(""), null);
  assert.equal(parseCompactThreshold("  "), null);
  assert.equal(parseCompactThreshold("200000"), 200_000);
  assert.equal(parseCompactThreshold("1000000"), 1_000_000);
  for (const bad of ["99999", "1000001", "150000.5", "abc"]) {
    assert.equal(parseCompactThreshold(bad), undefined);
  }
});
