import assert from "node:assert/strict";
import test from "node:test";
import { agentResponseView } from "./agentResponseView";

const stream = (status: string, content = "", error: string | null = null) => ({ status, error, assistantMessage: { content } });

test("hides the section when there is no live stream and no saved response", () => {
  assert.equal(agentResponseView(null, null), null);
  assert.equal(agentResponseView(null, ""), null);
  assert.equal(agentResponseView(null, "  \n"), null);
});

test("an admitting stream with no text does not count as a response", () => {
  assert.equal(agentResponseView(stream("admitting"), null), null);
  assert.equal(agentResponseView(stream("admitting"), "Saved answer"), "saved");
});

test("a live stream wins over the saved response", () => {
  assert.equal(agentResponseView(stream("streaming"), "Saved answer"), "live");
  assert.equal(agentResponseView(stream("done", "Partial text"), "Saved answer"), "live");
});

test("a stream error wins over everything", () => {
  assert.equal(agentResponseView(stream("error", "text", "Upstream failed"), "Saved answer"), "error");
  // An error status without a message falls through to what else there is.
  assert.equal(agentResponseView(stream("error"), "Saved answer"), "saved");
});

test("shows a saved response when nothing is live", () => {
  assert.equal(agentResponseView(null, "All done"), "saved");
});
