import assert from "node:assert/strict";
import test from "node:test";
import { ApiError } from "./apiClient";
import { cleanedText, parseBugReportChange, rawRequest, reportBody, reportReady, reportText, sendProblem, type BugReport } from "./bugReports";

const text = { title: " Notes vanish ", asked: "Save “notes”\nplease", happened: "They vanished", expected: "Kept", error: "" };
const host = { version: "1.2.3", platform: "linux-x64", install: "docker" };

test("the text sent is written the one way both ends accept, and shown whole with its real length", () => {
  const body = reportBody("BR-1", text, host);
  assert.equal(body, `{
  "format": 1,
  "receipt": "BR-1",
  "title": "Notes vanish",
  "asked": "Save “notes”\\nplease",
  "happened": "They vanished",
  "expected": "Kept",
  "error": "",
  "version": "1.2.3",
  "platform": "linux-x64",
  "install": "docker"
}`);
  const raw = rawRequest({ url: "https://bugs.example.com/v1/reports", headers: { Host: "bugs.example.com", "X-Install-Key": "k1" } }, body);
  assert.equal(raw, `POST https://bugs.example.com/v1/reports\nHost: bugs.example.com\nX-Install-Key: k1\nContent-Length: ${Buffer.byteLength(body)}\n\n${body}`);
});

test("a report needs everything but the error, and shows what was sent once something was", () => {
  assert.equal(reportReady(text), true);
  assert.equal(reportReady({ ...text, expected: "  " }), false);
  const report = { ...text, title: "Draft", sent_body: reportBody("BR-1", text, host) } as BugReport;
  assert.equal(reportText(report).title, "Notes vanish");
  assert.equal(reportText({ ...report, sent_body: null }).title, "Draft");
});

test("only a whole event counts as a change", () => {
  const event = { receipt: "BR-1", user_id: "sam", bot_id: "jo", title: "T", state: "draft", new: true };
  assert.deepEqual(parseBugReportChange(event), { receipt: "BR-1", userId: "sam", botId: "jo", title: "T", state: "draft", sentBody: null, isNew: true });
  assert.equal(parseBugReportChange({ ...event, state: "sent", sent_body: "{}" })?.sentBody, "{}");
  assert.equal(parseBugReportChange({ ...event, state: "exploded" }), null);
  assert.equal(parseBugReportChange(null), null);
});

test("a refused send says why, and text cleaned on the way comes back for another look", () => {
  assert.match(sendProblem(new ApiError("daily_limit", 429, { code: "daily_limit" })), /tomorrow/);
  assert.equal(sendProblem(new ApiError("missing", 422, { code: "missing", field: "expected" })), "What should happen is empty.");
  const fields = { ...text, happened: "[path] vanished" };
  assert.deepEqual(cleanedText(new ApiError("cleaned", 409, { code: "cleaned", fields })), fields);
  assert.equal(cleanedText(new ApiError("cleaned", 409, { code: "cleaned", fields: { title: "x" } })), null);
  assert.equal(cleanedText(new ApiError("closed", 503, { code: "closed" })), null);
});
