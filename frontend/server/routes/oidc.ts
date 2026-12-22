/** Session-admin configuration; public discovery returns labels, never credentials. */
import { Hono } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AuthRuntime } from "../lib/auth/runtime";
import { AuthUnavailable, secretStore } from "../lib/auth/secrets";
import { createSettingsReader } from "../lib/auth/settings";
import { parseOidcProviders, type OidcProvider } from "../lib/auth/oidc";
import { googleProvider, googleSetup } from "../lib/auth/google";
import { publishAuthSettingsChanged } from "../lib/taskWrites/publish";

type OidcSecrets = Pick<typeof secretStore, "readOidc" | "writeOidc">;
type OidcDb = Pick<PrismaClient, "authSettings" | "$transaction">;
class RevisionConflict extends Error {}
const publicProvider = ({ providerId, displayName, autoRedirect }: OidcProvider) =>
  ({ providerId, displayName, ...(autoRedirect ? { autoRedirect } : {}) });

export function createOidcRoutes(
  runtime: AuthRuntime,
  db: () => OidcDb,
  secrets: OidcSecrets = secretStore,
  publish: () => Promise<void> = publishAuthSettingsChanged,
) {
  const routes = new Hono();
  const settings = createSettingsReader(db);
  const origin = runtime.deployment.sessions ? runtime.deployment.baseURL : null;
  const unavailable = () => Response.json({ error: "OIDC configuration unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });

  routes.use("/api/auth/oidc/providers", async (c, next) => {
    c.header("cache-control", "no-store");
    if (!origin) return c.notFound();
    await next();
  });
  routes.get("/api/auth/oidc/providers", async (c) => {
    try {
      const { oidcProviders = [] } = await settings.get();
      return c.json({ providers: oidcProviders.map(publicProvider) });
    } catch { return unavailable(); }
  });
  // Full metadata is private. A picker identity or service bearer is not an
  // admin session, including while the deployment is in enrollment mode.
  routes.get("/api/auth/oidc/settings", async (c) => {
    c.header("cache-control", "no-store");
    if (!origin) return c.notFound();
    const session = await runtime.sessionUser(c);
    if (session.status === "unavailable") return unavailable();
    if (session.status !== "user") return c.json({ error: "Sign in with a local admin account to configure Google." }, 401);
    if (session.user.role !== "admin") return c.json({ error: "Admin session required" }, 403);
    try {
      // Read uncached: a form's revision and metadata must describe one row.
      const row = await db().authSettings.findUnique({ where: { id: "singleton" } });
      const providers = parseOidcProviders(row?.oidcProviders ?? []);
      return c.json({ revision: row?.revision ?? 0, providers, google: { ...googleSetup(origin), provider: googleProvider("") } });
    } catch { return unavailable(); }
  });
  routes.put("/api/auth/oidc/providers", async (c) => {
    const session = await runtime.sessionUser(c);
    if (session.status === "unavailable") return unavailable();
    if (session.status !== "user") return c.json({ error: "Sign in first" }, 401);
    if (session.user.role !== "admin") return c.json({ error: "Admin session required" }, 403);
    if (c.req.header("origin") !== origin) return c.json({ error: "Same-origin request required" }, 403);
    let providers: ReturnType<typeof parseOidcProviders>;
    let values: Record<string, unknown>;
    let expectedRevision: number | undefined;
    try {
      const text = await c.req.text();
      if (text.length > 80_000) throw new Error("Request too large");
      const input = JSON.parse(text) as Record<string, unknown>;
      if (!input || Object.keys(input).some((key) => !["providers", "secrets", "expectedRevision"].includes(key))) throw new Error("Invalid configuration");
      providers = parseOidcProviders(input.providers);
      if (input.expectedRevision !== undefined && (!Number.isSafeInteger(input.expectedRevision) || (input.expectedRevision as number) < 0)) throw new Error("Invalid revision");
      expectedRevision = input.expectedRevision as number | undefined;
      if (input.secrets !== undefined && (!input.secrets || typeof input.secrets !== "object" || Array.isArray(input.secrets))) throw new Error("Invalid secrets");
      values = (input.secrets ?? {}) as Record<string, unknown>;
      if (Object.entries(values).some(([id, value]) => !providers.some((p) => p.providerId === id) || typeof value !== "string" || !value.length || value.length > 8192)) throw new Error("Invalid secrets");
    } catch {
      return c.json({ error: "Invalid OIDC configuration" }, 400);
    }
    if (providers.some((p) => p.providerId === "google")) {
      const setup = googleSetup(origin!);
      if (setup.error) return c.json({ error: setup.error }, 400);
    }
    try {
      await db().$transaction(async (tx) => {
        await tx.authSettings.upsert({ where: { id: "singleton" }, create: { id: "singleton" }, update: {} });
        // Claim/lock the revision before touching the separate secret service.
        // A losing stale request writes neither metadata nor credentials.
        const claimed = await tx.authSettings.updateMany({
          where: { id: "singleton", ...(expectedRevision === undefined ? {} : { revision: expectedRevision }) },
          data: { revision: { increment: 1 } },
        });
        if (claimed.count !== 1) throw new RevisionConflict();
        for (const provider of providers) {
          if (!Object.hasOwn(values, provider.providerId)) await secrets.readOidc(provider.providerId);
        }
        for (const [id, value] of Object.entries(values)) await secrets.writeOidc(id, value as string);
        await tx.authSettings.update({ where: { id: "singleton" }, data: { oidcProviders: providers.map((p) => ({ ...p })) } });
      }, { timeout: 60_000 });
      settings.invalidate();
      await publish();
      return c.json({ providers: providers.map(publicProvider) });
    } catch (error) {
      if (error instanceof RevisionConflict) return c.json({ error: "Sign-in settings changed. Reload the editor before saving." }, 409);
      if (!(error instanceof AuthUnavailable)) console.error("[auth] OIDC metadata save failed");
      return unavailable();
    }
  });
  return routes;
}
