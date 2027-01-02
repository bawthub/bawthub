/**
 * "Delete my account" (TASK-4766), on a person's own Account page.
 *
 * GET  /api/account/deletion → {id, confirm, lastAdmin, others, connections}
 * POST /api/account/deletion {id, password?, handle?} → {deleted: true, next}
 *
 * Only the person themselves, never a bot, a job or a personal token
 * (routeRules.ts), and only after they confirm it: with their password, with a
 * passkey sign-in from the last few minutes, or by typing their own id when
 * the account has neither (sign-in off, or an outside sign-in).
 *
 * A refusal answers {error, code, partial}. `partial` means some of their data
 * is gone, or may be; they stay signed in and the same request finishes it.
 */

import { Hono, type Context } from "hono";
import type { PrismaClient } from "@prisma/client";
import type { AppEnv } from "../lib/env";
import { DeletionFailed, deletePerson, otherAdmins } from "../lib/auth/accountDeletion";
import { publishOwner, type BootstrapDeps } from "../lib/auth/bootstrap";
import { BROWSER_CHECK_ENTITY_ID } from "../lib/auth/browserCheck";
import { withClientIp } from "../lib/auth/clientIp";
import { createPersonErasureClient, type PersonErasureClient } from "../lib/auth/personErasure";
import { AuthUnavailable, type AuthRuntime } from "../lib/auth/runtime";
import { guardedUser, requestUserSignedInThemselves, signInStatus } from "../lib/identity/requestUser";
import { userDirectory, UserDirectoryUnavailable, type UserDirectory } from "../lib/identity/userDirectory";
import { isRecord, noStore, readJsonBody, refuse } from "../lib/systemRoutes";
import { forgetProfileEmails } from "../middleware/auth";
import type { AccountDeletionConfirm, AccountDeletionNext, AccountDeletionState } from "@/lib/accountDeletion";

const PATH = "/api/account/deletion";
const PASSKEY_FRESH_MS = 5 * 60_000;
const WRONG_PASSWORDS = 10;
const WRONG_PASSWORD_WINDOW_MS = 10 * 60_000;

export interface AccountDeletionDeps {
  runtime: AuthRuntime;
  /** Sign-in is enforced here. */
  signIn: boolean;
  db: () => PrismaClient;
  setup: () => BootstrapDeps;
  erasure?: PersonErasureClient;
  directory?: Pick<UserDirectory, "list" | "invalidate">;
  now?: () => number;
}

