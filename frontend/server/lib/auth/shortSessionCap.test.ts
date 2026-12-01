/**
 * Server-minted short sessions (enroll links, browser checks) keep their
 * expiry even when the client drops the signed "don't remember" cookie
 * (TASK-2426 review finding). Uses Better Auth's memory adapter, no database.
 */
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import test from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthInstance } from "./instance";
import { BROWSER_CHECK_AGENT_PREFIX, ENROLL_SESSION_AGENT, capShortSessionUpdate, mintShortSession } from "./browserCheck";
import { DEFAULT_AUTH_SETTINGS } from "./settings";

const origin = "https://bawthub.example.test";

async function setup(agent: string) {
  const db: Record<string, any[]> = { authUser: [], authSession: [], authAccount: [], authVerification: [], authPasskey: [] };
  const auth = createAuthInstance({
    baseURL: origin,
    secret: randomBytes(32).toString("base64url"),
    settings: DEFAULT_AUTH_SETTINGS,
    database: memoryAdapter(db),
  });
  const ctx = await auth.$context;
  const user = await ctx.internalAdapter.createUser({
    name: "Owner", email: "owner@owner.bawthub.invalid", entityId: "owner",
    emailPlaceholder: true, emailVerified: false, role: "admin",
  }, { method: "admin" });
  const expiresAt = new Date(Date.now() + 30 * 60_000);
  const minted = await mintShortSession(auth, user.id, expiresAt, agent);
  const tokenOnly = minted.cookies
    .filter((k) => k.name === ctx.authCookies.sessionToken.name)
    .map((k) => `${k.name}=${k.value}`)
    .join("; ");
  return { auth, db, expiresAt, tokenOnly };
}

for (const agent of [ENROLL_SESSION_AGENT, `${BROWSER_CHECK_AGENT_PREFIX}some-bot`]) {
  test(`short session ${agent}: session-token-only get-session cannot extend expiry`, async () => {
    const { auth, db, expiresAt, tokenOnly } = await setup(agent);
    const res = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { origin, cookie: tokenOnly } }));
    assert.equal(res.status, 200);
    assert.equal(db.authSession.length, 1);
    assert.ok(new Date(db.authSession[0].expiresAt).valueOf() <= expiresAt.valueOf(), "stored expiry extended");
    const body = await res.json() as { session: { expiresAt: string } };
    assert.ok(new Date(body.session.expiresAt).valueOf() <= expiresAt.valueOf(), "reported expiry extended");
    });
}

test("capShortSessionUpdate leaves ordinary sessions and earlier expiries alone", () => {
  const later = new Date(Date.now() + 30 * 86_400_000);
  const cap = new Date(Date.now() + 60_000);
  assert.equal(capShortSessionUpdate({ expiresAt: later }, { userAgent: "Mozilla/5.0", expiresAt: cap }), undefined);
  assert.equal(capShortSessionUpdate({ expiresAt: later }, null), undefined);
  const earlier = new Date(Date.now() + 1_000);
  assert.equal(capShortSessionUpdate({ expiresAt: earlier }, { userAgent: ENROLL_SESSION_AGENT, expiresAt: cap }), undefined);
  assert.deepEqual(
    capShortSessionUpdate({ expiresAt: later, updatedAt: cap }, { userAgent: ENROLL_SESSION_AGENT, expiresAt: cap }),
    { data: { expiresAt: cap, updatedAt: cap } },
  );
  });
