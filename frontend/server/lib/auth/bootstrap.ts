/**
 * First-run owner setup (TASK-1467 §5). One row, AuthBootstrap(id='owner'),
 * moves pending → claimed → done. Every transition is a compare-and-swap on
 * that row, so concurrent boots and concurrent claims can't both win.
 *
 * Boot
 *   no row    insert pending + H(new code) if absent; print the code only if
 *             this process's insert landed.
 *   pending   rotate: swap the hash this process read for H(new code); print
 *             only if the swap landed. The old code stops working.
 *   claimed   nothing rotates: the stored hash is the claim's credential, so
 *             a retry with the same code resumes.
 *   done      nothing here; publishOwner repeats the owner to llm-bawt, which
 *             covers installs claimed before it was told.
 *
 * Claim (POST /api/setup/owner {code, name, email, password})
 *   pending + H(code) → claimed with a fresh entityId (the fence). If no row
 *   moved: claimed with the same hash → resume; done → 409; else → 403.
 *
 * Provision (winner or resumer; each step idempotent, keyed on entityId)
 *   1. upsert the llm-bawt user profile
 *   2. tell llm-bawt who owns this install (it can't read this table)
 *   3. create the AuthUser (role admin) unless one exists for entityId
 *   4. claimed → done, codeHash cleared
 *   llm-bawt down → 503 and the row stays claimed for a retry.
 *
 * The code is shown only in the server log: the server shell is the trust
 * root. A lost code is recovered with resetOwnerSetup (setup:reset).
 *
 * Installer-held code (BAWTHUB_OWNER_SETUP_CODE): the installer keeps the code
 * in a 0600 file on the host and passes it in. Boot and reset then pin the
 * pending hash to that code instead of minting one, so it survives restarts,
 * and the log never shows it; the installer hands it to the browser itself.
 * Claim still clears it (done), exactly as above.
 *
 * Reopened (done → pending, TASK-4766): the last admin deleted their account.
 * claimedAt stays as the sign that an owner existed before, so a configured
 * owner id that is gone or has an account no longer stops the claim.
 */

import { createHash, randomInt } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { isWellFormedUserId } from "../identity/userDirectory";
import { BROWSER_CHECK_ENTITY_ID } from "./browserCheck";
import { loopbackOrigins } from "./instance";

export const OWNER_ROW = "owner";
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"; // no I/L/O/U/0/1
const CODE_GROUPS = 5;
const CODE_GROUP_LEN = 4;
export const MIN_PASSWORD = 8;
export const MAX_PASSWORD = 128;

export type BootstrapState = "pending" | "claimed" | "done";

export class SetupError extends Error {
  constructor(readonly status: 400 | 403 | 409 | 500 | 503, readonly code: string, message: string) {
    super(message);
    this.name = "SetupError";
  }
}

/**
 * Sign-in accepts only the configured address and this computer's own
 * localhost one, so an owner claimed from any other is created and then can't
 * sign in (TASK-2602). Refuse first,
 * naming the address to use. A request without Origin (not a browser form)
 * is left to the claim itself.
 */
export function checkOwnerOrigin(origin: string | undefined, signInOrigin: string): void {
  if (!origin) return;
  let actual: string;
  try {
    actual = new URL(origin).origin;
  } catch {
    actual = origin;
  }
  const expectedUrl = new URL(signInOrigin);
  const expected = expectedUrl.origin;
  if (actual === expected || loopbackOrigins().includes(actual)) return;
  let actualUrl: URL | null;
  try {
    actualUrl = new URL(actual);
  } catch {
    actualUrl = null;
  }
  // --lan-address only changes the host of http://HOST:<install port>; any
  // other scheme or port is a proxy in front, which needs the origin itself
  // (TASK-2828).
  const lanFix = actualUrl !== null && actualUrl.protocol === "http:" && expectedUrl.protocol === "http:" && actualUrl.port === expectedUrl.port;
  const fix = lanFix
    ? `run the installer's configure --lan-address ${actualUrl!.hostname} to use ${actual}`
    : `to use ${actual}, set LLM_BAWT_PUBLIC_ORIGIN=${actual} in the installation's deploy/tenant.env and run the installer again`;
  throw new SetupError(
    403,
    "wrong_origin",
    `Sign-in on this install works only at ${expected}. Open that address to create the owner, or ${fix}. Nothing was created.`,
  );
}

