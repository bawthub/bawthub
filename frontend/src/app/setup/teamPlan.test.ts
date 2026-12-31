import assert from "node:assert/strict";
import { test } from "node:test";
import { assistantJob, lockedCoordinator, mainContact, proposeTeam, purposes, reportsTo, roleOf, startingCoordinator, suggestedEndpoints, teamFlow, withCoordinator, type TeamPreset } from "./teamPlan";

// A catalog shaped like the stock pack: alphabetical, roles only in tags.
const catalog: TeamPreset[] = [
  { ref: "p/ada", name: "Ada", tags: ["coder"] },
  { ref: "p/bo", name: "Bo", tags: ["coder"] },
  { ref: "p/cy", name: "Cy", tags: ["coder"] },
  { ref: "p/di", name: "Di", tags: ["reviewer"] },
  { ref: "p/ed", name: "Ed", tags: [] },
  { ref: "p/fi", name: "Fi", tags: ["coder"] },
  { ref: "p/gus", name: "Gus", tags: ["arbiter"] },
  { ref: "p/hal", name: "Hal", tags: ["reviewer"] },
  { ref: "p/ivy", name: "Ivy", tags: ["lead"] },
  { ref: "p/jo", name: "Jo", tags: ["coordinator"], coordinates: true },
  { ref: "p/kit", name: "Kit", tags: ["coordinator"], coordinates: true },
  { ref: "p/lu", name: "Lu", tags: ["voice"] },
];
const nameOf = (ref: string) => catalog.find((p) => p.ref === ref)?.name ?? ref;
const proposed = (members: { ref: string; proposed: boolean }[]) => new Set(members.filter((m) => m.proposed).map((m) => m.ref));

test("roleOf reads tags by layer; no tags is an assistant, unrelated tags no role", () => {
  assert.equal(roleOf({ tags: ["coder", "lead"] }), "lead");
  assert.equal(roleOf({ tags: ["reviewer"] }), "reviewer");
  assert.equal(roleOf({ tags: [] }), "assistant");
  assert.equal(roleOf({}), "assistant");
  assert.equal(roleOf({ tags: ["voice"] }), null);
  // A coordinator is what the server says coordinates, whatever its tag is called.
  assert.equal(roleOf({ tags: ["front-desk"], coordinates: true }), "coordinator");
});

test("software (full) proposes lead, coordinator, three coders, a reviewer and a merger", () => {
  const team = proposeTeam(catalog, "software");
  const on = team.filter((m) => m.proposed).map((m) => `${m.role}:${nameOf(m.ref)}`);
  assert.deepEqual(on, ["lead:Ivy", "coordinator:Jo", "coder:Ada", "coder:Bo", "coder:Cy", "reviewer:Di", "arbiter:Gus"]);
  // The rest of the matching roles are offered unchecked; assistants and untagged roles are not.
  assert.deepEqual(team.filter((m) => !m.proposed).map((m) => nameOf(m.ref)), ["Kit", "Fi", "Hal"]);
});

test("software (small) proposes coordinator, one coder and a reviewer", () => {
  const team = proposeTeam(catalog, "software", "small");
  assert.deepEqual(team.filter((m) => m.proposed).map((m) => nameOf(m.ref)), ["Jo", "Ada", "Di"]);
  assert.ok(team.some((m) => m.role === "lead" && !m.proposed));
});

test("everyday proposes a coordinator and one assistant, in both sizes", () => {
  for (const size of ["full", "small"] as const) {
    assert.deepEqual(proposeTeam(catalog, "everyday", size).map((m) => [nameOf(m.ref), m.role, m.proposed]), [
      ["Jo", "coordinator", true],
      ["Kit", "coordinator", false],
      ["Ed", "assistant", true],
    ]);
  }
});

test("recommended presets rank first within their role", () => {
  const team = proposeTeam([...catalog, { ref: "p/zed", name: "Zed", tags: ["reviewer"], recommended: true }], "software");
  assert.equal(team.find((m) => m.role === "reviewer" && m.proposed)?.ref, "p/zed");
});

test("contact and reporting lines follow the checked team", () => {
  const team = proposeTeam(catalog, "software");
  const checked = proposed(team);
  const by = (ref: string) => team.find((m) => m.ref === ref)!;
  assert.equal(mainContact(team, checked)?.ref, "p/jo");
  assert.equal(reportsTo(by("p/ivy"), team, checked), null);
  assert.equal(reportsTo(by("p/jo"), team, checked), "p/ivy");
  assert.equal(reportsTo(by("p/ada"), team, checked), "p/jo");
  // No coordinator checked: the lead becomes the contact and everyone answers to it.
  checked.delete("p/jo");
  assert.equal(mainContact(team, checked)?.ref, "p/ivy");
  assert.equal(reportsTo(by("p/di"), team, checked), "p/ivy");
  assert.equal(mainContact(team, new Set()), null);
});

