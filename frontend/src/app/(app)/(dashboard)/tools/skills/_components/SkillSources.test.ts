import assert from "node:assert/strict";
import test from "node:test";
import { sourceSummary } from "./SkillSources";

test("sourceSummary counts Git and release sources separately", () => {
  assert.equal(sourceSummary([{ kind: "git" }, { kind: "archive" }]), "1 Git source · 1 release source");
  assert.equal(sourceSummary([{ kind: "git" }, { kind: "git" }]), "2 Git sources");
  assert.equal(sourceSummary([{ kind: "archive" }]), "1 release source");
  assert.equal(sourceSummary([]), "No sources");
});
