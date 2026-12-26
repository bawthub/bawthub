/**
 * The session secret (TASK-1467 §10), held by llm-bawt's named-secret API:
 *
 *   GET /v1/internal/secrets/bawthub-auth/session-secret   → {name, value} | 404
 *   PUT /v1/internal/secrets/bawthub-auth/session-secret   create-only: 201 | 409
 *
 * both with `Authorization: Bearer <service token>`. When the secret is
 * missing BawtHub generates one and writes it create-only; on a 409 another
 * process won, so its value is read back. The value is cached in memory for
 * the life of the process.
 *
 * Fails closed: until a secret is loaded, `sessionSecret()` throws
 * AuthUnavailable (→ 503 on /api/auth, and no session is accepted). Retries
 * are throttled so an llm-bawt outage is not hammered.
 */

import { randomBytes } from "node:crypto";
import { llmFetch } from "../llmFetch";
import { resolveLlmUrl } from "../llmUrl";
import { readServiceToken } from "./serviceToken";
import { OIDC_PROVIDER_ID } from "./oidc";

export const SESSION_SECRET_NAME = "session-secret";
const RETRY_INTERVAL_MS = 5_000;
const TIMEOUT_MS = 5_000;
/** Better Auth requires at least 32 characters. */
const MIN_SECRET_LENGTH = 32;

export class AuthUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthUnavailable";
  }
}

export interface SecretStoreDeps {
  fetch: typeof fetch;
  baseUrl: () => Promise<string>;
  token: () => string | null;
  now: () => number;
  generate: () => string;
}

const defaultDeps: SecretStoreDeps = {
  fetch: (...args) => fetch(...args),
  baseUrl: resolveLlmUrl,
  token: () => readServiceToken(),
  now: () => Date.now(),
  generate: () => randomBytes(32).toString("base64url"),
};