test("reviewers start on another provider only when one is usable", () => {
  const team = proposeTeam(catalog, "software");
  const checked = proposed(team);
  assert.deepEqual(suggestedEndpoints(team, checked, [{ id: 1, vendor: "a" }, { id: 2, vendor: "a" }]), {});
  assert.deepEqual(suggestedEndpoints(team, checked, [{ id: 1, vendor: "a" }, { id: 3, vendor: "b" }]), { "p/di": 3 });
  assert.deepEqual(suggestedEndpoints(team, checked, []), {});
});

test("teamFlow describes the chain in plain words", () => {
  const team = proposeTeam(catalog, "software");
  assert.equal(
    teamFlow(team, proposed(team), nameOf),
    "You tell Jo what you want. Jo hands work to Ada, Bo and Cy. Di reviews each change and Gus merges approved changes. Ivy sets direction and checks quality.",
  );
  const small = proposeTeam(catalog, "software", "small");
  assert.equal(teamFlow(small, proposed(small), nameOf), "You tell Jo what you want. Jo hands work to Ada. Di reviews each change.");
  const everyday = proposeTeam(catalog, "everyday");
  assert.equal(teamFlow(everyday, proposed(everyday), nameOf),
    "Give Jo the jobs that take a while, like “compare laptops for school and pick one”. Ask Ed quick questions, like “what goes with salmon?”. If you’re not sure, start with Jo.");
  assert.equal(teamFlow(everyday, new Set(["p/jo"]), nameOf), "You tell Jo what you want.");
  assert.equal(teamFlow(everyday, new Set(["p/ed"]), nameOf), "You tell Ed what you want.");
  assert.equal(teamFlow(team, new Set(), nameOf), "Pick at least one bot.");
});

test("a new install's selection always has a coordinator, and the last one is locked (TASK-4069)", () => {
  assert.deepEqual(withCoordinator([], catalog, true), ["p/jo"]);
  assert.deepEqual(withCoordinator(["p/kit"], catalog, true), ["p/kit"], "any coordinator will do");
  assert.deepEqual(withCoordinator(["p/ed"], [...catalog, { ref: "p/zed", name: "Zed", tags: ["coordinator"], coordinates: true, recommended: true }], true),
    ["p/ed", "p/zed"]);
  assert.deepEqual(withCoordinator(["p/ed"], catalog, false), ["p/ed"], "an existing install keeps its own choice");
  assert.equal(lockedCoordinator(["p/jo", "p/ed"], catalog, true), "p/jo");
  assert.equal(lockedCoordinator(["p/jo", "p/kit"], catalog, true), null, "with two, either may go");
  assert.equal(lockedCoordinator(["p/jo"], catalog, false), null);
});

test("one coordinator alone is the first team on offer, by its own name", () => {
  assert.deepEqual(purposes({ name: "Jo", icon: "🦊" }).map((p) => [p.id, p.title]), [
    ["solo", "Just Jo"], ["everyday", "Everyday help"], ["software", "Building software"]]);
  assert.equal(purposes(null)[0].title, "Just a coordinator");
  const on = proposeTeam(catalog, "solo").filter((m) => m.proposed).map((m) => `${m.role}:${nameOf(m.ref)}`);
  assert.deepEqual(on, ["coordinator:Jo"]);
});

test("the coordinator setup talks about is the checked one, else the one it would add", () => {
  assert.equal(startingCoordinator([], catalog)?.name, "Jo");
  assert.equal(startingCoordinator(["p/ada", "p/kit"], catalog)?.name, "Kit");
  assert.equal(startingCoordinator([], catalog.filter((p) => !p.coordinates)), null);
});

test("an assistant's abilities are promised only for bots setup creates (TASK-4906)", () => {
  const job = "Your everyday helper: quick questions, writing and ideas.";
  const roles = "Ed handles quick requests; Jo hands out tasks.";
  const abilities = "can search the web, and work with files and run commands in a workspace of their own. They can use your computer only if you allow it.";
  const ed = { name: "Ed", action: "create" };
  const jo = { name: "Jo", action: "create" };
  assert.equal(assistantJob(ed, jo), `${job} ${roles} Both ${abilities}`);
  assert.equal(assistantJob(ed, { ...jo, action: "skip" }), `${job} ${roles} Ed ${abilities}`, "an existing coordinator isn't compared");
  assert.equal(assistantJob(ed, null), `${job} Ed ${abilities}`);
  assert.equal(assistantJob({ name: "Ed" }, jo), `${job} ${roles} A new assistant ${abilities}`, "unchecked, it may already exist");
  assert.equal(assistantJob({ ...ed, action: "skip" }, jo), job);
});
