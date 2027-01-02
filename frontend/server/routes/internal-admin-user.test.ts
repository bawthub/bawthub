// TASK-5139: who counts as an admin when llm-bawt asks about a bot's user.
import assert from "node:assert/strict";
import test from "node:test";
import type { AuthRuntime } from "../lib/auth/runtime";
import { createAdminUserRoutes } from "./internal-admin-user";

const ACCOUNTS: Record<string, { role: string | null; banned: boolean }> = {
  owner: { role: "admin", banned: false },
  blocked: { role: "admin", banned: true },
  guest: { role: "user", banned: false },
};

async function ask(deployment: object, query: string) {
  const db = { authUser: { findUnique: async ({ where }: { where: { entityId: string } }) => ACCOUNTS[where.entityId] ?? null } };
  const routes = createAdminUserRoutes({ deployment } as Pick<AuthRuntime, "deployment">, () => db as never);
  const res = await routes.request(`/internal/auth/admin-user${query}`);
  return res.status === 200 ? (await res.json() as { admin: boolean }).admin : res.status;
}

for (const deployment of [{ sessions: true }, { sessions: true, enroll: true }]) {
  test(`the account decides: ${JSON.stringify(deployment)}`, async () => {
    assert.equal(await ask(deployment, "?user=owner"), true);
    for (const user of ["guest", "blocked", "nobody"]) assert.equal(await ask(deployment, `?user=${user}`), false, user);
  });
}

test("with sign-in off everyone is an admin, and a user is always named", async () => {
  assert.equal(await ask({ sessions: false }, "?user=nobody"), true);
  assert.equal(await ask({ sessions: false }, ""), 400);
});