export function createSecretStore(deps: SecretStoreDeps = defaultDeps) {
  let cached: string | null = null;
  let pending: Promise<string> | null = null;
  let lastFailureAt = -Infinity;
  let lastError = "not loaded";

  async function call(method: "GET" | "PUT", body?: unknown, name = SESSION_SECRET_NAME): Promise<Response> {
    const token = deps.token();
    if (!token) throw new AuthUnavailable("no service token configured");
    const url = `${await deps.baseUrl()}/v1/internal/secrets/bawthub-auth/${name}`;
    return llmFetch(null, url, {
      fetchImpl: deps.fetch,
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: "error",
      timeoutMs: TIMEOUT_MS,
    });
  }

  async function read(): Promise<string | null> {
    const res = await call("GET");
    if (res.status === 404) return null;
    if (!res.ok) throw new AuthUnavailable(`secret read failed: HTTP ${res.status}`);
    const value = ((await res.json().catch(() => null)) as { value?: unknown } | null)?.value;
    if (typeof value !== "string" || value.length < MIN_SECRET_LENGTH) throw new AuthUnavailable("stored session secret is malformed");
    return value;
  }

  async function load(): Promise<string> {
    const existing = await read();
    if (existing) return existing;
    const res = await call("PUT", { value: deps.generate() });
    if (res.status !== 201 && res.status !== 409) throw new AuthUnavailable(`secret create failed: HTTP ${res.status}`);
    // Read back either way: on 201 it confirms the stored bytes, on 409 it is the winner's value.
    const stored = await read();
    if (!stored) throw new AuthUnavailable("session secret missing after create");
    return stored;
  }

  /** Load once; concurrent callers share one attempt; failures retry at most every 5s. */
  async function ensure(): Promise<string> {
    if (cached) return cached;
    if (pending) return pending;
    if (deps.now() - lastFailureAt < RETRY_INTERVAL_MS) throw new AuthUnavailable(`session secret unavailable: ${lastError}`);
    pending = load()
      .then((value) => {
        cached = value;
        return value;
      })
      .catch((err: unknown) => {
        lastFailureAt = deps.now();
        lastError = err instanceof Error ? err.message : String(err);
        console.error(`[auth] session secret unavailable: ${lastError}`);
        throw err instanceof AuthUnavailable ? err : new AuthUnavailable(`session secret unavailable: ${lastError}`);
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  }

  function oidcName(providerId: string): string {
    if (!OIDC_PROVIDER_ID.test(providerId)) throw new AuthUnavailable("invalid OIDC provider ID");
    return `oidc/${providerId}`;
  }

  async function readOidc(providerId: string): Promise<string> {
    try {
      const res = await call("GET", undefined, oidcName(providerId));
      if (!res.ok) throw new AuthUnavailable("OIDC secret unavailable");
      const value = ((await res.json()) as { value?: unknown })?.value;
      if (typeof value !== "string" || !value.length || value.length > 8192) throw new AuthUnavailable("OIDC secret malformed");
      return value;
    } catch {
      // Neither upstream bodies nor transport exception text may expose credentials.
      throw new AuthUnavailable("OIDC secret unavailable");
    }
  }

  async function writeOidc(providerId: string, value: string): Promise<void> {
    if (!value.length || value.length > 8192) throw new AuthUnavailable("OIDC secret malformed");
    try {
      const res = await call("PUT", { value }, oidcName(providerId));
      if (!res.ok) throw new AuthUnavailable("OIDC secret write failed");
    } catch {
      throw new AuthUnavailable("OIDC secret write failed");
    }
  }

  /**
   * TASK-2812: a create-once named secret other than the session secret (for
   * example the web push VAPID pair). Reads it; when absent, writes
   * `generate()` create-only and reads back, so concurrent first callers all
   * end up with the one stored value. Caching is the caller's job. Errors
   * never carry the value or an upstream body.
   */
  async function ensureNamed(name: string, generate: () => string): Promise<string> {
    const readNamed = async (): Promise<string | null> => {
      const res = await call("GET", undefined, name);
      if (res.status === 404) return null;
      if (!res.ok) throw new AuthUnavailable(`${name} read failed: HTTP ${res.status}`);
      const value = ((await res.json().catch(() => null)) as { value?: unknown } | null)?.value;
      if (typeof value !== "string" || !value.length) throw new AuthUnavailable(`${name} is malformed`);
      return value;
    };
    const existing = await readNamed();
    if (existing) return existing;
    const res = await call("PUT", { value: generate() }, name);
    if (res.status !== 201 && res.status !== 409) throw new AuthUnavailable(`${name} create failed: HTTP ${res.status}`);
    const stored = await readNamed();
    if (!stored) throw new AuthUnavailable(`${name} missing after create`);
    return stored;
  }

  /**
   * TASK-3041: `service/<name>`, an admin credential for an outside service
   * this install runs. Null when none is stored. Errors never carry the value.
   */
  function serviceName(name: string): string {
    if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(name)) throw new AuthUnavailable("invalid service secret name");
    return `service/${name}`;
  }

  async function readService(name: string): Promise<string | null> {
    const full = serviceName(name);
    let res: Response;
    try {
      res = await call("GET", undefined, full);
    } catch {
      throw new AuthUnavailable("service secret unavailable");
    }
    if (res.status === 404) return null;
    if (!res.ok) throw new AuthUnavailable("service secret unavailable");
    const value = ((await res.json().catch(() => null)) as { value?: unknown } | null)?.value;
    if (typeof value !== "string" || !value.length || value.length > 8192) throw new AuthUnavailable("service secret malformed");
    return value;
  }

  async function writeService(name: string, value: string): Promise<void> {
    const full = serviceName(name);
    if (!value.length || value.length > 8192) throw new AuthUnavailable("service secret malformed");
    try {
      const res = await call("PUT", { value }, full);
      if (!res.ok) throw new AuthUnavailable("service secret write failed");
    } catch {
      throw new AuthUnavailable("service secret write failed");
    }
  }

  return { ensure, ensureNamed, readOidc, writeOidc, readService, writeService, loaded: () => cached !== null };
}

export const secretStore = createSecretStore();
