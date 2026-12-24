/** TASK-3949: the desktop app's own session, against real Better Auth and PostgreSQL. */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import type { PrismaClient } from "@prisma/client";
import { Hono } from "hono";
import { createPgTestDatabase, pgTestSkip as skip, type PgTestDatabase } from "../pgTestDatabase";
import { createAuthInstance, prismaDatabase, type AuthInstance } from "./instance";
import { DESKTOP_SESSION_AGENT, ENROLL_SESSION_AGENT, mintDesktopSession, mintShortSession, type MintedCookie } from "./browserCheck";
import { desktopHandoffPerson, type HandoffPerson } from "./desktopSession";
import type { AuthRuntime } from "./runtime";
import { DEFAULT_AUTH_SETTINGS } from "./settings";

const ORIGIN = "https://hub.example.test";
let db: PgTestDatabase;
let prisma: PrismaClient;
let auth: AuthInstance;

before(async () => {
  if (skip) return;
  db = await createPgTestDatabase("desktop_session");
  process.env.DATABASE_URL = db.url;
  ({ prisma } = await import("../prisma"));
  auth = createAuthInstance({ baseURL: ORIGIN, secret: randomBytes(32).toString("base64"), settings: DEFAULT_AUTH_SETTINGS, database: prismaDatabase(prisma) });
  await prisma.authUser.create({ data: { id: "sam", entityId: "sam", name: "Sam", role: "user", email: "sam@example.test" } });
});
after(async () => {
  if (skip) return;
  await prisma?.$disconnect();
  await db?.close();
});

const header = (cookies: MintedCookie[]) => cookies.map((c) => `${c.name}=${c.value}`).join("; ");
async function person(cookie?: string): Promise<HandoffPerson | null> {
  const runtime = { getAuth: async () => auth, clientIp: async () => null } as unknown as AuthRuntime;
  let found: HandoffPerson | null = null;
  const app = new Hono().get("/", async (c) => { found = await desktopHandoffPerson(c, runtime); return c.text("ok"); });
  await app.request("/", { headers: cookie ? { cookie } : {} });
  return found;
}

test("a signed-in browser gives the app a separate full-length session", { skip }, async () => {
  assert.equal(await person(), null);
  assert.equal(await person("hub=nonsense"), null);
  const browser = await mintDesktopSession(auth, "sam", { expiresAt: new Date(), userAgent: "ordinary browser" });
  const who = await person(header(browser));
  assert.equal(who?.label, "Sam");
  const app = await who!.mint();
  assert.notEqual(app[0].value, browser[0].value);
  const login = await auth.api.getSession({ headers: new Headers({ cookie: header(app) }) });
  assert.equal(login?.user.id, "sam");
  assert.equal(login?.session.userAgent, DESKTOP_SESSION_AGENT);
  assert.ok(app[0].expires * 1000 > Date.now() + 24 * 3600_000);
});

test("a short session hands on only its own end and cap", { skip }, async () => {
  const end = new Date(Date.now() + 60_000);
  const short = await mintShortSession(auth, "sam", end, ENROLL_SESSION_AGENT);
  const app = await (await person(header(short.cookies)))!.mint();
  const login = await auth.api.getSession({ headers: new Headers({ cookie: header(app) }) });
  assert.equal(login?.session.userAgent, ENROLL_SESSION_AGENT);
  assert.equal(new Date(login!.session.expiresAt).valueOf(), end.valueOf());
});
