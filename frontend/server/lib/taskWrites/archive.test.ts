// TASK-1413: a person closing a task archives it in the same write; bots don't.
import assert from "node:assert/strict";
import test from "node:test";
import { archivesOnClose } from "./archive";

const base = { actorType: "user" as const, actorId: "u1" as string | null, from: "IN_PROGRESS", to: "COMPLETED", archivedAt: null, archived: undefined };

test("a user closing a task archives it, for every closing status", () => {
  for (const to of ["COMPLETED", "FAILED", "CANCELLED"]) assert.equal(archivesOnClose({ ...base, to }), true, to);
});

test("bot, cron and system closes stay unarchived for review", () => {
  for (const actorType of ["bot", "cron", "system"] as const) assert.equal(archivesOnClose({ ...base, actorType }), false, actorType);
  assert.equal(archivesOnClose({ ...base, actorId: null }), false, "an unidentified caller is not a person");
});

test("no close, no archive: open targets, no status, finished-to-finished, already archived, explicit archived either way", () => {
  assert.equal(archivesOnClose({ ...base, to: "REVIEW" }), false);
  assert.equal(archivesOnClose({ ...base, to: undefined }), false);
  assert.equal(archivesOnClose({ ...base, from: "COMPLETED", to: "FAILED" }), false);
  assert.equal(archivesOnClose({ ...base, archivedAt: new Date() }), false);
  assert.equal(archivesOnClose({ ...base, archived: false }), false);
  assert.equal(archivesOnClose({ ...base, archived: true }), false, "an explicit archive is audited as itself");
});