export function newSetupCode(): string {
  const groups: string[] = [];
  for (let g = 0; g < CODE_GROUPS; g++) {
    let group = "";
    for (let i = 0; i < CODE_GROUP_LEN; i++) group += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    groups.push(group);
  }
  return groups.join("-");
}

/** Hash of a code as typed: case, spaces and dashes don't matter. */
export function hashSetupCode(code: string): string {
  const normalized = code.toUpperCase().replace(/[\s-]+/g, "");
  return createHash("sha256").update(`bawthub-owner-setup:${normalized}`, "utf8").digest("hex");
}

export interface OwnerProfiles {
  /** Get-or-create the user profile and set its name/email. Throw when llm-bawt is unreachable. */
  upsert(entityId: string, name: string, email: string): Promise<void>;
  /** Record who owns this install, for work that arrives with no user. Throw when llm-bawt is unreachable. */
  recordOwner(entityId: string): Promise<void>;
}

export interface BootstrapDeps {
  // The OAuth tables serve the connected-apps routes, authVerification the
  // owner enroll links (TASK-2426).
  db: Pick<PrismaClient, "authBootstrap" | "authUser" | "authVerification" | "authOAuthConsent" | "authOAuthAccessToken" | "authOAuthRefreshToken" | "authPersonalToken" | "authPasskey" | "authSettings" | "$transaction">;
  profiles: OwnerProfiles;
  /** Human profiles may be bound; all profiles reserve their ids. */
  directory: { has(id: string): Promise<boolean>; exists(id: string): Promise<boolean>; invalidate(): void };
  /** Create the admin AuthUser through Better Auth (hashes the password). */
  createOwner(input: { entityId: string; name: string; email: string; password: string }): Promise<void>;
  /**
   * Operator-set (BAWTHUB_OWNER_ENTITY_ID): bind the owner account to this existing
   * user profile instead of minting a new id from the claimed name. Never client-supplied.
   */
  ownerEntityId?: string;
  /** Installer-held setup code (BAWTHUB_OWNER_SETUP_CODE); see the header. */
  presetCode?: string;
  newCode?: () => string;
  now?: () => Date;
  log?: (message: string) => void;
}

function announce(log: (m: string) => void, code: string, rotated: boolean) {
  log(
    [
      "",
      "================ BawtHub owner setup ================",
      `${rotated ? "New setup code" : "Setup code"}: ${code}`,
      "Open BawtHub and enter it to create the owner account.",
      "It works once, and is replaced if the server restarts before setup.",
      "=====================================================",
      "",
    ].join("\n"),
  );
}

/** A usable installer-held code, or undefined. */
export function presetSetupCode(raw: string | undefined): string | undefined {
  const code = raw?.trim() ?? "";
  return code.replace(/[\s-]+/g, "").length >= 16 && code.length <= 64 ? code : undefined;
}

const PRESET_NOTICE = "[auth] owner setup is waiting; the installer shows the setup link (BAWTHUB_OWNER_SETUP_CODE).";

const RETRY_FIRST_MS = 2_000;
const RETRY_MAX_MS = 60_000;

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms).unref(); });

/** Boot work whose service may still be starting: tries until it succeeds, reporting the first failure. */
async function untilDone<T>(work: () => Promise<T>, onFirstFailure: (err: Error) => void, wait: (ms: number) => Promise<void>): Promise<T> {
  for (let delay = RETRY_FIRST_MS, attempt = 1; ; delay = Math.min(delay * 2, RETRY_MAX_MS), attempt++) {
    try {
      return await work();
    } catch (err) {
      if (attempt === 1) onFirstFailure(err as Error);
      await wait(delay);
    }
  }
}

/** The boot step as the server runs it: a database that is still down only delays it. */
export function prepareOwnerSetup(deps: BootstrapDeps, wait: (ms: number) => Promise<void> = pause) {
  const log = deps.log ?? ((m: string) => console.log(m));
  return untilDone(() => bootOwnerSetup(deps),
    (err) => log(`[auth] owner setup can't reach the database; retrying (${err.name})`), wait);
}

