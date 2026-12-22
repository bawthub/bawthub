// TASK-3735: real POST bodies through the mounted auth routes. A request body
// can be read once, so checking the session around it must use headers only.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import test from "node:test";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuthRuntime } from "../lib/auth/runtime";
import { DEFAULT_AUTH_SETTINGS } from "../lib/auth/settings";
import type { BootstrapDeps } from "../lib/auth/bootstrap";
import { createAuthRoutes } from "./auth";

const ORIGIN = "https://bawthub.example.test";
const RP_ID = "example.test";
const BITWARDEN = "d548826e79b4db40a3d811116f7e8349";

type Row = Record<string, unknown>;

function setup(appPasskeyOrigins?: () => Promise<string[]>) {
  const store: Record<string, Row[]> = Object.fromEntries(
    ["authUser", "authSession", "authAccount", "authVerification", "authPasskey"].map((t) => [t, []]),
  );
  const database = memoryAdapter(store);
  const runtime = createAuthRuntime({
    deployment: { sessions: true, baseURL: ORIGIN, passkey: { rpID: RP_ID, origins: [ORIGIN] } },
    secret: async () => "x".repeat(43),
    settings: async () => DEFAULT_AUTH_SETTINGS,
    database: () => database,
    peer: () => "192.0.2.80",
    appPasskeyOrigins,
  });
  store.tokens = [];
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => {
    const inList = (value as { in?: unknown[] } | null)?.in;
    return inList ? inList.includes(row[key]) : (row[key] ?? null) === value;
  });
  const db = { authPasskey: {
    updateMany: async ({ where, data }: { where: Row; data: Row }) => {
      const rows = store.authPasskey.filter((row) => matches(row, where));
      for (const row of rows) Object.assign(row, data);
      return { count: rows.length };
    },
    findMany: async ({ where }: { where: Row }) => store.authPasskey.filter((row) => matches(row, where)),
  }, authPersonalToken: {
    create: async ({ data }: { data: Row }) => { store.tokens.push(data); },
  } };
  const app = createAuthRoutes(runtime, () => ({ db }) as unknown as BootstrapDeps);
  return { app, runtime, store };
}

const cookiesOf = (res: Response) => res.headers.getSetCookie().map((value) => value.split(";", 1)[0]);

/** What a password manager returns for navigator.credentials.create(), attestation "none". */
function softwareCredential(challenge: string, origin = ORIGIN, keys = generateKeyPairSync("ec", { namedCurve: "P-256" })) {
  const { publicKey } = keys;
  const jwk = publicKey.export({ format: "jwk" });
  const id = randomBytes(16);
  const cose = Buffer.concat([
    Buffer.from("a5010203262001215820", "hex"), Buffer.from(jwk.x!, "base64url"),
    Buffer.from("225820", "hex"), Buffer.from(jwk.y!, "base64url"),
  ]);
  const authData = Buffer.concat([
    createHash("sha256").update(RP_ID).digest(),
    Buffer.from([0x5d, 0, 0, 0, 0]), // present, verified, synced, has credential
    Buffer.from(BITWARDEN, "hex"),
    Buffer.from([0, id.length]), id, cose,
  ]);
  const attestationObject = Buffer.concat([
    Buffer.from([0xa3]),
    Buffer.from([0x63]), Buffer.from("fmt"), Buffer.from([0x64]), Buffer.from("none"),
    Buffer.from([0x67]), Buffer.from("attStmt"), Buffer.from([0xa0]),
    Buffer.from([0x68]), Buffer.from("authData"), Buffer.from([0x58, authData.length]), authData,
  ]);
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge, origin, crossOrigin: false }));
  const encoded = id.toString("base64url");
  return {
    id: encoded, rawId: encoded, type: "public-key", clientExtensionResults: {},
    response: {
      clientDataJSON: clientDataJSON.toString("base64url"),
      attestationObject: attestationObject.toString("base64url"),
      transports: ["internal"],
    },
  };
}

async function signedIn({ app, runtime }: ReturnType<typeof setup>) {
  const auth = await runtime.getAuth();
  const credentials = { email: "sample@example.test", password: "Fixture-only-password-2468" };
  await auth.api.createUser({ body: { ...credentials, name: "Sample", data: { entityId: "sample-user" } } });
  const headers = { origin: ORIGIN, "Content-Type": "application/json" };
  const signIn = await app.request(`${ORIGIN}/api/auth/sign-in/email`, { method: "POST", headers, body: JSON.stringify(credentials) });
  assert.equal(signIn.status, 200);
  return { headers, session: cookiesOf(signIn) };
}

