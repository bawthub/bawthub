import assert from "node:assert/strict";
import test from "node:test";
import { parseOutsideAi, type OutsideAiCompany } from "@/lib/outsideAi";
import { refreshOutsideAi } from "./outsideAi";

const ONE: OutsideAiCompany = { id: "one", name: "Company One", bots: ["Olive"], uses: [] };

test("open windows hear about the companies only when the list changed (TASK-4766)", async () => {
  const sent: object[][] = [];
  let list = [ONE];
  const refresh = () => refreshOutsideAi(async () => list, async (companies) => { sent.push(companies); });
  await refresh();
  await refresh();
  assert.deepEqual(sent, [[ONE]]);
  list = [];
  await refresh();
  assert.deepEqual(sent, [[ONE], []]);
});

test("a list with a company that can't be named is refused whole", () => {
  assert.deepEqual(parseOutsideAi({ companies: [{ ...ONE, bots: ["Olive", 3] }] }), [ONE]);
  assert.equal(parseOutsideAi({ companies: [ONE, { id: "two" }] }), null);
  assert.equal(parseOutsideAi({ companies: [null] }), null);
  assert.equal(parseOutsideAi({}), null);
  assert.equal(parseOutsideAi(null), null);
});