const setupNotReady = () => new SetupError(503, "setup_not_ready", "Setup isn't ready yet: BawtHub is still starting. Try again in a minute.");

/** Boot step. Returns the code this process printed, or null. */
export async function bootOwnerSetup(deps: BootstrapDeps): Promise<{ state: BootstrapState; printed: string | null }> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? ((m: string) => console.log(m));
  const preset = presetSetupCode(deps.presetCode);
  const newCode = preset ? () => preset : (deps.newCode ?? newSetupCode);
  const table = deps.db.authBootstrap;

  const row = await table.findUnique({ where: { id: OWNER_ROW } });
  if (!row) {
    const code = newCode();
    const { count } = await table.createMany({
      data: [{ id: OWNER_ROW, state: "pending", codeHash: hashSetupCode(code), codeIssuedAt: now() }],
      skipDuplicates: true,
    });
    if (preset) {
      log(PRESET_NOTICE);
      return { state: "pending", printed: null };
    }
    if (count === 1) {
      announce(log, code, false);
      return { state: "pending", printed: code };
    }
    return { state: "pending", printed: null }; // another process inserted first and printed its code
  }
  if (row.state === "pending") {
    if (preset && row.codeHash === hashSetupCode(preset)) {
      log(PRESET_NOTICE);
      return { state: "pending", printed: null };
    }
    const code = newCode();
    const { count } = await table.updateMany({
      where: { id: OWNER_ROW, state: "pending", codeHash: row.codeHash },
      data: { codeHash: hashSetupCode(code), codeIssuedAt: now() },
    });
    if (preset) {
      log(PRESET_NOTICE);
      return { state: "pending", printed: null };
    }
    if (count === 1) {
      announce(log, code, true);
      return { state: "pending", printed: code };
    }
    return { state: "pending", printed: null };
  }
  if (row.state === "claimed") {
    log(`[auth] owner setup in progress (claimed at ${row.claimedAt?.toISOString() ?? "unknown"}); retry setup with the same code.`);
    return { state: "claimed", printed: null };
  }
  return { state: "done", printed: null };
}

export async function ownerSetupState(db: Pick<PrismaClient, "authBootstrap">): Promise<BootstrapState | "absent"> {
  const row = await db.authBootstrap.findUnique({ where: { id: OWNER_ROW }, select: { state: true } });
  return row?.state ?? "absent";
}

export interface OwnerClaim {
  code: string;
  name: string;
  email: string;
  password: string;
}

/** Validated claim fields, or a 400 SetupError. */
export function parseOwnerClaim(body: unknown): OwnerClaim {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const code = str(b.code).trim();
  const name = str(b.name).trim();
  const email = str(b.email).trim().toLowerCase();
  const password = str(b.password);
  if (!code || code.length > 64) throw new SetupError(400, "invalid_code", "Enter the setup code from the server log");
  if (!name || name.length > 100) throw new SetupError(400, "invalid_name", "Enter a name (up to 100 characters)");
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SetupError(400, "invalid_email", "Enter a valid email address");
  if (email.endsWith(".invalid")) throw new SetupError(400, "invalid_email", "Enter a real email address");
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    throw new SetupError(400, "invalid_password", `The password must be ${MIN_PASSWORD}–${MAX_PASSWORD} characters`);
  }
  return { code, name, email, password };
}

/** A slug of the name that is a valid, unused user id. */
export async function freeEntityId(name: string, directory: BootstrapDeps["directory"]): Promise<string> {
  const base = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+|-+$/g, "")
    .slice(0, 48) || "owner";
  for (let n = 1; n <= 100; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    if (candidate === BROWSER_CHECK_ENTITY_ID) continue;
    if (isWellFormedUserId(candidate) && !(await directory.exists(candidate))) return candidate;
  }
  throw new SetupError(409, "no_free_id", "Could not pick a free user id for that name");
}