export function createAccountDeletionRoutes(deps: AccountDeletionDeps) {
  const routes = new Hono<AppEnv>();
  const erasure = deps.erasure ?? createPersonErasureClient();
  const directory = deps.directory ?? userDirectory;
  const now = deps.now ?? Date.now;
  const running = new Set<string>();
  const wrongPasswords = new Map<string, number[]>();

  /** What deleting this person involves. Reads the directory afresh: an old list could miss someone. */
  async function look(c: Context<AppEnv>, id: string, db: Pick<PrismaClient, "authUser"> = deps.db()) {
    const signedIn = signInStatus(c) === "user";
    directory.invalidate();
    const [people, account, admins] = await Promise.all([
      directory.list(),
      signedIn ? db.authUser.findUnique({
        where: { entityId: id },
        select: {
          id: true, role: true,
          accounts: { select: { providerId: true, password: true } },
          _count: { select: { passkeys: true } },
        },
      }) : null,
      signedIn ? db.authUser.count({ where: otherAdmins(id) }) : 0,
    ]);
    const hash = account?.accounts.find((a) => a.providerId === "credential" && a.password)?.password ?? null;
    const confirm: AccountDeletionConfirm = hash ? "password" : account?._count.passkeys ? "passkey" : "handle";
    const others = people.some((person) => person !== id && person !== BROWSER_CHECK_ENTITY_ID);
    const lastAdmin = account?.role === "admin" && admins === 0;
    const state: AccountDeletionState = { id, confirm, lastAdmin, others, connections: lastAdmin || (!signedIn && !others) };
    return { state, hash, account };
  }

  /** Why this isn't confirmed, as [code, text], or null when it is. */
  async function unconfirmed(c: Context<AppEnv>, seen: Awaited<ReturnType<typeof look>>, body: Record<string, unknown>): Promise<[string, string] | null> {
    const { state: { id, confirm }, hash, account } = seen;
    if (confirm === "password") {
      const password = typeof body.password === "string" ? body.password : "";
      if (!password) return ["password_required", "Enter your password."];
      // Counted before it is checked, so tries sent together can't slip past the limit.
      const recent = (wrongPasswords.get(id) ?? []).filter((at) => now() - at < WRONG_PASSWORD_WINDOW_MS);
      if (recent.length >= WRONG_PASSWORDS) return ["too_many_tries", "Too many wrong passwords. Try again in 10 minutes."];
      wrongPasswords.set(id, [...recent, now()]);
      const { password: passwords } = await (await deps.runtime.getAuth()).$context;
      if (!(await passwords.verify({ hash: hash!, password }))) return ["wrong_password", "That password isn't right."];
      wrongPasswords.delete(id);
      return null;
    }
    if (confirm === "passkey") {
      const [auth, ip] = await Promise.all([deps.runtime.getAuth(), deps.runtime.clientIp(c)]);
      const session = await auth.api.getSession({ headers: withClientIp(c.req.raw.headers, ip) });
      const fresh = session?.user.id === account!.id && requestUserSignedInThemselves(c)
        && now() - new Date(session.session.createdAt).getTime() < PASSKEY_FRESH_MS;
      return fresh ? null : ["passkey_required", "Confirm with your passkey."];
    }
    if (typeof body.handle !== "string" || body.handle.trim() !== id) return ["wrong_handle", `That doesn't match ${id}.`];
    // A link or the home network let them in, but they have a sign-in of their own: use that.
    if (signInStatus(c) === "user" && account?.accounts.length && !requestUserSignedInThemselves(c)) {
      return ["sign_in_required", "Sign out and sign in again, then delete your account."];
    }
    return null;
  }

  const unavailable = (c: Context<AppEnv>, err: unknown) => {
    if (!(err instanceof AuthUnavailable || err instanceof UserDirectoryUnavailable)) throw err;
    console.error(`[account-deletion] ${c.req.method}: ${err.name}`);
    return refuse(c, 503, "unavailable", "BawtHub can't reach your account right now. Try again in a moment.", { partial: false });
  };

  routes.get(PATH, async (c) => {
    try {
      const { state } = await look(c, guardedUser(c));
      noStore(c);
      return c.json(state);
    } catch (err) {
      return unavailable(c, err);
    }
  });

  routes.post(PATH, async (c) => {
    const id = guardedUser(c);
    const site = c.req.header("sec-fetch-site");
    if (site && site !== "same-origin") return refuse(c, 403, "wrong_origin", "Delete your account from BawtHub itself.", { partial: false });
    const body = await readJsonBody(c);
    if (!isRecord(body) || typeof body.id !== "string") return refuse(c, 400, "invalid_request", "Send {id} and how you confirm it", { partial: false });
    // The page was opened as someone else, in another tab or before a switch.
    if (body.id !== id) return refuse(c, 409, "user_changed", "You're not that person any more. Reload the page.", { partial: false });
    if (running.has(id)) return refuse(c, 409, "running", "Your account is already being deleted. Wait a minute, then try again.", { partial: true });
    running.add(id);
    try {
      const seen = await look(c, id);
      const problem = await unconfirmed(c, seen, body);
      if (problem) return refuse(c, 403, problem[0], problem[1], { partial: false });

      const setup = deps.setup();
      const done = await deletePerson({ db: deps.db(), erasure, setup, signIn: deps.signIn }, id,
        async (tx) => (await look(c, id, tx)).state.connections);
      directory.invalidate();
      forgetProfileEmails();
      if (done.newOwner) {
        publishOwner(setup).catch((err) => console.error(`[account-deletion] naming the new owner failed: ${(err as Error).name}`));
      }
      console.log("[account-deletion] a person deleted their account");
      noStore(c);
      const next: AccountDeletionNext = deps.signIn
        ? (done.reopened ? "setup" : "sign-in")
        : (done.last ? "first-run" : "choose");
      return c.json({ deleted: true, next });
    } catch (err) {
      if (!(err instanceof DeletionFailed)) return unavailable(c, err);
      const cause = err.cause instanceof Error ? `${err.cause.name}: ${err.code}` : err.code;
      console.error(`[account-deletion] ${err.partial ? "stopped partway" : "nothing deleted"} (${cause})`);
      return refuse(c, err.reason ? 409 : 503, err.code, err.partial
        ? "Some of your data is deleted, but not all of it. Your account still works. Try again to finish."
        : err.reason ?? "That didn't work. Try again in a moment.", { partial: err.partial });
    } finally {
      running.delete(id);
    }
  });

  return routes;
}
