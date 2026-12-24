import assert from "node:assert/strict";
import test from "node:test";
import { appCspHeaders, cspMode, passthroughSafetyHeaders } from "./contentSecurity";

test("only an exact explicit enforce mode can enforce the app policy", () => {
  for (const value of [undefined, "", "report", "off", "ENFORCE", " enforce", "true", "typo"]) {
    const mode = cspMode({ BAWTHUB_CSP_MODE: value });
    assert.equal(mode, "report");
    const headers = appCspHeaders(mode);
    assert.ok(headers["Content-Security-Policy-Report-Only"]);
    assert.equal(headers["Content-Security-Policy"], undefined);
  }
  assert.equal(cspMode({ BAWTHUB_CSP_MODE: "enforce" }), "enforce");
  assert.ok(appCspHeaders("enforce")["Content-Security-Policy"]);
});

test("app policy leaves image loading open and uses a local report sink", () => {
  const policy = appCspHeaders("report")["Content-Security-Policy-Report-Only"];
  assert.doesNotMatch(policy, /(?:^|; )(?:default-src|img-src)\b/);
  assert.doesNotMatch(policy, /script-src[^;]*https?:/);
  assert.match(policy, /frame-ancestors 'self'/);
  assert.match(policy, /report-uri \/api\/clog\/csp-reports/);
});

test("passthroughs get nosniff and sandbox except the native PDF viewer", () => {
  for (const type of ["text/xml", "application/xml", "application/xslt+xml", "text/html; marker=json",
    "image/svg+xml", "image/webp", "audio/mpeg", "video/mp4", "text/plain", ""]) {
    assert.deepEqual(passthroughSafetyHeaders(type), {
      "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox",
    });
  }
  for (const type of ["application/pdf", "Application/PDF; charset=utf-8"]) {
    assert.deepEqual(passthroughSafetyHeaders(type), { "X-Content-Type-Options": "nosniff" });
  }
});