/** The configured owner id must name an existing profile that no account holds yet. */
async function boundOwnerId(deps: BootstrapDeps, entityId: string): Promise<string> {
  if (!isWellFormedUserId(entityId) || entityId === BROWSER_CHECK_ENTITY_ID) {
    throw new SetupError(500, "owner_id_invalid", "The configured owner id is not a valid user id");
  }
  if (!(await deps.directory.has(entityId))) throw new SetupError(409, "owner_profile_missing", "The configured owner profile does not exist");
  const held = await deps.db.authUser.findUnique({ where: { entityId }, select: { id: true } });
  if (held) throw new SetupError(409, "owner_taken", "The configured owner profile already has an account");
  return entityId;
}

/** The id a pending claim creates the owner with. */
async function ownerIdFor(deps: BootstrapDeps, name: string, ownedBefore: boolean): Promise<string> {
  const configured = deps.ownerEntityId;
  if (!configured) return freeEntityId(name, deps.directory);
  if (ownedBefore) {
    const gone = !(await deps.directory.exists(configured));
    const held = await deps.db.authUser.findUnique({ where: { entityId: configured }, select: { id: true } });
    if (gone || held) return freeEntityId(name, deps.directory);
  }
  return boundOwnerId(deps, configured);
}

async function provision(deps: BootstrapDeps, entityId: string, claim: OwnerClaim): Promise<void> {
  try {
    // A bound owner profile already exists and keeps its own details;
    // only a freshly minted id gets its profile created from the claim.
    // (So does the configured one, once its person has deleted their account.)
    if (entityId !== deps.ownerEntityId || !(await deps.directory.exists(entityId))) await deps.profiles.upsert(entityId, claim.name, claim.email);
    await deps.profiles.recordOwner(entityId);
  } catch (err) {
    throw new SetupError(503, "profiles_unavailable", `The user directory is unavailable; retry with the same code (${(err as Error).message})`);
  }
  const existing = await deps.db.authUser.findUnique({ where: { entityId }, select: { id: true } });
  if (!existing) {
    try {
      await deps.createOwner({ entityId, name: claim.name, email: claim.email, password: claim.password });
    } catch (err) {
      // A concurrent resumer may have created it first; that's success.
      const raced = await deps.db.authUser.findUnique({ where: { entityId }, select: { id: true } });
      if (!raced) throw err;
    }
  }
  await deps.db.authBootstrap.updateMany({
    where: { id: OWNER_ROW, state: "claimed" },
    data: { state: "done", codeHash: null },
  });
  deps.directory.invalidate();
}

/**
 * Boot step: repeat the finished owner to llm-bawt, retrying until it takes it,
 * because the two services start together and llm-bawt is often still down.
 * Returns the id recorded, or null while setup isn't done.
 */
export async function publishOwner(
  deps: Pick<BootstrapDeps, "log"> & { db: Pick<PrismaClient, "authBootstrap">; profiles: Pick<OwnerProfiles, "recordOwner"> },
  wait: (ms: number) => Promise<void> = pause,
): Promise<string | null> {
  const log = deps.log ?? ((m: string) => console.log(m));
  const row = await deps.db.authBootstrap.findUnique({ where: { id: OWNER_ROW } });
  const owner = row?.state === "done" ? row.entityId : null;
  if (!owner) return null;
  await untilDone(() => deps.profiles.recordOwner(owner),
    (err) => log(`[auth] could not tell llm-bawt who owns this install; retrying (${err.message})`), wait);
  return owner;
}

/** POST /api/setup/owner. Returns the owner's entityId, or throws SetupError. */
export async function claimOwner(deps: BootstrapDeps, claim: OwnerClaim): Promise<{ entityId: string }> {
  const now = deps.now ?? (() => new Date());
  const codeHash = hashSetupCode(claim.code);
  const table = deps.db.authBootstrap;

  // No row yet means boot hasn't reached the database, so no code can be right.
  const row = await table.findUnique({ where: { id: OWNER_ROW } }).catch(() => { throw setupNotReady(); });
  if (!row) throw setupNotReady();
  if (row.state === "done") throw new SetupError(409, "setup_done", "Setup is already complete");
  if (row.codeHash !== codeHash) throw new SetupError(403, "invalid_code", "That setup code is not valid");

  if (row.state === "pending") {
    let fresh: string;
    try {
      fresh = await ownerIdFor(deps, claim.name, row.claimedAt !== null);
    } catch (err) {
      if (err instanceof SetupError) throw err;
      throw new SetupError(503, "profiles_unavailable", "The user directory is unavailable; retry with the same code");
    }
    const { count } = await table.updateMany({
      where: { id: OWNER_ROW, state: "pending", codeHash },
      data: { state: "claimed", entityId: fresh, claimedAt: now() },
    });
    if (count === 1) {
      await provision(deps, fresh, claim);
      return { entityId: fresh };
    }
  }

  // Lost the fence, or resuming: decide from the row as it is now.
  const current = await table.findUnique({ where: { id: OWNER_ROW } });
  if (current?.state === "done") throw new SetupError(409, "setup_done", "Setup is already complete");
  if (current?.state === "claimed" && current.codeHash === codeHash && current.entityId) {
    await provision(deps, current.entityId, claim);
    return { entityId: current.entityId };
  }
  throw new SetupError(403, "invalid_code", "That setup code is not valid");
}

