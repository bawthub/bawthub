import assert from "node:assert/strict";
import test from "node:test";
import { groupConsecutiveSameName } from "./toolGrouping";

const groupSizes = (names: string[]) => groupConsecutiveSameName(names, (name) => name).map((group) => group.items.length);

test("a command tool stays out of the grid under every name it goes by", () => {
  for (const name of ["Bash", "shell", "exec_command"]) assert.deepEqual(groupSizes([name, name]), [1, 1], name);
});

test("consecutive lookups still share a grid", () => {
  assert.deepEqual(groupSizes(["Read", "Read", "Grep"]), [2, 1]);
});