test("creating a personal token still reads its name after the session check", async () => {
  const fixture = setup();
  const { headers, session } = await signedIn(fixture);
  const res = await fixture.app.request(`${ORIGIN}/api/auth/personal-tokens`, {
    method: "POST", headers: { ...headers, cookie: session.join("; ") }, body: JSON.stringify({ name: "Laptop" }),
  });
  assert.equal(res.status, 201);
  assert.deepEqual(fixture.store.tokens.map((row) => row.name), ["Laptop"]);
});

test("a new passkey is saved with its name and site, then excluded from the next registration", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const fixture = setup();
  const { app, store } = fixture;
  const { headers, session } = await signedIn(fixture);

  const registerOptions = () => app.request(`${ORIGIN}/api/auth/passkey/generate-register-options`, {
    headers: { origin: ORIGIN, cookie: session.join("; ") },
  });
  const first = await registerOptions();
  assert.equal(first.status, 200);
  const { challenge } = await first.json() as { challenge: string };
  const credential = softwareCredential(challenge);
  const saved = await app.request(`${ORIGIN}/api/auth/passkey/verify-registration`, {
    method: "POST",
    headers: { ...headers, cookie: [...session, ...cookiesOf(first)].join("; ") },
    body: JSON.stringify({ response: credential }),
  });
  assert.equal(saved.status, 200, await saved.clone().text());

  assert.deepEqual(warn.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.startsWith("[auth]")), []);
  assert.deepEqual(store.authPasskey.map(({ name, rpId, origin }) => ({ name, rpId, origin })), [
    { name: "Bitwarden, bawthub.example.test", rpId: RP_ID, origin: ORIGIN },
  ]);
  const next = await (await registerOptions()).json() as { excludeCredentials: { id: string }[] };
  assert.deepEqual(next.excludeCredentials.map((key) => key.id), [credential.id]);
});

/** What a password manager returns for navigator.credentials.get(). */
function softwareAssertion(id: string, challenge: string, origin: string, privateKey: KeyObject) {
  const clientDataJSON = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin }));
  const authData = Buffer.concat([createHash("sha256").update(RP_ID).digest(), Buffer.from([0x1d, 0, 0, 0, 0])]);
  const signature = sign("sha256", Buffer.concat([authData, createHash("sha256").update(clientDataJSON).digest()]), privateKey);
  return {
    id, rawId: id, type: "public-key", clientExtensionResults: {},
    response: {
      clientDataJSON: clientDataJSON.toString("base64url"),
      authenticatorData: authData.toString("base64url"),
      signature: signature.toString("base64url"),
    },
  };
}

// TASK-3765: inside the Android app a passkey names the app's signing key, not the site.
test("a passkey is accepted from the site and the app it offers, not from another app", async (t) => {
  t.mock.method(console, "error", () => {});
  const APP = "android:apk-key-hash:b2ZmZXJlZA";
  const OTHER = "android:apk-key-hash:b3RoZXI";
  let offered = [APP];
  let lookups = 0;
  const fixture = setup(async () => (lookups++, offered));
  const { app, store } = fixture;
  const { headers, session } = await signedIn(fixture);
  const keys = generateKeyPairSync("ec", { namedCurve: "P-256" });

  const options = await app.request(`${ORIGIN}/api/auth/passkey/generate-register-options`, { headers: { origin: ORIGIN, cookie: session.join("; ") } });
  const credential = softwareCredential(((await options.json()) as { challenge: string }).challenge, APP, keys);
  const saved = await app.request(`${ORIGIN}/api/auth/passkey/verify-registration`, {
    method: "POST", headers: { ...headers, cookie: [...session, ...cookiesOf(options)].join("; ") }, body: JSON.stringify({ response: credential }),
  });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.equal(store.authPasskey[0].origin, ORIGIN);

  const signInFrom = async (origin: string) => {
    const opts = await app.request(`${ORIGIN}/api/auth/passkey/generate-authenticate-options`, { headers: { origin: ORIGIN } });
    const { challenge } = (await opts.json()) as { challenge: string };
    const res = await app.request(`${ORIGIN}/api/auth/passkey/verify-authentication`, {
      method: "POST", headers: { ...headers, cookie: cookiesOf(opts).join("; ") },
      body: JSON.stringify({ response: softwareAssertion(credential.id, challenge, origin, keys.privateKey) }),
    });
    return res.status;
  };
  assert.equal(await signInFrom(APP), 200);
  assert.equal(await signInFrom(OTHER), 400);
  assert.equal(await signInFrom("https://evil.example.test"), 400);
  const before = lookups;
  assert.equal(await signInFrom(ORIGIN), 200);
  assert.equal(lookups, before, "a browser sign-in never looks the app up");
  offered = [];
  assert.equal(await signInFrom(APP), 400);
});