/** A row back at pending with a new code, and how to tell the operator once it is saved. */
function pendingAgain(deps: Pick<BootstrapDeps, "newCode" | "now" | "log" | "presetCode">) {
  const log = deps.log ?? ((m: string) => console.log(m));
  const preset = presetSetupCode(deps.presetCode);
  const code = preset ?? (deps.newCode ?? newSetupCode)();
  return {
    data: {
      state: "pending" as const, codeHash: hashSetupCode(code), codeIssuedAt: (deps.now ?? (() => new Date()))(), entityId: null,
    },
    tell(): string | null {
      if (preset) {
        log(PRESET_NOTICE);
        return null;
      }
      announce(log, code, true);
      return code;
    },
  };
}

/**
 * The last admin is deleting their account: the next owner is made with a new
 * code. Runs in the deletion's transaction; call the answer once it commits.
 */
export async function reopenOwnerSetup(
  tx: Pick<PrismaClient, "authBootstrap">,
  deps: Pick<BootstrapDeps, "newCode" | "now" | "log" | "presetCode">,
): Promise<() => void> {
  const next = pendingAgain(deps);
  const { count } = await tx.authBootstrap.updateMany({ where: { id: OWNER_ROW, state: "done" }, data: next.data });
  return () => { if (count === 1) next.tell(); };
}

/**
 * Operator recovery (setup:reset), run from the server shell.
 *   pending  → a new code (the old one stops working)
 *   claimed  → back to pending with a new code if the owner account was
 *              never created; otherwise finish setup (claimed → done)
 *   done     → refused
 */
export async function resetOwnerSetup(deps: Pick<BootstrapDeps, "db" | "newCode" | "now" | "log" | "presetCode">): Promise<{ state: BootstrapState; printed: string | null }> {
  const log = deps.log ?? ((m: string) => console.log(m));
  const table = deps.db.authBootstrap;
  const row = await table.findUnique({ where: { id: OWNER_ROW } });
  if (!row || row.state === "pending") {
    return bootOwnerSetup({ ...deps, profiles: unusedProfiles, directory: unusedDirectory, createOwner: unusedCreate });
  }
  if (row.state === "done") throw new Error("Owner setup is already complete; nothing to reset");

  const owner = row.entityId ? await deps.db.authUser.findUnique({ where: { entityId: row.entityId }, select: { id: true } }) : null;
  if (owner) {
    const { count } = await table.updateMany({ where: { id: OWNER_ROW, state: "claimed" }, data: { state: "done", codeHash: null } });
    if (count !== 1) throw new Error("Owner setup changed while resetting; run it again");
    log(`[auth] owner account for ${row.entityId} already exists; setup marked complete.`);
    return { state: "done", printed: null };
  }
  const next = pendingAgain(deps);
  const { count } = await table.updateMany({
    where: { id: OWNER_ROW, state: "claimed", codeHash: row.codeHash },
    data: next.data,
  });
  if (count !== 1) throw new Error("Owner setup changed while resetting; run it again");
  return { state: "pending", printed: next.tell() };
}

const unusedProfiles: OwnerProfiles = {
  upsert: async () => { throw new Error("unused"); },
  recordOwner: async () => { throw new Error("unused"); },
};
const unusedDirectory: BootstrapDeps["directory"] = { has: async () => false, exists: async () => false, invalidate: () => {} };
const unusedCreate = async () => { throw new Error("unused"); };
