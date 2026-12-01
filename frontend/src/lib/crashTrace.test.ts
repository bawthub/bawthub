import assert from "node:assert/strict";
import test from "node:test";
import { sanitizedCrashTrace } from "./crashTrace";

test("owner crash trace retains source locations/component names but not private URLs or messages", () => {
  const error = new TypeError("Authorization: Bearer private-token");
  error.stack = `${error.name}: ${error.message}\n at openPage (https://user:pass@app.example/private-account/page.tsx?token=private-value:12:9)\nload@https://app.example/assets/index.js:33:4\n not a stack: private-payload`;
  const trace = sanitizedCrashTrace(error, "\n at TasksPage (https://app.example/?secret=value)\n at App");
  assert.match(trace, /openPage \(page.tsx:12:9\)/);
  assert.match(trace, /load \(index.js:33:4\)/);
  assert.match(trace, /at TasksPage/);
  assert.doesNotMatch(trace, /private-|Authorization|Bearer|user:pass|app\.example|secret=value/);
  assert.ok(trace.length <= 3000);
});
